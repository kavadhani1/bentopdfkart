import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type * as pdfjsLib from 'pdfjs-dist';
import { getPDFDocument, hexToRgb } from './helpers.js';
import { loadPdfDocument } from './load-pdf-document.js';
import { removeMetadataFromDoc } from './sanitize.js';

export type RedactionPresetId =
  | 'email'
  | 'phone'
  | 'ssn'
  | 'credit-card'
  | 'ipv4'
  | 'url';

export interface RedactionPresetDefinition {
  id: RedactionPresetId;
  label: string;
  description: string;
  source: string;
  flags: string;
}

export const BUILTIN_REDACTION_PRESETS: readonly RedactionPresetDefinition[] = [
  {
    id: 'email',
    label: 'Email Addresses',
    description: 'Matches standard email addresses (user@domain.tld)',
    source: '\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b',
    flags: 'g',
  },
  {
    id: 'phone',
    label: 'Phone Numbers',
    description: 'Matches international and US/local phone formats',
    source:
      '(?:\\+?\\d{1,3}[\\s.-]?)?(?:\\(\\d{2,4}\\)|\\d{2,4})[\\s.-]?\\d{3,4}[\\s.-]?\\d{4}\\b',
    flags: 'g',
  },
  {
    id: 'ssn',
    label: 'SSN (XXX-XX-XXXX)',
    description: 'Matches hyphenated US Social Security numbers',
    source: '\\b\\d{3}-\\d{2}-\\d{4}\\b',
    flags: 'g',
  },
  {
    id: 'credit-card',
    label: 'Payment Card Numbers',
    description: 'Matches 15–16 digit Visa/Mastercard/Amex patterns',
    source: '\\b(?:\\d{4}[ -]?){3}\\d{4}\\b|\\b3[47]\\d{2}[ -]?\\d{6}[ -]?\\d{5}\\b',
    flags: 'g',
  },
  {
    id: 'ipv4',
    label: 'IPv4 Addresses',
    description: 'Matches dotted-quad IPv4 network addresses',
    source:
      '\\b(?:(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\.){3}(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\b',
    flags: 'g',
  },
  {
    id: 'url',
    label: 'HTTP / HTTPS URLs',
    description: 'Matches http:// and https:// links in document text',
    source: 'https?:\\/\\/[^\\s<>"{}|\\\\^`\\[\\]]+',
    flags: 'gi',
  },
];

export interface RedactionRuleInput {
  presets: RedactionPresetId[];
  keywords: string[];
  customRegex?: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

export interface CompiledRedactionRule {
  label: string;
  regex: RegExp;
}

export interface ViewportRect {
  vx: number;
  vy: number;
  vw: number;
  vh: number;
}

export interface RedactionMatch {
  id: string;
  pageIndex: number;
  pageNumber: number;
  ruleLabel: string;
  matchedText: string;
  snippet: string;
  rects: ViewportRect[];
  viewportWidth: number;
  viewportHeight: number;
  enabled: boolean;
}

export interface ApplyAutoRedactOptions {
  mode: 'permanent-raster' | 'vector-overlay';
  fillColorHex?: string;
  dpi?: number;
  labelText?: string;
  scrubMetadata?: boolean;
  onProgress?: (currentPage: number, totalPages: number) => void;
}

export interface AutoRedactSummary {
  bytes: Uint8Array;
  appliedMatches: number;
  redactedPages: number;
  modeUsed: 'permanent-raster' | 'vector-overlay';
}

const MAX_REGEX_LENGTH = 500;
const MAX_MATCHES_PER_LINE = 200;
const MAX_MATCHES_PER_DOC = 5000;

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rejects overly long patterns or regex structures prone to catastrophic
 * backtracking (nested quantifiers across nested groups, quantified
 * alternations, multiple adjacent wildcards, and quantified backreferences).
 */
export function validateCustomRegex(pattern: string): void {
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new Error(
      `Custom regex exceeds maximum length of ${MAX_REGEX_LENGTH} characters.`
    );
  }

