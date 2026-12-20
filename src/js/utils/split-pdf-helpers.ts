import type { QpdfInstanceExtended } from '@/types';

export function parseRangeGroups(
  input: string,
  totalPages: number
): { groups: number[][]; indices: number[] } {
  const groups: number[][] = [];
  const indices: number[] = [];

  for (const range of input.split(',')) {
    const trimmedRange = range.trim();
    if (!trimmedRange) continue;

    const groupIndices: number[] = [];
    if (trimmedRange.includes('-')) {
      const [start, end] = trimmedRange.split('-').map(Number);
      if (
        isNaN(start) ||
        isNaN(end) ||
        start < 1 ||
        end > totalPages ||
        start > end
      )
        continue;
      for (let i = start; i <= end; i++) groupIndices.push(i - 1);
    } else {
      const pageNum = Number(trimmedRange);
      if (isNaN(pageNum) || pageNum < 1 || pageNum > totalPages) continue;
      groupIndices.push(pageNum - 1);
    }

    if (groupIndices.length > 0) {
      groups.push(groupIndices);
      indices.push(...groupIndices);
    }
  }

  return { groups, indices };
}

export function evenOddIndices(
  choice: 'even' | 'odd',
  totalPages: number
): number[] {
  const indices: number[] = [];
  for (let i = 0; i < totalPages; i++) {
    if (choice === 'even' && (i + 1) % 2 === 0) indices.push(i);
    if (choice === 'odd' && (i + 1) % 2 !== 0) indices.push(i);
  }
  return indices;
}

export function allPagesIndices(totalPages: number): number[] {
  return Array.from({ length: totalPages }, (_, i) => i);
}

export function nTimesGroups(nValue: number, totalPages: number): number[][] {
  const groups: number[][] = [];
  const numSplits = Math.ceil(totalPages / nValue);
  for (let i = 0; i < numSplits; i++) {
    const startPage = i * nValue;
    const endPage = Math.min(startPage + nValue - 1, totalPages - 1);
    groups.push(
      Array.from(
        { length: endPage - startPage + 1 },
        (_, idx) => startPage + idx
      )
    );
  }
  return groups;
}

export function bookmarkSplitGroups(
  splitPages: number[],
  totalPages: number
): number[][] {
  const sorted = [...splitPages].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (let i = 0; i < sorted.length; i++) {
    const startPage = i === 0 ? 0 : sorted[i];
    const endPage = i < sorted.length - 1 ? sorted[i + 1] - 1 : totalPages - 1;
    groups.push(
      Array.from(
        { length: endPage - startPage + 1 },
        (_, idx) => startPage + idx
      )
    );
  }
  return groups;
}

export function groupFilename(group: number[]): string {
  const minPage = Math.min(...group) + 1;
  const maxPage = Math.max(...group) + 1;
  return minPage === maxPage
    ? `page-${minPage}.pdf`
    : `pages-${minPage}-${maxPage}.pdf`;
}

export function uniqueZipName(
  name: string,
  usedNames: Map<string, number>
): string {
  const seen = usedNames.get(name);
  if (seen !== undefined) {
    usedNames.set(name, seen + 1);
    return name.replace(/\.pdf$/, `-${seen + 1}.pdf`);
  }
  usedNames.set(name, 0);
  return name;
}

export function pagesToSpec(indices: number[]): string {
  return indices.map((index) => index + 1).join(',');
}

export function extractPagesWithQpdf(
  qpdf: QpdfInstanceExtended,
  inputPath: string,
  indices: number[],
  outputPath = '/split-output.pdf'
): Uint8Array {
  const exitCode = qpdf.callMain([
    inputPath,
    '--remove-unreferenced-resources=yes',
    '--pages',
    '.',
    pagesToSpec(indices),
    '--',
    outputPath,
  ]);
  try {
    if (exitCode !== 0 && exitCode !== 3) {
      throw new Error(`Failed to extract pages (qpdf exit code ${exitCode}).`);
    }
    const bytes = qpdf.FS.readFile(outputPath, { encoding: 'binary' });
    if (!bytes || bytes.length === 0) {
      throw new Error('Page extraction produced an empty PDF.');
    }
    return bytes;
  } finally {
    try {
      qpdf.FS.unlink(outputPath);
    } catch (cleanupError) {
      console.warn('Failed to clean up qpdf output file:', cleanupError);
    }
  }
}

