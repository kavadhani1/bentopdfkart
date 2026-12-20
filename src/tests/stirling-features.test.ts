import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(
  path.resolve(__dirname, '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')
).href;

vi.mock('heic2any', () => ({
  default: vi.fn(),
}));

import {
  PDFDocument,
  PDFName,
  StandardFonts,
  degrees,
  rgb,
} from 'pdf-lib';
import {
  BUILTIN_REDACTION_PRESETS,
  compileRedactionRules,
  escapeRegExp,
  findAutoRedactionMatches,
  applyAutoRedactions,
  validateCustomRegex,
} from '@/js/utils/auto-redact';
import { removeImagesFromPdf } from '@/js/utils/remove-images';
import { auditPdfSecurity } from '@/js/utils/pdf-audit';
import {
  analyzePdfHeadingForRename,
  deduplicateFilenameStem,
  sanitizeFilenameStem,
  selectBestHeadingCandidates,
} from '@/js/utils/auto-rename';
import { detectScannedPhotoRegions } from '@/js/utils/extract-scanned-photos';
import { WORKFLOW_PRESETS } from '@/js/workflow/presets';
import { createNodeByType } from '@/js/workflow/nodes/registry';
import { WORKFLOW_VERSION } from '@/js/workflow/types';

// Minimal valid 2x2 red PNG (79 bytes)
const TINY_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0,
  0, 0, 2, 8, 2, 0, 0, 0, 253, 212, 154, 115, 0, 0, 0, 20, 73, 68, 65, 84, 120,
  156, 99, 248, 207, 192, 0, 194, 0, 240, 255, 255, 63, 0, 26, 211, 5, 250, 91,
  122, 119, 101, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

describe('Auto-Redact (PII, keywords & regex)', () => {
  it('validates custom regex safely and rejects ReDoS patterns', () => {
    expect(() => validateCustomRegex('INV-\\d{4}-\\d{3}')).not.toThrow();
    expect(() => validateCustomRegex('(a+)+b')).toThrow(/nested quantifiers/i);
    expect(() => validateCustomRegex('((a+)b)+')).toThrow(/nested quantifiers/i);
    expect(() => validateCustomRegex('(a|aa)+')).toThrow(/alternations/i);
    expect(() => validateCustomRegex('.*.*')).toThrow(/repeated wildcards/i);
    expect(() => validateCustomRegex('a'.repeat(501))).toThrow(/maximum length/i);
    expect(() => validateCustomRegex('[unclosed')).toThrow();
  });

  it('escapes keywords cleanly and builds working presets', () => {
    expect(escapeRegExp('user+tag@a.com')).toBe('user\\+tag@a\\.com');
    const rules = compileRedactionRules({
      presets: ['email', 'ssn'],
      keywords: ['Project Phoenix'],
      customRegex: 'ACC-\\d{4}',
      wholeWord: true,
    });
    expect(rules).toHaveLength(4);
    expect(BUILTIN_REDACTION_PRESETS.length).toBeGreaterThanOrEqual(6);
  });

  it('locates matches with bounding boxes and applies vector mask cleanly', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page1 = doc.addPage([600, 400]);
    page1.drawText('Contact: alice@example.com | SSN: 123-45-6789', {
      x: 50,
      y: 320,
      size: 12,
      font,
    });

    const page2 = doc.addPage([600, 400]);
    page2.setRotation(degrees(90));
    page2.drawText('Secret Code: INV-2026-00991', {
      x: 80,
      y: 220,
      size: 12,
      font,
    });

    const bytes = new Uint8Array(await doc.save());
    const rules = compileRedactionRules({
      presets: ['email', 'ssn'],
      keywords: [],
      customRegex: 'INV-\\d{4}-\\d{5}',
    });

    const matches = await findAutoRedactionMatches(bytes, rules);
    expect(matches.length).toBe(3);
    expect(matches.map((m) => m.matchedText).sort()).toEqual([
      '123-45-6789',
      'INV-2026-00991',
      'alice@example.com',
    ]);
    for (const m of matches) {
      expect(m.rects.length).toBe(1);
      expect(m.rects[0].vw).toBeGreaterThan(5);
      expect(m.rects[0].vh).toBeGreaterThan(5);
    }

    const applied = await applyAutoRedactions(bytes, matches, {
      mode: 'vector-overlay',
      fillColorHex: '#000000',
      labelText: 'REDACTED ✓ 你好',
      scrubMetadata: true,
    });
    expect(applied.appliedMatches).toBe(3);
    expect(applied.redactedPages).toBe(2);

    // Rotated page match ("INV-2026-00991" on 90deg page runs vertically) must have vh > vw
    const rotMatch = matches.find((m) => m.matchedText === 'INV-2026-00991')!;
    expect(rotMatch.rects[0].vh).toBeGreaterThan(rotMatch.rects[0].vw);

    const reloaded = await PDFDocument.load(applied.bytes);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.catalog.has(PDFName.of('Metadata'))).toBe(false);
  });
});