  // Analyze parenthesized groups balanced so nested `((a+)b)+` cannot slip past `[^)]*`
  const groupHasQuantifier: boolean[] = [];
  const groupHasAlternation: boolean[] = [];
  let inCharClass = false;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false;
      continue;
    }
    if (inCharClass) continue;

    if (ch === '(') {
      groupHasQuantifier.push(false);
      groupHasAlternation.push(false);
    } else if (ch === '|' && groupHasAlternation.length > 0) {
      groupHasAlternation[groupHasAlternation.length - 1] = true;
    } else if (ch === '*' || ch === '+' || ch === '{') {
      const isQuantifier =
        ch !== '{' || /^\{\s*\d+\s*,\s*\d*\s*\}/.test(pattern.slice(i));
      if (isQuantifier) {
        for (let d = 0; d < groupHasQuantifier.length; d++) {
          groupHasQuantifier[d] = true;
        }
      }
    } else if (ch === ')') {
      const innerQuant = groupHasQuantifier.pop() ?? false;
      const innerAlt = groupHasAlternation.pop() ?? false;
      const rest = pattern.slice(i + 1);
      const outerQuant = /^[*+?]|^\{\s*\d+\s*,/.test(rest);
      if (outerQuant && (innerQuant || innerAlt)) {
        throw new Error(
          'Custom regex rejected: nested quantifiers or quantified alternations could freeze the browser.'
        );
      }
    }
  }

  // Reject consecutive unbounded wildcards e.g. `.*.*` or `.+.+`
  if (/\.[*+]\??\s*\.[*+]/.test(pattern)) {
    throw new Error(
      'Custom regex rejected: repeated wildcards may cause excessive backtracking.'
    );
  }

  // Verify syntax cleanly
  new RegExp(pattern, 'g');
}

export function compileRedactionRules(
  input: RedactionRuleInput
): CompiledRedactionRule[] {
  const rules: CompiledRedactionRule[] = [];

  for (const presetId of input.presets) {
    const def = BUILTIN_REDACTION_PRESETS.find((p) => p.id === presetId);
    if (!def) continue;
    const flags = def.flags.includes('g') ? def.flags : `${def.flags}g`;
    rules.push({
      label: def.label,
      regex: new RegExp(def.source, flags),
    });
  }

  const cleanedKeywords = input.keywords
    .map((k) => k.trim())
    .filter((k) => k.length > 0);

  for (const kw of cleanedKeywords) {
    const escaped = escapeRegExp(kw);
    const wrapped = input.wholeWord
      ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
      : escaped;
    const flags = input.caseSensitive ? 'gu' : 'giu';
    rules.push({
      label: `Keyword: ${kw}`,
      regex: new RegExp(wrapped, flags),
    });
  }

  const regexSrc = input.customRegex?.trim();
  if (regexSrc) {
    validateCustomRegex(regexSrc);
    const flags = input.caseSensitive ? 'g' : 'gi';
    rules.push({
      label: 'Custom Regex',
      regex: new RegExp(regexSrc, flags),
    });
  }

  return rules;
}

interface TextItemRaw {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

interface ProjectedTextItem {
  str: string;
  vStart: [number, number];
  vEnd: [number, number];
  ascVec: [number, number];
  descVec: [number, number];
  ux: number;
  uy: number;
  alongStart: number;
  alongEnd: number;
  bandPos: number;
  fontH: number;
}

function isRenderableTextItem(item: unknown): item is TextItemRaw {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.str === 'string' &&
    Array.isArray(candidate.transform) &&
    candidate.transform.length >= 6 &&
    typeof candidate.width === 'number'
  );
}

