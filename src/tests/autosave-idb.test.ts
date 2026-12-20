import { describe, it, expect } from 'vitest';
import {
  computeBufferSha256,
  isValidPdfBuffer,
  formatRelativeTime,
} from '../js/utils/autosave-idb.js';

function strToArrayBuffer(str: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(str);
  return bytes.slice().buffer;
}

describe('autosave-idb integrity helpers', () => {
  it('validates PDF header and %%EOF trailer', () => {
    const valid = strToArrayBuffer('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    expect(isValidPdfBuffer(valid)).toBe(true);

    const truncated = strToArrayBuffer('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    expect(isValidPdfBuffer(truncated)).toBe(false);

    const badHeader = strToArrayBuffer('NOTPDF-1.7\n%%EOF');
    expect(isValidPdfBuffer(badHeader)).toBe(false);

    const empty = new ArrayBuffer(0);
    expect(isValidPdfBuffer(empty)).toBe(false);
    expect(isValidPdfBuffer(null)).toBe(false);
  });

  it('detects single-bit flip via SHA-256 digest', async () => {
    const original = strToArrayBuffer('%PDF-1.7\nsample pdf payload\n%%EOF');
    const hash1 = await computeBufferSha256(original);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/);

    // Flip 1 bit in a cloned copy
    const flipped = original.slice(0);
    const view = new Uint8Array(flipped);
    view[12] ^= 0x01;
    const hash2 = await computeBufferSha256(flipped);

    expect(hash2).not.toBe(hash1);
  });

  it('formats relative timestamps cleanly', () => {
    const now = Date.now();
    expect(formatRelativeTime(now - 10_000)).toBe('just now');
    expect(formatRelativeTime(now - 5 * 60_000)).toBe('5m ago');
    expect(formatRelativeTime(now - 3 * 3600_000)).toBe('3h ago');
  });
});