describe('Remove Embedded Images', () => {
  it('strips page XObject images and thumbnails while preserving readable PDF structure', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const img = await doc.embedPng(TINY_PNG);

    const page = doc.addPage([400, 400]);
    page.drawText('Important intact text line', { x: 40, y: 340, size: 14, font });
    page.drawImage(img, { x: 40, y: 120, width: 120, height: 120 });

    // Attach a fake thumbnail object too
    const thumbStream = doc.context.stream(new Uint8Array(50), {
      Subtype: 'Image',
      Width: 5,
      Height: 5,
    });
    page.node.set(PDFName.of('Thumb'), doc.context.register(thumbStream));

    const inputBytes = new Uint8Array(await doc.save());
    const result = await removeImagesFromPdf(inputBytes);

    expect(result.removedImageCount).toBe(1);
    expect(result.removedThumbnails).toBe(1);
    expect(result.pagesAffected).toBe(1);

    const outDoc = await PDFDocument.load(result.bytes);
    expect(outDoc.getPageCount()).toBe(1);
    expect(outDoc.getPage(0).node.has(PDFName.of('Thumb'))).toBe(false);

    // Verify image count dropped to 0 on audit
    const audit = await auditPdfSecurity(result.bytes);
    expect(audit.imageCount).toBe(0);
  });

  it('keeps annotation appearance images intact when removeAnnotationImages is false and handles direct XObject dicts', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const img = await doc.embedPng(TINY_PNG);
    page.drawImage(img, { x: 20, y: 20, width: 60, height: 60 });

    const annotImgStream = doc.context.stream(TINY_PNG, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 2,
      Height: 2,
    });
    const apStream = doc.context.stream(new Uint8Array(0), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 20, 20],
      Resources: doc.context.obj({
        XObject: doc.context.obj({ StampImg: doc.context.register(annotImgStream) }),
      }),
    });
    const annot = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: [200, 200, 220, 220],
      AP: doc.context.obj({ N: doc.context.register(apStream) }),
    });
    page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));

    const out = await removeImagesFromPdf(new Uint8Array(await doc.save()), {
      removePageXObjects: true,
      removeAnnotationImages: false,
    });
    expect(out.removedImageCount).toBe(1);
    const auditAfter = await auditPdfSecurity(out.bytes);
    // Page image stripped, Stamp annotation image kept
    expect(auditAfter.imageCount).toBe(1);
  });
});

describe('Security & JS Inspector', () => {
  it('reports clean status for ordinary text PDF', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    page.drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(0, 0, 0) });
    const audit = await auditPdfSecurity(new Uint8Array(await doc.save()));

    expect(audit.riskLevel).toBe('clean');
    expect(audit.scripts).toHaveLength(0);
    expect(audit.pageCount).toBe(1);
    expect(audit.uniformPageSize).toBe(true);
  });

  it('extracts embedded JavaScript from Names/JavaScript and OpenAction + URI links', async () => {
    const doc = await PDFDocument.create();
    doc.setTitle('Suspicious Sample');
    doc.setAuthor('Tester');
    const page = doc.addPage([400, 400]);

    // Inject catalog OpenAction JS
    const openJsAction = doc.context.obj({
      S: PDFName.of('JavaScript'),
      JS: 'app.alert("open-action-test");',
    });
    doc.catalog.set(
      PDFName.of('OpenAction'),
      doc.context.register(openJsAction)
    );

    // Inject catalog Names/JavaScript name tree
    const namedJsAction = doc.context.obj({
      S: PDFName.of('JavaScript'),
      JS: 'console.println("named-script-test");',
    });
    const jsTree = doc.context.obj({
      Names: ['InitScript', doc.context.register(namedJsAction)],
    });
    const namesDict = doc.context.obj({
      JavaScript: doc.context.register(jsTree),
    });
    doc.catalog.set(PDFName.of('Names'), doc.context.register(namesDict));

    // Inject URI link annotation
    const uriAction = doc.context.obj({
      Type: PDFName.of('Action'),
      S: PDFName.of('URI'),
      URI: 'https://example.org/payload',
    });
    const linkAnnot = doc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Link'),
      Rect: [10, 10, 100, 30],
      A: doc.context.register(uriAction),
    });
    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([doc.context.register(linkAnnot)])
    );

    const audit = await auditPdfSecurity(new Uint8Array(await doc.save()));

    expect(audit.riskLevel).toBe('warning');
    expect(audit.info.title).toBe('Suspicious Sample');
    expect(audit.info.author).toBe('Tester');
    expect(audit.scripts.map((s) => s.code)).toEqual(
      expect.arrayContaining([
        'app.alert("open-action-test");',
        'console.println("named-script-test");',
      ])
    );
    expect(audit.externalUris).toContain('https://example.org/payload');
    expect(audit.linkAnnotationCount).toBe(1);
  });
});