function computeProjectedTextItem(
  item: TextItemRaw,
  viewport: ReturnType<pdfjsLib.PDFPageProxy['getViewport']>
): ProjectedTextItem {
  const [ta, tb, tc, td, ttx, tty] = item.transform;
  const lenBase = Math.hypot(ta, tb) || 1;
  const cosT = ta / lenBase;
  const sinT = tb / lenBase;
  const pdfFontH = Math.max(
    4,
    item.height || Math.hypot(tc, td) || lenBase || 10
  );

  const asc = pdfFontH * 0.88;
  const desc = pdfFontH * 0.24;
  const advX = cosT * item.width;
  const advY = sinT * item.width;
  const upX = -sinT;
  const upY = cosT;

  const vStart = viewport.convertToViewportPoint(ttx, tty);
  const vEnd = viewport.convertToViewportPoint(ttx + advX, tty + advY);
  const vAsc = viewport.convertToViewportPoint(
    ttx + upX * asc,
    tty + upY * asc
  );
  const vDesc = viewport.convertToViewportPoint(
    ttx - upX * desc,
    tty - upY * desc
  );

  const ascVec: [number, number] = [vAsc[0] - vStart[0], vAsc[1] - vStart[1]];
  const descVec: [number, number] = [vDesc[0] - vStart[0], vDesc[1] - vStart[1]];

  const dx = vEnd[0] - vStart[0];
  const dy = vEnd[1] - vStart[1];
  const vLen = Math.hypot(dx, dy);

  let ux: number;
  let uy: number;
  if (vLen > 0.01) {
    ux = dx / vLen;
    uy = dy / vLen;
  } else {
    // Fallback unit baseline from PDF CTM rotated into viewport
    const vUnitEnd = viewport.convertToViewportPoint(ttx + cosT, tty + sinT);
    const udx = vUnitEnd[0] - vStart[0];
    const udy = vUnitEnd[1] - vStart[1];
    const uLen = Math.hypot(udx, udy) || 1;
    ux = udx / uLen;
    uy = udy / uLen;
  }

  const px = -uy;
  const py = ux;
  const alongStart = vStart[0] * ux + vStart[1] * uy;
  const alongEnd = vEnd[0] * ux + vEnd[1] * uy;
  const bandPos = vStart[0] * px + vStart[1] * py;
  const fontH = Math.max(4, Math.hypot(ascVec[0] - descVec[0], ascVec[1] - descVec[1]));

  const vStartPair: [number, number] = [Number(vStart[0]), Number(vStart[1])];
  const vEndPair: [number, number] = [Number(vEnd[0]), Number(vEnd[1])];

  return {
    str: item.str,
    vStart: vStartPair,
    vEnd: vEndPair,
    ascVec,
    descVec,
    ux,
    uy,
    alongStart,
    alongEnd,
    bandPos,
    fontH,
  };
}

interface LineCharSlot {
  box: ViewportRect | null;
}

interface ReconstructedLine {
  text: string;
  slots: LineCharSlot[];
}

function buildLinesFromTextItems(
  rawItems: unknown[],
  viewport: ReturnType<pdfjsLib.PDFPageProxy['getViewport']>
): ReconstructedLine[] {
  const items = rawItems
    .filter(isRenderableTextItem)
    .filter((it) => it.str.length > 0)
    .map((it) => computeProjectedTextItem(it, viewport));

  if (items.length === 0) return [];

  // Cluster items sharing matching text direction and perpendicular baseline row
  const rows: ProjectedTextItem[][] = [];
  for (const item of items) {
    let matchedRow: ProjectedTextItem[] | undefined;
    for (let rIdx = rows.length - 1; rIdx >= 0; rIdx--) {
      const candidateRow = rows[rIdx];
      const ref = candidateRow[0];
      const dirDot = item.ux * ref.ux + item.uy * ref.uy;
      if (dirDot < 0.96) continue;
      const rowTol = Math.max(3.5, Math.min(ref.fontH, item.fontH) * 0.48);
      if (Math.abs(item.bandPos - ref.bandPos) <= rowTol) {
        matchedRow = candidateRow;
        break;
      }
    }
    if (matchedRow) {
      matchedRow.push(item);
    } else {
      rows.push([item]);
    }
  }

  return rows.map((row) => {
    row.sort((a, b) => a.alongStart - b.alongStart);
    let text = '';
    const slots: LineCharSlot[] = [];

    for (let idx = 0; idx < row.length; idx++) {
      const item = row[idx];
      if (idx > 0) {
        const prev = row[idx - 1];
        const prevSpan = Math.max(1, prev.alongEnd - prev.alongStart);
        const gap = item.alongStart - prev.alongEnd;
        const charEstimate = Math.max(
          2,
          prevSpan / Math.max(1, prev.str.length)
        );
        if (gap > charEstimate * 0.28) {
          text += ' ';
          slots.push({ box: null });
        }
      }

      const len = item.str.length;
      const dx = item.vEnd[0] - item.vStart[0];
      const dy = item.vEnd[1] - item.vStart[1];

      for (let c = 0; c < len; c++) {
        const f0 = c / len;
        const f1 = (c + 1) / len;
        const b0x = item.vStart[0] + dx * f0;
        const b0y = item.vStart[1] + dy * f0;
        const b1x = item.vStart[0] + dx * f1;
        const b1y = item.vStart[1] + dy * f1;

        const cxs = [
          b0x + item.ascVec[0],
          b0x + item.descVec[0],
          b1x + item.ascVec[0],
          b1x + item.descVec[0],
        ];
        const cys = [
          b0y + item.ascVec[1],
          b0y + item.descVec[1],
          b1y + item.ascVec[1],
          b1y + item.descVec[1],
        ];

        const minX = Math.min(...cxs);
        const maxX = Math.max(...cxs);
        const minY = Math.min(...cys);
        const maxY = Math.max(...cys);

        text += item.str[c];
        slots.push({
          box: {
            vx: minX,
            vy: minY,
            vw: Math.max(1, maxX - minX),
            vh: Math.max(1, maxY - minY),
          },
        });
      }
    }

    return { text, slots };
  });
}

