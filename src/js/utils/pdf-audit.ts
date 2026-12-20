import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';
import { loadPdfDocument } from './load-pdf-document.js';

export interface PdfScriptEntry {
  location: string;
  trigger: string;
  name: string;
  code: string;
  lineCount: number;
}

export interface PdfRiskActionEntry {
  location: string;
  trigger: string;
  actionType: string;
  detail: string;
}

export interface PdfPageSizeSummary {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  rotation: number;
}

export interface PdfAuditReport {
  fileSize: number;
  isEncrypted: boolean;
  pageCount: number;
  uniformPageSize: boolean;
  pageSizes: PdfPageSizeSummary[];
  hasOutlines: boolean;
  outlineCount: number;
  hasPageLabels: boolean;
  hasXmpMetadata: boolean;
  hasXfaForm: boolean;
  isTaggedPdf: boolean;
  isMarkedContent: boolean;
  hasLayers: boolean;
  layerCount: number;
  embeddedFilesCount: number;
  embeddedFileNames: string[];
  formFieldCount: number;
  signatureFieldCount: number;
  annotationCount: number;
  linkAnnotationCount: number;
  imageCount: number;
  estimatedImageBytes: number;
  fontNames: string[];
  info: {
    title: string;
    author: string;
    subject: string;
    creator: string;
    producer: string;
    keywords: string;
  };
  scripts: PdfScriptEntry[];
  riskActions: PdfRiskActionEntry[];
  externalUris: string[];
  riskLevel: 'clean' | 'notice' | 'warning';
}

function asDict(
  doc: PDFDocument,
  val: ReturnType<PDFDict['get']>
): PDFDict | undefined {
  if (!val) return undefined;
  const looked = doc.context.lookup(val);
  if (looked instanceof PDFDict) return looked;
  if (looked instanceof PDFStream) return looked.dict;
  return undefined;
}

function asArray(
  doc: PDFDocument,
  val: ReturnType<PDFDict['get']>
): PDFArray | undefined {
  if (!val) return undefined;
  const looked = doc.context.lookup(val);
  return looked instanceof PDFArray ? looked : undefined;
}

function decodeByteStreamText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(
      bytes.subarray(2)
    );
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(
      bytes.subarray(2)
    );
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function readPdfTextValue(
  doc: PDFDocument,
  val: ReturnType<PDFDict['get']>
): string {
  if (!val) return '';
  const looked = doc.context.lookup(val);
  if (looked instanceof PDFString || looked instanceof PDFHexString) {
    return looked.decodeText();
  }
  if (looked instanceof PDFRawStream) {
    try {
      const decoded = decodePDFRawStream(looked).decode();
      return decodeByteStreamText(decoded);
    } catch {
      return '[Compressed stream could not be decoded]';
    }
  }
  if (looked instanceof PDFStream) {
    try {
      return decodeByteStreamText(looked.getContents());
    } catch {
      return '[Stream could not be decoded]';
    }
  }
  if (looked instanceof PDFName) {
    return looked.decodeText();
  }
  return '';
}

function nameOf(val: ReturnType<PDFDict['get']>): string {
  if (!val) return '';
  if (val instanceof PDFName) {
    return val.decodeText();
  }
  return val.toString().replace(/^\//, '');
}

function walkNameTree(
  doc: PDFDocument,
  node: PDFDict | undefined,
  onEntry: (name: string, value: ReturnType<PDFDict['get']>) => void,
  visited = new Set<PDFDict>()
): void {
  if (!node || visited.has(node)) return;
  visited.add(node);

  const namesArr = asArray(doc, node.get(PDFName.of('Names')));
  if (namesArr) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const entryName = readPdfTextValue(doc, namesArr.get(i)) || `#${i / 2 + 1}`;
      onEntry(entryName, namesArr.get(i + 1));
    }
  }

  const kidsArr = asArray(doc, node.get(PDFName.of('Kids')));
  if (kidsArr) {
    for (let i = 0; i < kidsArr.size(); i++) {
      const kidDict = asDict(doc, kidsArr.get(i));
      walkNameTree(doc, kidDict, onEntry, visited);
    }
  }
}

