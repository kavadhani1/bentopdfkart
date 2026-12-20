import { getPDFDocument } from './helpers.js';

export interface CropBoxNormalized {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectPhotoOptions {
  /** Color delta from background border median (10..80, default 26) */
  sensitivityThreshold?: number;
  /** Minimum photo area fraction relative to full page area (0.005..0.25, default 0.018) */
  minAreaFraction?: number;
  /** Extra outward margin fraction per box (default 0.004) */
  paddingFraction?: number;
}

export interface CroppedPhotoOutput {
  id: string;
  sourceName: string;
  pageNumber: number;
  photoIndex: number;
  widthPx: number;
  heightPx: number;
  filename: string;
  format: 'png' | 'jpeg';
  bytes: Uint8Array;
}

function medianOfSorted(arr: number[]): number {
  if (arr.length === 0) return 255;
  arr.sort((a, b) => a - b);
  return arr[Math.floor(arr.length / 2)];
}

function estimateBorderBackgroundColor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const border = Math.max(2, Math.min(12, Math.floor(Math.min(width, height) * 0.025)));
  const stride = Math.max(1, Math.floor((width + height) / 250));

  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      if (x < border || x >= width - border || y < border || y >= height - border) {
        const idx = (y * width + x) * 4;
        rs.push(rgba[idx]);
        gs.push(rgba[idx + 1]);
        bs.push(rgba[idx + 2]);
      }
    }
  }

  return [medianOfSorted(rs), medianOfSorted(gs), medianOfSorted(bs)];
}

/**
 * Separable O(W*H) horizontal + vertical binary dilation using sliding window counts.
 */
function dilateBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  if (radius <= 0) return mask;

  const horiz = new Uint8Array(width * height);
  const vert = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let windowSum = 0;
    for (let x = 0; x <= Math.min(width - 1, radius); x++) {
      windowSum += mask[rowOff + x];
    }
    for (let x = 0; x < width; x++) {
      horiz[rowOff + x] = windowSum > 0 ? 1 : 0;
      const removeIdx = x - radius;
      const addIdx = x + radius + 1;
      if (removeIdx >= 0) windowSum -= mask[rowOff + removeIdx];
      if (addIdx < width) windowSum += mask[rowOff + addIdx];
    }
  }

  for (let x = 0; x < width; x++) {
    let windowSum = 0;
    for (let y = 0; y <= Math.min(height - 1, radius); y++) {
      windowSum += horiz[y * width + x];
    }
    for (let y = 0; y < height; y++) {
      vert[y * width + x] = windowSum > 0 ? 1 : 0;
      const removeY = y - radius;
      const addY = y + radius + 1;
      if (removeY >= 0) windowSum -= horiz[removeY * width + x];
      if (addY < height) windowSum += horiz[addY * width + x];
    }
  }

  return vert;
}

/**
 * Pure connected-component rectangular region detector on RGBA image data.
 * Detects multiple scanned photos/receipts on light or dark scanner beds
 * and returns normalized [0..1] bounding boxes sorted top-to-bottom, left-to-right.
 */