export interface SizeSplitChunk {
  indices: number[];
  bytes: Uint8Array;
  oversizedSinglePage: boolean;
}

export function parseMaxSizeBytes(value: number, unit: 'KB' | 'MB'): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('Target file size must be a positive number.');
  }
  const multiplier = unit === 'KB' ? 1024 : 1024 * 1024;
  const bytes = Math.floor(value * multiplier);
  if (bytes < 1024) {
    throw new Error('Target file size must be at least 1 KB.');
  }
  return bytes;
}

function makeRange(start: number, count: number): number[] {
  return Array.from({ length: count }, (_, idx) => start + idx);
}

/**
 * Splits a multi-page PDF into consecutive chunks where each chunk's byte size
 * is <= maxBytes (unless an individual page already exceeds maxBytes, in which
 * case that page is emitted as a single-page chunk flagged oversizedSinglePage).
 */
export async function splitByMaxBytes(
  totalPages: number,
  maxBytes: number,
  extractChunk: (indices: number[]) => Promise<Uint8Array>,
  estimatedTotalBytes?: number,
  onProgress?: (
    chunkIndex: number,
    currentPage: number,
    totalPages: number
  ) => void
): Promise<SizeSplitChunk[]> {
  if (totalPages <= 0) return [];
  if (!Number.isFinite(maxBytes) || maxBytes < 1024) {
    throw new Error('Maximum chunk size must be at least 1 KB.');
  }

  let avgBytesPerPage =
    estimatedTotalBytes && estimatedTotalBytes > 0
      ? Math.max(1024, estimatedTotalBytes / totalPages)
      : 50 * 1024;

  const chunks: SizeSplitChunk[] = [];
  let start = 0;

  while (start < totalPages) {
    onProgress?.(chunks.length + 1, start + 1, totalPages);
    const remaining = totalPages - start;
    const cached = new Map<number, Uint8Array>();

    const testCount = async (count: number): Promise<Uint8Array> => {
      const existing = cached.get(count);
      if (existing) return existing;
      const data = await extractChunk(makeRange(start, count));
      cached.set(count, data);
      return data;
    };

    if (remaining === 1) {
      const oneBytes = await testCount(1);
      chunks.push({
        indices: [start],
        bytes: oneBytes,
        oversizedSinglePage: oneBytes.length > maxBytes,
      });
      start += 1;
      continue;
    }

    const initialGuess = Math.max(
      1,
      Math.min(remaining, Math.floor((maxBytes * 0.9) / avgBytesPerPage))
    );
    const initialBytes = await testCount(initialGuess);

    let low: number;
    let high = remaining;

    if (initialBytes.length > maxBytes) {
      const oneBytes = await testCount(1);
      if (oneBytes.length > maxBytes) {
        chunks.push({
          indices: [start],
          bytes: oneBytes,
          oversizedSinglePage: true,
        });
        start += 1;
        continue;
      }
      low = 1;
      high = initialGuess - 1;
    } else {
      low = initialGuess;
      if (low === remaining) {
        chunks.push({
          indices: makeRange(start, remaining),
          bytes: initialBytes,
          oversizedSinglePage: false,
        });
        break;
      }

      // Exponentially expand until we exceed maxBytes or reach end
      let probe = low;
      while (probe < remaining) {
        const nextProbe = Math.min(remaining, probe * 2);
        const nextBytes = await testCount(nextProbe);
        if (nextBytes.length <= maxBytes) {
          low = nextProbe;
          probe = nextProbe;
          if (low === remaining) {
            chunks.push({
              indices: makeRange(start, remaining),
              bytes: nextBytes,
              oversizedSinglePage: false,
            });
            start = totalPages;
            break;
          }
        } else {
          high = nextProbe - 1;
          break;
        }
      }
      if (start >= totalPages) break;
    }

    // Binary search [low..high] for the largest fitting count
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const midBytes = await testCount(mid);
      if (midBytes.length <= maxBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    const bestBytes = await testCount(low);
    chunks.push({
      indices: makeRange(start, low),
      bytes: bestBytes,
      oversizedSinglePage: false,
    });
    if (bestBytes.length > 0) {
      avgBytesPerPage = Math.max(1024, bestBytes.length / low);
    }
    start += low;
  }

  return chunks;
}