describe('Auto-Rename PDF', () => {
  it('sanitizes invalid characters and deduplicates filenames cleanly', () => {
    expect(sanitizeFilenameStem('  Q4: Budget / "2026"*?  ')).toBe(
      'Q4 Budget 2026'
    );
    expect(sanitizeFilenameStem('CON', 'fallback')).toBe('fallback');
    expect(sanitizeFilenameStem('CON.v1', 'a:b')).toBe('a b');
    expect(sanitizeFilenameStem('CON', 'LPT1')).toBe('document');
    expect(sanitizeFilenameStem('', 'orig')).toBe('orig');

    const used = new Set<string>();
    expect(deduplicateFilenameStem('Invoice', used)).toBe('Invoice.pdf');
    expect(deduplicateFilenameStem('Invoice', used)).toBe('Invoice (2).pdf');
    expect(deduplicateFilenameStem('invoice', used)).toBe('invoice (3).pdf');
  });

  it('reconstructs heading cleanly on 90deg rotated PDF page', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([600, 800]);
    page.setRotation(degrees(90));
    page.drawText('Rotated Strategy Summary', { x: 60, y: 700, size: 22, font });
    page.drawText('Regular body detail text.', { x: 60, y: 650, size: 10, font });

    const used = new Set<string>();
    const analysis = await analyzePdfHeadingForRename(
      new Uint8Array(await doc.save()),
      'bad:name.pdf',
      used
    );
    expect(analysis.fallbackUsed).toBe(false);
    expect(analysis.suggestedFilename).toBe('Rotated Strategy Summary.pdf');
  });

  it('clusters multi-line large headers and ignores page-number noise', () => {
    const candidates = selectBestHeadingCandidates(
      [
        { text: 'Page 1 of 5', fontSize: 28, yPos: 20 },
        { text: 'Annual Security', fontSize: 24, yPos: 80 },
        { text: 'Audit Report', fontSize: 24, yPos: 112 },
        { text: 'Prepared for internal review', fontSize: 11, yPos: 200 },
      ],
      1
    );
    expect(candidates[0].text).toBe('Annual Security Audit Report');
  });

  it('detects the largest Page 1 heading on a real PDF', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([600, 800]);
    page.drawText('Q4 Infrastructure Plan', { x: 50, y: 720, size: 26, font });
    page.drawText('This smaller paragraph explains the budget details.', {
      x: 50,
      y: 660,
      size: 11,
      font,
    });

    const used = new Set<string>();
    const analysis = await analyzePdfHeadingForRename(
      new Uint8Array(await doc.save()),
      'scan_0094.pdf',
      used
    );

    expect(analysis.fallbackUsed).toBe(false);
    expect(analysis.suggestedFilename).toBe('Q4 Infrastructure Plan.pdf');
  });
});

describe('Extract Cropped Scanned Photos (Contour Detection)', () => {
  it('detects and sorts multiple separated photo regions on a scanner bed', () => {
    const width = 200;
    const height = 200;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Fill scanner bed with off-white (#f5f5f5)
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = 245;
      rgba[i * 4 + 1] = 245;
      rgba[i * 4 + 2] = 245;
      rgba[i * 4 + 3] = 255;
    }

    const paintRect = (
      x0: number,
      y0: number,
      w: number,
      h: number,
      r: number,
      g: number,
      b: number
    ) => {
      for (let y = y0; y < y0 + h; y++) {
        for (let x = x0; x < x0 + w; x++) {
          const p = (y * width + x) * 4;
          rgba[p] = r;
          rgba[p + 1] = g;
          rgba[p + 2] = b;
        }
      }
    };

    // 3 well-separated photos (top-left, top-right, bottom-center)
    paintRect(15, 18, 60, 50, 30, 90, 180);
    paintRect(115, 20, 65, 48, 190, 70, 50);
    paintRect(55, 110, 90, 65, 40, 140, 80);

    const regions = detectScannedPhotoRegions(rgba, width, height, {
      sensitivityThreshold: 25,
      minAreaFraction: 0.02,
      paddingFraction: 0,
    });

    expect(regions).toHaveLength(3);
    // Row-major order: top-left, top-right, bottom
    expect(regions[0].x).toBeLessThan(0.15);
    expect(regions[1].x).toBeGreaterThan(0.5);
    expect(regions[2].y).toBeGreaterThan(0.45);
  });
});

describe('Workflow Presets Integrity', () => {
  it('validates all preset node types, sockets, and version match the registry', () => {
    expect(WORKFLOW_PRESETS.length).toBeGreaterThanOrEqual(5);

    for (const preset of WORKFLOW_PRESETS) {
      expect(preset.workflow.version).toBe(WORKFLOW_VERSION);
      const nodeMap = new Map<string, ReturnType<typeof createNodeByType>>();

      for (const sNode of preset.workflow.nodes) {
        const instance = createNodeByType(sNode.type);
        expect(instance).not.toBeNull();
        nodeMap.set(sNode.id, instance);
      }

      for (const conn of preset.workflow.connections) {
        const src = nodeMap.get(conn.source);
        const dst = nodeMap.get(conn.target);
        expect(src).toBeTruthy();
        expect(dst).toBeTruthy();
        expect(src?.outputs[conn.sourceOutput]).toBeTruthy();
        expect(dst?.inputs[conn.targetInput]).toBeTruthy();
      }
    }
  });
});