export function detectScannedPhotoRegions(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: DetectPhotoOptions = {}
): CropBoxNormalized[] {
  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return [];
  }

  const threshold = Math.max(8, Math.min(90, options.sensitivityThreshold ?? 26));
  const minAreaFraction = Math.max(
    0.004,
    Math.min(0.4, options.minAreaFraction ?? 0.018)
  );
  const paddingFraction = Math.max(
    0,
    Math.min(0.05, options.paddingFraction ?? 0.004)
  );

  const [bgR, bgG, bgB] = estimateBorderBackgroundColor(rgba, width, height);
  const totalPixels = width * height;
  const fgMask = new Uint8Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const dr = Math.abs(rgba[p] - bgR);
    const dg = Math.abs(rgba[p + 1] - bgG);
    const db = Math.abs(rgba[p + 2] - bgB);
    const maxDiff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
    if (maxDiff > threshold) {
      fgMask[i] = 1;
    }
  }

  const dilateRadius = Math.max(
    3,
    Math.min(18, Math.round(Math.min(width, height) * 0.012))
  );
  const closedMask = dilateBinaryMask(fgMask, width, height, dilateRadius);

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const minAreaPx = totalPixels * minAreaFraction;
  const minSidePx = Math.max(16, Math.round(Math.min(width, height) * 0.05));

  interface PixelBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  const boxes: PixelBox[] = [];

  for (let start = 0; start < totalPixels; start++) {
    if (!closedMask[start] || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let fgCount = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;

      // Measure tight bounding box using ONLY true undilated foreground pixels
      if (fgMask[idx]) {
        fgCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      // 4-connectivity neighbor traversal (sufficient because mask was dilated)
      if (x > 0) {
        const left = idx - 1;
        if (closedMask[left] && !visited[left]) {
          visited[left] = 1;
          queue[tail++] = left;
        }
      }
      if (x + 1 < width) {
        const right = idx + 1;
        if (closedMask[right] && !visited[right]) {
          visited[right] = 1;
          queue[tail++] = right;
        }
      }
      if (y > 0) {
        const up = idx - width;
        if (closedMask[up] && !visited[up]) {
          visited[up] = 1;
          queue[tail++] = up;
        }
      }
      if (y + 1 < height) {
        const down = idx + width;
        if (closedMask[down] && !visited[down]) {
          visited[down] = 1;
          queue[tail++] = down;
        }
      }
    }

    if (fgCount === 0 || maxX < minX || maxY < minY) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const minForeground = Math.max(64, minAreaPx * 0.15);
    if (
      bw * bh < minAreaPx ||
      bw < minSidePx ||
      bh < minSidePx ||
      fgCount < minForeground
    ) {
      continue;
    }

    boxes.push({ minX, minY, maxX, maxY });
  }

  // Filter out tiny boxes fully inside larger detected boxes
  const merged = boxes.filter((a, idxA) => {
    for (let idxB = 0; idxB < boxes.length; idxB++) {
      if (idxA === idxB) continue;
      const b = boxes[idxB];
      const contains =
        b.minX <= a.minX &&
        b.minY <= a.minY &&
        b.maxX >= a.maxX &&
        b.maxY >= a.maxY;
      if (contains) return false;
    }
    return true;
  });

  // Sort reading order: top-to-bottom bands, then left-to-right
  merged.sort((a, b) => {
    const bandTol = Math.max(12, height * 0.08);
    if (Math.abs(a.minY - b.minY) <= bandTol) {
      return a.minX - b.minX;
    }
    return a.minY - b.minY;
  });

  const padX = width * paddingFraction;
  const padY = height * paddingFraction;

  return merged.map((b) => {
    const x0 = Math.max(0, b.minX - padX);
    const y0 = Math.max(0, b.minY - padY);
    const x1 = Math.min(width, b.maxX + 1 + padX);
    const y1 = Math.min(height, b.maxY + 1 + padY);
    return {
      x: x0 / width,
      y: y0 / height,
      width: (x1 - x0) / width,
      height: (y1 - y0) / height,
    };
  });
}

async function canvasToBytes(
  canvas: HTMLCanvasElement,
  format: 'png' | 'jpeg'
): Promise<Uint8Array> {
  const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const quality = format === 'jpeg' ? 0.93 : undefined;
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))),
      mime,
      quality
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Renders PDF pages locally via pdfjs-dist, runs contour/connected-component
 * segmentation on an analysis pass, and crops high-DPI individual photo images.
 */
