import type * as pdfjsLib from 'pdfjs-dist';
import { getPDFDocument } from './helpers.js';

export interface HeadingCandidate {
  text: string;
  fontSize: number;
  pageNumber: number;
}

export interface AutoRenameAnalysis {
  originalFilename: string;
  suggestedStem: string;
  suggestedFilename: string;
  candidates: HeadingCandidate[];
  pageScanned: number;
  fallbackUsed: boolean;
}

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)$/i;
const FORBIDDEN_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g;
const PUNCTUATION_ONLY_RE = /^[\W_]+$/;

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    } else {
      out += ' ';
    }
  }
  return out;
}

function isPageNumberNoise(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (/^\d{1,3}$/.test(lower)) return true;
  if (/^\d+\s*\/\s*\d+$/.test(lower)) return true;
  if (lower.startsWith('page ')) {
    const rest = lower.slice(5).trim();
    if (/^\d+$/.test(rest) || /^\d+\s+(?:of|\/)\s+\d+$/.test(rest)) {
      return true;
    }
  }
  return false;
}

function cleanStemCore(raw: string): string {
  let cleaned = stripControlChars(raw)
    .replace(FORBIDDEN_FILENAME_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/g, '');

  const chars = Array.from(cleaned);
  if (chars.length > 110) {
    cleaned = chars
      .slice(0, 110)
      .join('')
      .trim()
      .replace(/[.\s-]+$/g, '');
  }

  const firstDotSegment = cleaned.split('.')[0]?.trim() || '';
  if (!cleaned || WINDOWS_RESERVED_RE.test(firstDotSegment)) {
    return '';
  }

  return cleaned;
}

export function sanitizeFilenameStem(
  rawText: string,
  fallbackStem = 'document'
): string {
  const cleaned = cleanStemCore(rawText);
  if (cleaned) return cleaned;
  return cleanStemCore(fallbackStem) || 'document';
}

export function deduplicateFilenameStem(
  stem: string,
  usedFilenamesLower: Set<string>
): string {
  let candidate = `${stem}.pdf`;
  let counter = 2;
  while (usedFilenamesLower.has(candidate.toLowerCase())) {
    candidate = `${stem} (${counter}).pdf`;
    counter++;
  }
  usedFilenamesLower.add(candidate.toLowerCase());
  return candidate;
}

export interface TextLineInput {
  text: string;
  fontSize: number;
  yPos: number;
}

/**
 * Pure ranking algorithm to pick the best title/heading from extracted page lines.
 */
export function selectBestHeadingCandidates(
  lines: TextLineInput[],
  pageNumber: number
): HeadingCandidate[] {
  const meaningful = lines
    .map((l) => ({
      ...l,
      fontSize: Math.round(l.fontSize * 10) / 10,
      text: l.text.replace(/\s+/g, ' ').trim(),
    }))
    .filter(
      (l) =>
        l.text.length >= 2 &&
        !PUNCTUATION_ONLY_RE.test(l.text) &&
        !isPageNumberNoise(l.text)
    )
    .sort((a, b) => a.yPos - b.yPos);

  if (meaningful.length === 0) return [];

  const maxFont = Math.max(...meaningful.map((l) => l.fontSize));
  const candidates: HeadingCandidate[] = [];

  // Strict transitive comparator using rounded fontSize then reading-order Y
  const byFontThenTop = meaningful
    .map((line, idx) => ({ line, idx }))
    .sort((a, b) => {
      if (b.line.fontSize !== a.line.fontSize) {
        return b.line.fontSize - a.line.fontSize;
      }
      if (a.line.yPos !== b.line.yPos) {
        return a.line.yPos - b.line.yPos;
      }
      return a.idx - b.idx;
    });

  const usedLineIndexes = new Set<number>();

  for (const entry of byFontThenTop) {
    if (usedLineIndexes.has(entry.idx)) continue;
    const anchor = entry.line;

    // Join immediate vertically consecutive lines with closely matching large font size
    const groupTexts = [anchor.text];
    usedLineIndexes.add(entry.idx);
    let prevY = anchor.yPos;

    for (
      let nextIdx = entry.idx + 1;
      nextIdx < meaningful.length && groupTexts.length < 3;
      nextIdx++
    ) {
      if (usedLineIndexes.has(nextIdx)) continue;
      const next = meaningful[nextIdx];
      const sameScale =
        Math.abs(next.fontSize - anchor.fontSize) <=
        Math.max(1.5, anchor.fontSize * 0.12);
      const yDelta = next.yPos - prevY;
      if (sameScale && yDelta >= 0 && yDelta <= anchor.fontSize * 2.4) {
        groupTexts.push(next.text);
        usedLineIndexes.add(nextIdx);
        prevY = next.yPos;
      } else {
        break;
      }
    }

    const joined = groupTexts.join(' ').replace(/\s+/g, ' ').trim();
    if (
      joined.length >= 2 &&
      !candidates.some((c) => c.text.toLowerCase() === joined.toLowerCase())
    ) {
      candidates.push({
        text: joined,
        fontSize: anchor.fontSize,
        pageNumber,
      });
    }

    if (candidates.length >= 4 || anchor.fontSize < maxFont * 0.45) break;
  }

  return candidates;
}

interface RawTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

function isRawTextItem(val: unknown): val is RawTextItem {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.str === 'string' &&
    Array.isArray(obj.transform) &&
    obj.transform.length >= 6 &&
    typeof obj.width === 'number'
  );
}