function findInheritedPageResources(
  doc: PDFDocument,
  pageNode: PDFDict
): PDFDict | undefined {
  let current: PDFDict | undefined = pageNode;
  const visited = new Set<PDFDict>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const res = asDict(doc, current.get(PDFName.of('Resources')));
    if (res) return res;
    current = asDict(doc, current.get(PDFName.of('Parent')));
  }
  return undefined;
}

/**
 * Audits a PDF document offline using pdf-lib: extracts embedded JavaScript,
 * dangerous catalog/outline/annotation/form actions, XFA forms, external URIs,
 * embedded files, signatures, OCG layers, tagged-PDF compliance flags, fonts, and image sizes.
 */
export async function auditPdfSecurity(
  pdfBytes: Uint8Array
): Promise<PdfAuditReport> {
  const doc = await loadPdfDocument(pdfBytes);
  const catalog = doc.catalog;

  const scripts: PdfScriptEntry[] = [];
  const riskActions: PdfRiskActionEntry[] = [];
  const externalUriSet = new Set<string>();
  const inspectedActionDicts = new Set<PDFDict>();

  const extractFileSpecTarget = (actionDict: PDFDict): string => {
    const fVal = actionDict.get(PDFName.of('F'));
    const fDict = asDict(doc, fVal);
    if (fDict) {
      return (
        readPdfTextValue(doc, fDict.get(PDFName.of('UF'))) ||
        readPdfTextValue(doc, fDict.get(PDFName.of('F'))) ||
        readPdfTextValue(doc, fDict.get(PDFName.of('Unix'))) ||
        ''
      );
    }
    return readPdfTextValue(doc, fVal) || '';
  };

  const inspectAction = (
    actionVal: ReturnType<PDFDict['get']>,
    location: string,
    trigger: string,
    defaultName = ''
  ): void => {
    if (!actionVal) return;
    const looked = doc.context.lookup(actionVal);
    if (looked instanceof PDFArray) {
      for (let i = 0; i < looked.size(); i++) {
        inspectAction(looked.get(i), location, trigger, defaultName);
      }
      return;
    }

    const actionDict = asDict(doc, actionVal);
    if (!actionDict || inspectedActionDicts.has(actionDict)) return;
    inspectedActionDicts.add(actionDict);

    const actionType = nameOf(actionDict.get(PDFName.of('S')));

    if (actionType === 'JavaScript' || actionDict.has(PDFName.of('JS'))) {
      const code = readPdfTextValue(doc, actionDict.get(PDFName.of('JS')));
      scripts.push({
        location,
        trigger,
        name: defaultName || `${location} (${trigger})`,
        code,
        lineCount: code ? code.split(/\r\n|\r|\n/).length : 0,
      });
    } else if (actionType === 'URI') {
      const uri = readPdfTextValue(doc, actionDict.get(PDFName.of('URI')));
      if (uri) externalUriSet.add(uri);
      riskActions.push({
        location,
        trigger,
        actionType: 'URI',
        detail: uri || '(empty URI)',
      });
    } else if (actionType === 'Launch') {
      const target = extractFileSpecTarget(actionDict) || 'External application';
      riskActions.push({
        location,
        trigger,
        actionType: 'Launch',
        detail: target,
      });
    } else if (
      actionType === 'SubmitForm' ||
      actionType === 'ImportData' ||
      actionType === 'GoToR'
    ) {
      const target = extractFileSpecTarget(actionDict) || '(remote target)';
      if (actionType === 'SubmitForm' && target) {
        externalUriSet.add(target);
      }
      riskActions.push({
        location,
        trigger,
        actionType,
        detail: target,
      });
    }

    const nextAction = actionDict.get(PDFName.of('Next'));
    if (nextAction) {
      inspectAction(nextAction, location, `${trigger} -> Next`, defaultName);
    }
  };

  const inspectAdditionalActions = (
    container: PDFDict | undefined,
    location: string
  ): void => {
    const aa = asDict(doc, container?.get(PDFName.of('AA')));
    if (!aa) return;
    for (const key of aa.keys()) {
      const triggerName = key.decodeText();
      inspectAction(aa.get(key), location, `AA/${triggerName}`);
    }
  };

  // 1. Document Catalog actions & NameTree JS
  if (catalog.has(PDFName.of('OpenAction'))) {
    inspectAction(
      catalog.get(PDFName.of('OpenAction')),
      'Document Catalog',
      'OpenAction'
    );
  }
  inspectAdditionalActions(catalog, 'Document Catalog');

  const namesDict = asDict(doc, catalog.get(PDFName.of('Names')));
  if (namesDict) {
    const jsTree = asDict(doc, namesDict.get(PDFName.of('JavaScript')));
    walkNameTree(doc, jsTree, (entryName, entryVal) => {
      inspectAction(
        entryVal,
        'Document Names/JavaScript',
        'Named Script',
        entryName
      );
    });
  }

  // 2. Outlines (count + inspect /A triggers)
  let outlineCount = 0;
  const outlinesDict = asDict(doc, catalog.get(PDFName.of('Outlines')));
  if (outlinesDict) {
    const visitedOutlines = new Set<PDFDict>();
    const outlineStack: PDFDict[] = [];
    const first = asDict(doc, outlinesDict.get(PDFName.of('First')));
    if (first) outlineStack.push(first);

    while (outlineStack.length > 0 && outlineCount < 5000) {
      const cur = outlineStack.pop()!;
      if (visitedOutlines.has(cur)) continue;
      visitedOutlines.add(cur);
      outlineCount++;

      const title = readPdfTextValue(doc, cur.get(PDFName.of('Title'))) || `Bookmark #${outlineCount}`;
      if (cur.has(PDFName.of('A'))) {
        inspectAction(cur.get(PDFName.of('A')), `Bookmark "${title}"`, 'Activate');
      }

      const childFirst = asDict(doc, cur.get(PDFName.of('First')));
      if (childFirst) outlineStack.push(childFirst);

      const next = asDict(doc, cur.get(PDFName.of('Next')));
      if (next) outlineStack.push(next);
    }
  }

  // 3. Embedded files count & names
  const embeddedFileNames: string[] = [];
  if (namesDict) {
    const efTree = asDict(doc, namesDict.get(PDFName.of('EmbeddedFiles')));
    walkNameTree(doc, efTree, (entryName, entryVal) => {
      const specDict = asDict(doc, entryVal);
      const uf = specDict ? readPdfTextValue(doc, specDict.get(PDFName.of('UF'))) : '';
      const f = specDict ? readPdfTextValue(doc, specDict.get(PDFName.of('F'))) : '';
      embeddedFileNames.push(uf || f || entryName);
    });
  }

  // 4. AcroForm fields, XFA check & digital signatures
  let formFieldCount = 0;
  let signatureFieldCount = 0;
  let hasXfaForm = false;
  const acroFormDict = asDict(doc, catalog.get(PDFName.of('AcroForm')));
  if (acroFormDict) {
    if (acroFormDict.has(PDFName.of('XFA'))) {
      hasXfaForm = true;
      riskActions.push({
        location: 'AcroForm',
        trigger: 'XFA',
        actionType: 'XFA',
        detail: 'Dynamic XFA XML form template detected',
      });
    }
    const topFields = asArray(doc, acroFormDict.get(PDFName.of('Fields')));
    const visitedFields = new Set<PDFDict>();
    const walkFields = (arr: PDFArray | undefined, prefix: string): void => {
      if (!arr) return;
      for (let i = 0; i < arr.size(); i++) {
        const fieldDict = asDict(doc, arr.get(i));
        if (!fieldDict || visitedFields.has(fieldDict)) continue;
        visitedFields.add(fieldDict);
        formFieldCount++;

        const partialName =
          readPdfTextValue(doc, fieldDict.get(PDFName.of('T'))) ||
          `Field ${formFieldCount}`;
        const fullPath = prefix ? `${prefix}.${partialName}` : partialName;
        const ft = nameOf(fieldDict.get(PDFName.of('FT')));
        if (ft === 'Sig') signatureFieldCount++;

        if (fieldDict.has(PDFName.of('A'))) {
          inspectAction(
            fieldDict.get(PDFName.of('A')),
            `Form Field "${fullPath}"`,
            'Activate'
          );
        }
        inspectAdditionalActions(fieldDict, `Form Field "${fullPath}"`);

        const kids = asArray(doc, fieldDict.get(PDFName.of('Kids')));
        if (kids) walkFields(kids, fullPath);
      }
    };
    walkFields(topFields, '');
  }

  // 5. Pages, annotations, images, fonts
  const pages = doc.getPages();
  const pageSizes: PdfPageSizeSummary[] = [];
  let annotationCount = 0;
  let linkAnnotationCount = 0;
  const seenImageRefs = new Set<PDFRef>();
  let unreffedImageCount = 0;
  let estimatedImageBytes = 0;
  const fontNames = new Set<string>();
  const scannedResourceDicts = new Set<PDFDict>();

  const scanResources = (resDict: PDFDict | undefined): void => {
    if (!resDict || scannedResourceDicts.has(resDict)) return;
    scannedResourceDicts.add(resDict);

    const fontsDict = asDict(doc, resDict.get(PDFName.of('Font')));
    if (fontsDict) {
      for (const fKey of fontsDict.keys()) {
        const fontDict = asDict(doc, fontsDict.get(fKey));
        const baseFont = nameOf(fontDict?.get(PDFName.of('BaseFont')));
        if (baseFont) fontNames.add(baseFont.replace(/^[A-Z]{6}\+/, ''));
        if (nameOf(fontDict?.get(PDFName.of('Subtype'))) === 'Type3') {
          scanResources(asDict(doc, fontDict?.get(PDFName.of('Resources'))));
        }
      }
    }

    const patternDict = asDict(doc, resDict.get(PDFName.of('Pattern')));
    if (patternDict) {
      for (const pKey of patternDict.keys()) {
        const pat = asDict(doc, patternDict.get(pKey));
        scanResources(asDict(doc, pat?.get(PDFName.of('Resources'))));
      }
    }

    const xobjDict = asDict(doc, resDict.get(PDFName.of('XObject')));
    if (xobjDict) {
      for (const xKey of xobjDict.keys()) {
        const rawVal = xobjDict.get(xKey);
        const looked = rawVal ? doc.context.lookup(rawVal) : undefined;
        if (looked instanceof PDFStream) {
          const subtype = nameOf(looked.dict.get(PDFName.of('Subtype')));
          if (subtype === 'Image') {
            let countThis = true;
            if (rawVal instanceof PDFRef) {
              if (seenImageRefs.has(rawVal)) {
                countThis = false;
              } else {
                seenImageRefs.add(rawVal);
              }
            } else {
              unreffedImageCount++;
            }
            if (countThis) {
              const lenVal = doc.context.lookup(
                looked.dict.get(PDFName.of('Length'))
              );
              const byteLen =
                lenVal instanceof PDFNumber
                  ? lenVal.asNumber()
                  : looked.getContentsSize();
              estimatedImageBytes += byteLen;
            }
          } else if (subtype === 'Form') {
            scanResources(asDict(doc, looked.dict.get(PDFName.of('Resources'))));
          }
        }
      }
    }
  };

  const scanAppearanceEntry = (apEntry: ReturnType<PDFDict['get']>): void => {
    if (!apEntry) return;
    const looked = doc.context.lookup(apEntry);
    if (looked instanceof PDFStream) {
      scanResources(asDict(doc, looked.dict.get(PDFName.of('Resources'))));
    } else if (looked instanceof PDFDict) {
      for (const key of looked.keys()) {
        scanAppearanceEntry(looked.get(key));
      }
    }
  };

  pages.forEach((page, idx) => {
    const pageNum = idx + 1;
    const { width, height } = page.getSize();
    pageSizes.push({
      pageNumber: pageNum,
      widthPt: Math.round(width * 10) / 10,
      heightPt: Math.round(height * 10) / 10,
      rotation: page.getRotation().angle,
    });

    inspectAdditionalActions(page.node, `Page ${pageNum}`);
    scanResources(findInheritedPageResources(doc, page.node));

    const annots = asArray(doc, page.node.get(PDFName.of('Annots')));
    if (annots) {
      for (let i = 0; i < annots.size(); i++) {
        const annot = asDict(doc, annots.get(i));
        if (!annot) continue;
        annotationCount++;
        scanAppearanceEntry(annot.get(PDFName.of('AP')));
        const subtype = nameOf(annot.get(PDFName.of('Subtype')));
        if (subtype === 'Link') linkAnnotationCount++;
        if (subtype === 'FileAttachment') {
          const fsDict = asDict(doc, annot.get(PDFName.of('FS')));
          const name =
            (fsDict ? readPdfTextValue(doc, fsDict.get(PDFName.of('UF'))) : '') ||
            (fsDict ? readPdfTextValue(doc, fsDict.get(PDFName.of('F'))) : '') ||
            `Page ${pageNum} attachment`;
          embeddedFileNames.push(name);
        }
        if (annot.has(PDFName.of('A'))) {
          inspectAction(
            annot.get(PDFName.of('A')),
            `Page ${pageNum} Annotation`,
            subtype || 'Click'
          );
        }
        inspectAdditionalActions(annot, `Page ${pageNum} Annotation`);
      }
    }
  });

  const internalScripts = (doc as unknown as { javaScripts?: string[] })
    .javaScripts;
  if (Array.isArray(internalScripts) && scripts.length === 0) {
    internalScripts.forEach((code, idx) => {
      if (typeof code === 'string' && code.trim()) {
        scripts.push({
          location: 'Document Scripts',
          trigger: 'Catalog',
          name: `Script #${idx + 1}`,
          code,
          lineCount: code.split(/\r\n|\r|\n/).length,
        });
      }
    });
  }

  const ocProps = asDict(doc, catalog.get(PDFName.of('OCProperties')));
  const ocgsArray = asArray(doc, ocProps?.get(PDFName.of('OCGs')));
  const markInfoDict = asDict(doc, catalog.get(PDFName.of('MarkInfo')));
  const markedVal = markInfoDict?.get(PDFName.of('Marked'))?.toString();

  const uniformPageSize =
    pageSizes.length <= 1 ||
    pageSizes.every(
      (p) =>
        Math.abs(p.widthPt - pageSizes[0].widthPt) < 1 &&
        Math.abs(p.heightPt - pageSizes[0].heightPt) < 1
    );

  const hasDangerousAction = riskActions.some((a) =>
    ['Launch', 'SubmitForm', 'ImportData', 'GoToR', 'XFA'].includes(a.actionType)
  );
  const riskLevel: PdfAuditReport['riskLevel'] =
    scripts.length > 0 || hasDangerousAction || hasXfaForm
      ? 'warning'
      : externalUriSet.size > 0 ||
          embeddedFileNames.length > 0 ||
          annotationCount > 0 ||
          formFieldCount > 0
        ? 'notice'
        : 'clean';

  return {
    fileSize: pdfBytes.byteLength,
    isEncrypted: doc.isEncrypted,
    pageCount: pages.length,
    uniformPageSize,
    pageSizes,
    hasOutlines: outlineCount > 0,
    outlineCount,
    hasPageLabels: catalog.has(PDFName.of('PageLabels')),
    hasXmpMetadata: catalog.has(PDFName.of('Metadata')),
    hasXfaForm,
    isTaggedPdf: catalog.has(PDFName.of('StructTreeRoot')),
    isMarkedContent: markedVal === 'true',
    hasLayers: Boolean(ocProps),
    layerCount: ocgsArray?.size() ?? 0,
    embeddedFilesCount: embeddedFileNames.length,
    embeddedFileNames,
    formFieldCount,
    signatureFieldCount,
    annotationCount,
    linkAnnotationCount,
    imageCount: seenImageRefs.size + unreffedImageCount,
    estimatedImageBytes,
    fontNames: Array.from(fontNames).sort((a, b) => a.localeCompare(b)),
    info: {
      title: doc.getTitle() || '',
      author: doc.getAuthor() || '',
      subject: doc.getSubject() || '',
      creator: doc.getCreator() || '',
      producer: doc.getProducer() || '',
      keywords: doc.getKeywords() || '',
    },
    scripts,
    riskActions,
    externalUris: Array.from(externalUriSet),
    riskLevel,
  };
}