export async function extractCroppedScannedPhotos(
  pdfBytes: Uint8Array,
  sourceFilename: string,
  options: DetectPhotoOptions & {
    dpi?: number;
    outputFormat?: 'png' | 'jpeg';
    onProgress?: (page: number, total: number) => void;
  } = {}
): Promise<CroppedPhotoOutput[]> {
  const dpi = Math.max(100, Math.min(300, options.dpi ?? 200));
  const outputFormat = options.outputFormat === 'jpeg' ? 'jpeg' : 'png';
  const scale = dpi / 72;
  const baseStem =
    sourceFilename.replace(/\.pdf$/i, '').replace(/[^\w.-]+/g, '_') || 'scan';

  const pdfDoc = await getPDFDocument({ data: pdfBytes.slice() }).promise;
  const results: CroppedPhotoOutput[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber++) {
      options.onProgress?.(pageNumber, pdfDoc.numPages);
      const page = await pdfDoc.getPage(pageNumber);
      const analysisCanvas = document.createElement('canvas');
      const hiCanvas = document.createElement('canvas');

      try {
        // Step 1: Downscaled analysis render (~700px max edge for fast O(W*H) segmentation)
        const baseVp = page.getViewport({ scale: 1 });
        const analysisScale = Math.min(
          1.5,
          700 / Math.max(1, Math.max(baseVp.width, baseVp.height))
        );
        const analysisVp = page.getViewport({ scale: analysisScale });

        analysisCanvas.width = Math.max(16, Math.round(analysisVp.width));
        analysisCanvas.height = Math.max(16, Math.round(analysisVp.height));
        const analysisCtx = analysisCanvas.getContext('2d', {
          willReadFrequently: true,
        });
        if (!analysisCtx) continue;

        await page.render({
          canvas: analysisCanvas,
          canvasContext: analysisCtx,
          viewport: analysisVp,
        }).promise;

        const imageData = analysisCtx.getImageData(
          0,
          0,
          analysisCanvas.width,
          analysisCanvas.height
        );
        const regions = detectScannedPhotoRegions(
          imageData.data,
          analysisCanvas.width,
          analysisCanvas.height,
          options
        );

        if (regions.length === 0) continue;

        // Step 2: Clamp max canvas dimensions safely (<= 4096px side, <= 16MP)
        const MAX_SIDE_PX = 4096;
        const MAX_PIXELS = 16_000_000;
        const maxScaleBySide =
          MAX_SIDE_PX / Math.max(1, Math.max(baseVp.width, baseVp.height));
        const maxScaleByArea = Math.sqrt(
          MAX_PIXELS / Math.max(1, baseVp.width * baseVp.height)
        );
        const safeScale = Math.min(scale, maxScaleBySide, maxScaleByArea);

        const hiVp = page.getViewport({ scale: safeScale });
        hiCanvas.width = Math.max(16, Math.round(hiVp.width));
        hiCanvas.height = Math.max(16, Math.round(hiVp.height));
        const hiCtx = hiCanvas.getContext('2d');
        if (!hiCtx) continue;

        await page.render({
          canvas: hiCanvas,
          canvasContext: hiCtx,
          viewport: hiVp,
        }).promise;

        for (let idx = 0; idx < regions.length; idx++) {
          const reg = regions[idx];
          const sx = Math.max(0, Math.floor(reg.x * hiCanvas.width));
          const sy = Math.max(0, Math.floor(reg.y * hiCanvas.height));
          const sw = Math.max(
            1,
            Math.min(hiCanvas.width - sx, Math.ceil(reg.width * hiCanvas.width))
          );
          const sh = Math.max(
            1,
            Math.min(hiCanvas.height - sy, Math.ceil(reg.height * hiCanvas.height))
          );

          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = sw;
          cropCanvas.height = sh;
          try {
            const cropCtx = cropCanvas.getContext('2d');
            if (!cropCtx) continue;

            cropCtx.drawImage(hiCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
            const bytes = await canvasToBytes(cropCanvas, outputFormat);
            const ext = outputFormat === 'jpeg' ? 'jpg' : 'png';
            const filename = `${baseStem}_p${pageNumber}_photo${idx + 1}.${ext}`;

            results.push({
              id: `${pageNumber}-${idx + 1}`,
              sourceName: sourceFilename,
              pageNumber,
              photoIndex: idx + 1,
              widthPx: sw,
              heightPx: sh,
              filename,
              format: outputFormat,
              bytes,
            });
          } finally {
            cropCanvas.width = 0;
            cropCanvas.height = 0;
          }
        }
      } finally {
        analysisCanvas.width = 0;
        analysisCanvas.height = 0;
        hiCanvas.width = 0;
        hiCanvas.height = 0;
        page.cleanup();
      }
    }
  } finally {
    await pdfDoc.destroy();
  }

  return results;
}
