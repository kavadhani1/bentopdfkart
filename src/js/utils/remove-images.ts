import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { loadPdfDocument } from './load-pdf-document.js';

export interface RemoveImagesOptions {
  removePageXObjects?: boolean;
  removeFormXObjects?: boolean;
  removeAnnotationImages?: boolean;
  removeThumbnails?: boolean;
}

export interface RemoveImagesResult {
  bytes: Uint8Array;
  removedImageCount: number;
  removedThumbnails: number;
  pagesAffected: number;
  originalSize: number;
  newSize: number;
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

function isImageXObject(
  doc: PDFDocument,
  val: ReturnType<PDFDict['get']>
): boolean {
  if (!val) return false;
  const looked = doc.context.lookup(val);
  const dict =
    looked instanceof PDFStream
      ? looked.dict
      : looked instanceof PDFDict
        ? looked
        : undefined;
  if (!dict) return false;
  return dict.get(PDFName.of('Subtype')) === PDFName.of('Image');
}

function isFormXObject(
  doc: PDFDocument,
  val: ReturnType<PDFDict['get']>
): PDFStream | undefined {
  if (!val) return undefined;
  const looked = doc.context.lookup(val);
  if (
    looked instanceof PDFStream &&
    looked.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')
  ) {
    return looked;
  }
  return undefined;
}

function findInheritedPageResources(
  doc: PDFDocument,
  pageNode: PDFDict
): { owner: PDFDict; resources: PDFDict } | undefined {
  let current: PDFDict | undefined = pageNode;
  const visited = new Set<PDFDict>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const res = asDict(doc, current.get(PDFName.of('Resources')));
    if (res) return { owner: current, resources: res };
    current = asDict(doc, current.get(PDFName.of('Parent')));
  }
  return undefined;
}

/**
 * Iterative graph traversal so deeply nested PDFs cannot blow the JS call stack.
 */
function collectReachableRefs(
  roots: Array<unknown>,
  doc: PDFDocument
): Set<PDFRef> {
  const referencedRefs = new Set<PDFRef>();
  const visitedContainers = new Set<object>();
  const stack: unknown[] = [];

  for (const r of roots) {
    if (r) stack.push(r);
  }

  while (stack.length > 0) {
    const val = stack.pop();
    if (!val) continue;

    if (val instanceof PDFRef) {
      if (referencedRefs.has(val)) continue;
      referencedRefs.add(val);
      const target = doc.context.lookup(val);
      if (target) stack.push(target);
      continue;
    }

    if (typeof val !== 'object' || visitedContainers.has(val)) continue;
    visitedContainers.add(val);

    if (val instanceof PDFStream) {
      stack.push(val.dict);
    } else if (val instanceof PDFDict) {
      for (const [, entryVal] of val.entries()) {
        stack.push(entryVal);
      }
    } else if (val instanceof PDFArray) {
      for (let i = 0; i < val.size(); i++) {
        stack.push(val.get(i));
      }
    }
  }

  return referencedRefs;
}

/**
 * Strips embedded raster images (/Subtype /Image XObjects) from a PDF by
 * redirecting XObject dictionary entries to a shared 0-byte Form XObject
 * (preventing broken `Do` operator errors in strict PDF readers) and deleting
 * now-unreferenced image streams from the PDF xref table.
 */