async function extractLinesFromPage(
  page: pdfjsLib.PDFPageProxy
): Promise<TextLineInput[]> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  interface Token {
    str: string;
    ux: number;
    uy: number;
    alongStart: number;
    alongEnd: number;
    bandPos: number;
    viewportTopY: number;
    fontSize: number;
  }

  const tokens: Token[] = [];
  for (const raw of textContent.items) {
    if (!isRawTextItem(raw) || !raw.str) continue;
    const [ta, tb, tc, td, ttx, tty] = raw.transform;
    const baseLen = Math.hypot(ta, tb) || 1;
    const cosT = ta / baseLen;
    const sinT = tb / baseLen;

    const vStart = viewport.convertToViewportPoint(ttx, tty);
    const vEnd = viewport.convertToViewportPoint(
      ttx + cosT * raw.width,
      tty + sinT * raw.width
    );

    const dx = vEnd[0] - vStart[0];
    const dy = vEnd[1] - vStart[1];
    const vLen = Math.hypot(dx, dy);

    let ux: number;
    let uy: number;
    if (vLen > 0.01) {
      ux = dx / vLen;
      uy = dy / vLen;
    } else {
      const vUnit = viewport.convertToViewportPoint(ttx + cosT, tty + sinT);
      const udx = vUnit[0] - vStart[0];
      const udy = vUnit[1] - vStart[1];
      const uLen = Math.hypot(udx, udy) || 1;
      ux = udx / uLen;
      uy = udy / uLen;
    }

    const px = -uy;
    const py = ux;
    const fontSize = Math.max(
      4,
      raw.height || Math.hypot(tc, td) || baseLen || 10
    );

    tokens.push({
      str: raw.str,
      ux,
      uy,
      alongStart: vStart[0] * ux + vStart[1] * uy,
      alongEnd: vEnd[0] * ux + vEnd[1] * uy,
      bandPos: vStart[0] * px + vStart[1] * py,
      viewportTopY: Math.min(vStart[1], vEnd[1]),
      fontSize,
    });
  }

  if (tokens.length === 0) return [];

  const rows: Token[][] = [];
  for (const token of tokens) {
    let matchedRow: Token[] | undefined;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      const ref = row[0];
      if (token.ux * ref.ux + token.uy * ref.uy < 0.96) continue;
      const tol = Math.max(3.5, Math.min(ref.fontSize, token.fontSize) * 0.5);
      if (Math.abs(token.bandPos - ref.bandPos) <= tol) {
        matchedRow = row;
        break;
      }
    }
    if (matchedRow) {
      matchedRow.push(token);
    } else {
      rows.push([token]);
    }
  }

  return rows.map((row) => {
    row.sort((a, b) => a.alongStart - b.alongStart);
    let text = '';
    let maxFont = 0;

    row.forEach((tok, idx) => {
      if (idx > 0) {
        const prev = row[idx - 1];
        const prevSpan = Math.max(1, prev.alongEnd - prev.alongStart);
        const gap = tok.alongStart - prev.alongEnd;
        const charW = Math.max(2, prevSpan / Math.max(1, prev.str.length));
        if (gap > charW * 0.3 && !text.endsWith(' ')) {
          text += ' ';
        }
      }
      text += tok.str;
      if (tok.fontSize > maxFont) maxFont = tok.fontSize;
    });

    return {
      text: text.trim(),
      fontSize: maxFont,
      yPos: row[0].viewportTopY,
    };
  });
}

/**
 * Inspects page 1 (or page 2 fallback if page 1 is blank/scanned) of a PDF and
 * proposes a clean filename derived from the largest visual heading.
 */
export async function analyzePdfHeadingForRename(
  pdfBytes: Uint8Array,
  originalFilename: string,
  usedFilenamesLower: Set<string>,
  options: { useMetadataTitleFallback?: boolean } = {}
): Promise<AutoRenameAnalysis> {
  const originalStem = originalFilename.replace(/\.pdf$/i, '') || 'document';
  const pdfDoc = await getPDFDocument({ data: pdfBytes.slice() }).promise;

  try {
    let candidates: HeadingCandidate[] = [];
    let pageScanned = 1;
    const maxPagesToCheck = Math.min(2, pdfDoc.numPages);

    for (let p = 1; p <= maxPagesToCheck; p++) {
      const page = await pdfDoc.getPage(p);
      try {
        const lines = await extractLinesFromPage(page);
        const found = selectBestHeadingCandidates(lines, p);
        if (found.length > 0) {
          candidates = found;
          pageScanned = p;
          break;
        }
      } finally {
        page.cleanup();
      }
    }

    let fallbackUsed = false;
    let rawBest = candidates[0]?.text || '';

    if (!rawBest && options.useMetadataTitleFallback) {
      try {
        const meta = await pdfDoc.getMetadata();
        const infoTitle = (meta?.info as Record<string, unknown> | undefined)
          ?.Title;
        if (typeof infoTitle === 'string' && infoTitle.trim().length >= 2) {
          rawBest = infoTitle.trim();
          fallbackUsed = true;
        }
      } catch {
        // Metadata fallback optional
      }
    }

    if (!rawBest) {
      rawBest = originalStem;
      fallbackUsed = true;
    }

    const stem = sanitizeFilenameStem(rawBest, originalStem);
    const suggestedFilename = deduplicateFilenameStem(
      stem,
      usedFilenamesLower
    );

    return {
      originalFilename,
      suggestedStem: stem,
      suggestedFilename,
      candidates,
      pageScanned,
      fallbackUsed,
    };
  } finally {
    await pdfDoc.destroy();
  }
}