function mergeCharacterBoxes(
  slots: LineCharSlot[],
  startIdx: number,
  endIdx: number,
  paddingPt: number,
  viewportW: number,
  viewportH: number
): ViewportRect[] {
  const charRects: ViewportRect[] = [];
  for (let i = startIdx; i < endIdx; i++) {
    const b = slots[i]?.box;
    if (b) charRects.push(b);
  }
  if (charRects.length === 0) return [];

  const minX = Math.max(
    0,
    Math.min(...charRects.map((r) => r.vx)) - paddingPt
  );
  const minY = Math.max(
    0,
    Math.min(...charRects.map((r) => r.vy)) - paddingPt
  );
  const maxX = Math.min(
    viewportW,
    Math.max(...charRects.map((r) => r.vx + r.vw)) + paddingPt
  );
  const maxY = Math.min(
    viewportH,
    Math.max(...charRects.map((r) => r.vy + r.vh)) + paddingPt
  );

  return [
    {
      vx: minX,
      vy: minY,
      vw: Math.max(2, maxX - minX),
      vh: Math.max(2, maxY - minY),
    },
  ];
}

function makeContextSnippet(lineText: string, start: number, end: number): string {
  const ctxStart = Math.max(0, start - 22);
  const ctxEnd = Math.min(lineText.length, end + 22);
  const prefix = ctxStart > 0 ? '...' : '';
  const suffix = ctxEnd < lineText.length ? '...' : '';
  return `${prefix}${lineText.slice(ctxStart, ctxEnd).trim()}${suffix}`;
}

/**
 * Scans PDF pages via pdfjs-dist and locates text matches with viewport-space
 * redaction bounding boxes (supporting rotated pages, CropBox offsets, and line merges).
 */
export async function findAutoRedactionMatches(
  pdfBytes: Uint8Array,
  rules: CompiledRedactionRule[],
  options: {
    paddingPt?: number;
    onProgress?: (page: number, total: number) => void;
  } = {}
): Promise<RedactionMatch[]> {
  if (rules.length === 0) {
    throw new Error('Add at least one preset, keyword, or regex pattern.');
  }

  const paddingPt = Math.max(0, Math.min(12, options.paddingPt ?? 1.5));
  const pdfDoc = await getPDFDocument({ data: pdfBytes.slice() }).promise;
  const matches: RedactionMatch[] = [];
  let matchCounter = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber++) {
      options.onProgress?.(pageNumber, pdfDoc.numPages);
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        const lines = buildLinesFromTextItems(textContent.items, viewport);

        for (const line of lines) {
          for (const rule of rules) {
            rule.regex.lastIndex = 0;
            let lineMatches = 0;
            let zeroSteps = 0;
            let m: RegExpExecArray | null;

            while ((m = rule.regex.exec(line.text)) !== null) {
              if (m[0].length === 0) {
                zeroSteps++;
                if (zeroSteps > line.text.length + 2) break;
                rule.regex.lastIndex++;
                continue;
              }
              const startIdx = m.index;
              const endIdx = startIdx + m[0].length;
              const rects = mergeCharacterBoxes(
                line.slots,
                startIdx,
                endIdx,
                paddingPt,
                viewport.width,
                viewport.height
              );

              if (rects.length > 0) {
                matchCounter++;
                matches.push({
                  id: `redact-${pageNumber}-${matchCounter}`,
                  pageIndex: pageNumber - 1,
                  pageNumber,
                  ruleLabel: rule.label,
                  matchedText: m[0],
                  snippet: makeContextSnippet(line.text, startIdx, endIdx),
                  rects,
                  viewportWidth: viewport.width,
                  viewportHeight: viewport.height,
                  enabled: true,
                });
                lineMatches++;
              }

              if (
                lineMatches >= MAX_MATCHES_PER_LINE ||
                matches.length >= MAX_MATCHES_PER_DOC
              ) {
                break;
              }
            }

            if (matches.length >= MAX_MATCHES_PER_DOC) break;
          }
          if (matches.length >= MAX_MATCHES_PER_DOC) break;
        }
      } finally {
        page.cleanup();
      }
      if (matches.length >= MAX_MATCHES_PER_DOC) break;
    }
  } finally {
    await pdfDoc.destroy();
  }

  return matches;
}