export async function removeImagesFromPdf(
  pdfBytes: Uint8Array,
  options: RemoveImagesOptions = {}
): Promise<RemoveImagesResult> {
  const opts: Required<RemoveImagesOptions> = {
    removePageXObjects: options.removePageXObjects ?? true,
    removeFormXObjects: options.removeFormXObjects ?? true,
    removeAnnotationImages: options.removeAnnotationImages ?? false,
    removeThumbnails: options.removeThumbnails ?? true,
  };

  const doc = await loadPdfDocument(pdfBytes);

  const emptyFormStream = doc.context.stream(new Uint8Array(0), {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 1, 1],
  });
  const emptyFormRef = doc.context.register(emptyFormStream);

  // Protect shared /Resources dicts belonging to disabled targets via copy-on-write
  const protectedDicts = new Set<PDFDict>();
  const markProtectedResources = (res: PDFDict | undefined): void => {
    if (!res || protectedDicts.has(res)) return;
    protectedDicts.add(res);
    const xObj = asDict(doc, res.get(PDFName.of('XObject')));
    if (xObj) protectedDicts.add(xObj);
  };

  const pages = doc.getPages();
  if (!opts.removePageXObjects) {
    for (const page of pages) {
      markProtectedResources(
        findInheritedPageResources(doc, page.node)?.resources
      );
    }
  }
  if (!opts.removeAnnotationImages) {
    for (const page of pages) {
      const annots = asArray(doc, page.node.get(PDFName.of('Annots')));
      if (!annots) continue;
      for (let i = 0; i < annots.size(); i++) {
        const annotDict = asDict(doc, annots.get(i));
        const apEntry = annotDict?.get(PDFName.of('AP'));
        if (!apEntry) continue;
        const apVal = doc.context.lookup(apEntry);
        if (apVal instanceof PDFStream) {
          markProtectedResources(asDict(doc, apVal.dict.get(PDFName.of('Resources'))));
        } else if (apVal instanceof PDFDict) {
          for (const subKey of apVal.keys()) {
            const subLooked = doc.context.lookup(apVal.get(subKey));
            if (subLooked instanceof PDFStream) {
              markProtectedResources(
                asDict(doc, subLooked.dict.get(PDFName.of('Resources')))
              );
            } else if (subLooked instanceof PDFDict) {
              for (const stateKey of subLooked.keys()) {
                const stateStream = doc.context.lookup(subLooked.get(stateKey));
                if (stateStream instanceof PDFStream) {
                  markProtectedResources(
                    asDict(doc, stateStream.dict.get(PDFName.of('Resources')))
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  const replacedRefs = new Set<PDFRef>();
  const resourceOutcomeCache = new Map<PDFDict, boolean>();
  let removedImageOccurrences = 0;
  let removedThumbnails = 0;
  let pagesAffected = 0;
  let usedEmptyPlaceholder = false;

  const ensureMutableXObjectDict = (resources: PDFDict): PDFDict | undefined => {
    const raw = resources.get(PDFName.of('XObject'));
    if (!raw) return undefined;
    const xObj = doc.context.lookup(raw);
    if (!(xObj instanceof PDFDict)) return undefined;
    if (protectedDicts.has(xObj)) {
      const cloned = xObj.clone(doc.context);
      resources.set(PDFName.of('XObject'), doc.context.register(cloned));
      return cloned;
    }
    return xObj;
  };

  const stripResourcesImages = (
    ownerDict: PDFDict,
    resources: PDFDict | undefined
  ): boolean => {
    if (!resources) return false;

    const cached = resourceOutcomeCache.get(resources);
    if (cached !== undefined) return cached;

    let targetRes = resources;
    if (protectedDicts.has(resources)) {
      targetRes = resources.clone(doc.context);
      ownerDict.set(PDFName.of('Resources'), doc.context.register(targetRes));
    }

    // Seed false before traversing cyclic Form/Pattern references
    resourceOutcomeCache.set(resources, false);
    resourceOutcomeCache.set(targetRes, false);

    let modified = false;
    const xObjectDict = ensureMutableXObjectDict(targetRes);
    if (xObjectDict) {
      for (const key of xObjectDict.keys()) {
        const entryVal = xObjectDict.get(key);
        if (!entryVal || entryVal === emptyFormRef) continue;

        if (isImageXObject(doc, entryVal)) {
          if (entryVal instanceof PDFRef) {
            replacedRefs.add(entryVal);
            const imgDict = asDict(doc, entryVal);
            const smask = imgDict?.get(PDFName.of('SMask'));
            const mask = imgDict?.get(PDFName.of('Mask'));
            if (smask instanceof PDFRef) replacedRefs.add(smask);
            if (mask instanceof PDFRef) replacedRefs.add(mask);
          }
          xObjectDict.set(key, emptyFormRef);
          usedEmptyPlaceholder = true;
          removedImageOccurrences++;
          modified = true;
        } else if (opts.removeFormXObjects) {
          const formStream = isFormXObject(doc, entryVal);
          if (formStream) {
            const nestedRes = asDict(
              doc,
              formStream.dict.get(PDFName.of('Resources'))
            );
            if (stripResourcesImages(formStream.dict, nestedRes)) {
              modified = true;
            }
          }
        }
      }
    }

    if (opts.removeFormXObjects) {
      const patternDict = asDict(doc, targetRes.get(PDFName.of('Pattern')));
      if (patternDict) {
        for (const patKey of patternDict.keys()) {
          const patDict = asDict(doc, patternDict.get(patKey));
          const patRes = asDict(doc, patDict?.get(PDFName.of('Resources')));
          if (patDict && stripResourcesImages(patDict, patRes)) {
            modified = true;
          }
        }
      }

      const extGState = asDict(doc, targetRes.get(PDFName.of('ExtGState')));
      if (extGState) {
        for (const gsKey of extGState.keys()) {
          const gsDict = asDict(doc, extGState.get(gsKey));
          const smaskDict = asDict(doc, gsDict?.get(PDFName.of('SMask')));
          const groupForm = asDict(doc, smaskDict?.get(PDFName.of('G')));
          const groupRes = asDict(doc, groupForm?.get(PDFName.of('Resources')));
          if (groupForm && stripResourcesImages(groupForm, groupRes)) {
            modified = true;
          }
        }
      }

      const fontDict = asDict(doc, targetRes.get(PDFName.of('Font')));
      if (fontDict) {
        for (const fKey of fontDict.keys()) {
          const fObj = asDict(doc, fontDict.get(fKey));
          if (fObj?.get(PDFName.of('Subtype')) === PDFName.of('Type3')) {
            const fRes = asDict(doc, fObj.get(PDFName.of('Resources')));
            if (stripResourcesImages(fObj, fRes)) {
              modified = true;
            }
          }
        }
      }
    }

    resourceOutcomeCache.set(resources, modified);
    resourceOutcomeCache.set(targetRes, modified);
    return modified;
  };

  const stripAppearanceStream = (
    apEntry: ReturnType<PDFDict['get']>
  ): boolean => {
    if (!apEntry) return false;
    const looked = doc.context.lookup(apEntry);
    if (looked instanceof PDFStream) {
      const res = asDict(doc, looked.dict.get(PDFName.of('Resources')));
      return stripResourcesImages(looked.dict, res);
    }
    if (looked instanceof PDFDict) {
      let modified = false;
      for (const subKey of looked.keys()) {
        if (stripAppearanceStream(looked.get(subKey))) {
          modified = true;
        }
      }
      return modified;
    }
    return false;
  };

  for (const page of pages) {
    let pageChanged = false;

    if (opts.removePageXObjects) {
      const inherited = findInheritedPageResources(doc, page.node);
      if (inherited && stripResourcesImages(inherited.owner, inherited.resources)) {
        pageChanged = true;
      }
    }

    if (opts.removeThumbnails && page.node.has(PDFName.of('Thumb'))) {
      const thumbRef = page.node.get(PDFName.of('Thumb'));
      if (thumbRef instanceof PDFRef) {
        replacedRefs.add(thumbRef);
      }
      page.node.delete(PDFName.of('Thumb'));
      removedThumbnails++;
      pageChanged = true;
    }

    if (opts.removeAnnotationImages) {
      const annots = asArray(doc, page.node.get(PDFName.of('Annots')));
      if (annots) {
        for (let i = 0; i < annots.size(); i++) {
          const annotDict = asDict(doc, annots.get(i));
          if (!annotDict) continue;
          if (stripAppearanceStream(annotDict.get(PDFName.of('AP')))) {
            pageChanged = true;
          }
        }
      }
    }

    if (pageChanged) pagesAffected++;
  }

  // Only prune our placeholder when NO resource entry points to it
  if (!usedEmptyPlaceholder) {
    doc.context.delete(emptyFormRef);
  }

  // Safely delete replaced image refs ONLY if no remaining reachable object references them
  if (replacedRefs.size > 0) {
    const reachableRefs = collectReachableRefs(
      [doc.context.trailerInfo.Root, doc.context.trailerInfo.Info],
      doc
    );
    for (const candidateRef of replacedRefs) {
      if (!reachableRefs.has(candidateRef)) {
        doc.context.delete(candidateRef);
      }
    }
  }

  const outBytes = new Uint8Array(await doc.save());

  return {
    bytes: outBytes,
    removedImageCount: removedImageOccurrences,
    removedThumbnails,
    pagesAffected,
    originalSize: pdfBytes.byteLength,
    newSize: outBytes.byteLength,
  };
}