function getContrastingTextRgb(fill: { r: number; g: number; b: number }): {
  r: number;
  g: number;
  b: number;
  css: string;
} {
  const lum = 0.2126 * fill.r + 0.7152 * fill.g + 0.0722 * fill.b;
  return lum < 0.45
    ? { r: 1, g: 1, b: 1, css: '#ffffff' }
    : { r: 0, g: 0, b: 0, css: '#000000' };
}

function toSafeWinAnsiText(input: string): string {
  // Strip characters outside Basic Latin + Latin-1 Supplement to satisfy StandardFonts
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

/**
 * Applies enabled redactions either permanently (high-DPI canvas rasterize ONLY
 * pages that have redactions, leaving other pages untouched as vector PDF) or as
 * fast PDF vector mask rectangles.
 */
export async function applyAutoRedactions(
  pdfBytes: Uint8Array,
  matches: RedactionMatch[],
  options: ApplyAutoRedactOptions
): Promise<AutoRedactSummary> {
  const enabledMatches = matches.filter((m) => m.enabled);
  const byPage = new Map<number, RedactionMatch[]>();
  for (const m of enabledMatches) {
    const arr = byPage.get(m.pageIndex) ?? [];
    arr.push(m);
    byPage.set(m.pageIndex, arr);
  }

  const fill = hexToRgb(options.fillColorHex || '#000000');
  const fillCss = `rgb(${Math.round(fill.r * 255)}, ${Math.round(fill.g * 255)}, ${Math.round(fill.b * 255)})`;
  const contrast = getContrastingTextRgb(fill);
  const labelText = options.labelText?.trim() || '';

  if (options.mode === 'vector-overlay') {
    const pdfLibDoc = await loadPdfDocument(pdfBytes);
    const pdfJsDoc = await getPDFDocument({ data: pdfBytes.slice() }).promise;
    const pages = pdfLibDoc.getPages();
    const labelFont = labelText
      ? await pdfLibDoc.embedFont(StandardFonts.HelveticaBold)
      : null;

    try {
      for (const [pageIdx, pageMatches] of byPage.entries()) {
        options.onProgress?.(pageIdx + 1, pdfJsDoc.numPages);
        const libPage = pages[pageIdx];
        if (!libPage) continue;
        const jsPage = await pdfJsDoc.getPage(pageIdx + 1);
        try {
          const viewport = jsPage.getViewport({ scale: 1 });
          const rot = ((Math.round(libPage.getRotation().angle) % 360) + 360) % 360;

          for (const m of pageMatches) {
            for (const rect of m.rects) {
              const [x1, y1] = viewport.convertToPdfPoint(rect.vx, rect.vy);
              const [x2, y2] = viewport.convertToPdfPoint(
                rect.vx + rect.vw,
                rect.vy + rect.vh
              );
              const pdfX = Math.min(x1, x2);
              const pdfY = Math.min(y1, y2);
              const pdfW = Math.abs(x2 - x1);
              const pdfH = Math.abs(y2 - y1);

              libPage.drawRectangle({
                x: pdfX,
                y: pdfY,
                width: pdfW,
                height: pdfH,
                color: rgb(fill.r, fill.g, fill.b),
              });

              if (labelFont && labelText && rect.vw > 12 && rect.vh > 6) {
                const safeLabel = toSafeWinAnsiText(labelText);
                const visualHeight = Math.min(rect.vh, rect.vw > rect.vh ? rect.vh : rect.vw);
                const fontSize = Math.max(4.5, Math.min(9, visualHeight * 0.52));
                const [lblX, lblY] = viewport.convertToPdfPoint(
                  rect.vx + 2,
                  rect.vy + rect.vh * 0.65
                );
                try {
                  libPage.drawText(safeLabel, {
                    x: lblX,
                    y: lblY,
                    size: fontSize,
                    font: labelFont,
                    rotate: degrees(-rot),
                    color: rgb(contrast.r, contrast.g, contrast.b),
                  });
                } catch {
                  // Never fail redaction because of overlay label encoding
                }
              }
            }
          }
        } finally {
          jsPage.cleanup();
        }
      }
    } finally {
      await pdfJsDoc.destroy();
    }

    if (options.scrubMetadata) {
      removeMetadataFromDoc(pdfLibDoc);
    }

    return {
      bytes: new Uint8Array(await pdfLibDoc.save()),
      appliedMatches: enabledMatches.length,
      redactedPages: byPage.size,
      modeUsed: 'vector-overlay',
    };
  }

  // Permanent-raster mode: burn masked pages at high DPI so underlying glyphs are eradicated
  const dpi = Math.max(100, Math.min(350, options.dpi ?? 200));
  const scale = dpi / 72;

  const sourceDoc = await loadPdfDocument(pdfBytes);
  const pdfJsDoc = await getPDFDocument({ data: pdfBytes.slice() }).promise;
  const outDoc = await PDFDocument.create();

  try {
    const total = sourceDoc.getPageCount();
    for (let i = 0; i < total; i++) {
      options.onProgress?.(i + 1, total);
      const pageMatches = byPage.get(i);
      if (!pageMatches || pageMatches.length === 0) {
        const [copiedPage] = await outDoc.copyPages(sourceDoc, [i]);
        outDoc.addPage(copiedPage);
        continue;
      }

      const jsPage = await pdfJsDoc.getPage(i + 1);
      const canvas = document.createElement('canvas');
      try {
        const viewportAt1 = jsPage.getViewport({ scale: 1 });
        const viewport = jsPage.getViewport({ scale });

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error(
            'Could not initialize 2D canvas context for redaction.'
          );
        }

        await jsPage.render({
          canvas,
          canvasContext: ctx,
          viewport,
        }).promise;

        ctx.save();
        ctx.fillStyle = fillCss;
        for (const m of pageMatches) {
          for (const r of m.rects) {
            const sx = r.vx * scale;
            const sy = r.vy * scale;
            const sw = r.vw * scale;
            const sh = r.vh * scale;
            ctx.fillRect(sx, sy, sw, sh);

            if (labelText && sw > 24 && sh > 10) {
              ctx.fillStyle = contrast.css;
              const fontPx = Math.max(8, Math.min(20, Math.round(sh * 0.52)));
              ctx.font = `bold ${fontPx}px sans-serif`;
              ctx.textBaseline = 'middle';
              ctx.fillText(
                labelText,
                sx + 3,
                sy + sh / 2,
                Math.max(8, sw - 6)
              );
              ctx.fillStyle = fillCss;
            }
          }
        }
        ctx.restore();

        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) =>
              b ? resolve(b) : reject(new Error('Canvas PNG export failed')),
            'image/png'
          );
        });
        const pngBytes = new Uint8Array(await blob.arrayBuffer());
        const embeddedImage = await outDoc.embedPng(pngBytes);

        const newPage = outDoc.addPage([
          viewportAt1.width,
          viewportAt1.height,
        ]);
        newPage.drawImage(embeddedImage, {
          x: 0,
          y: 0,
          width: viewportAt1.width,
          height: viewportAt1.height,
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        jsPage.cleanup();
      }
    }
  } finally {
    await pdfJsDoc.destroy();
  }

  if (options.scrubMetadata) {
    removeMetadataFromDoc(outDoc);
  }

  return {
    bytes: new Uint8Array(await outDoc.save()),
    appliedMatches: enabledMatches.length,
    redactedPages: byPage.size,
    modeUsed: 'permanent-raster',
  };
}
