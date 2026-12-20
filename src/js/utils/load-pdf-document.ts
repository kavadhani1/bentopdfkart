import { PDFDocument } from 'pdf-lib';
import { initializeQpdf } from './helpers.js';
import { trText } from '../i18n/i18n.js';

type LoadOptions = Parameters<typeof PDFDocument.load>[1];
type PDFDocumentInstance = Awaited<ReturnType<typeof PDFDocument.load>>;

// Serialize qpdf FS calls so concurrent loads (e.g. Compare PDFs) cannot overwrite temp files
let qpdfQueue: Promise<void> = Promise.resolve();
let qpdfOpCounter = 0;

function withQpdfLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = qpdfQueue.then(fn, fn);
  qpdfQueue = next.then(
    (): void => undefined,
    (): void => undefined
  );
  return next;
}

async function runQpdf(
  pdf: Uint8Array,
  args: string[]
): Promise<Uint8Array | null> {
  return withQpdfLock(async () => {
    try {
      const qpdf = await initializeQpdf();
      const id = ++qpdfOpCounter;
      const inPath = `/repair_${id}_in.pdf`;
      const outPath = `/repair_${id}_out.pdf`;

      qpdf.FS.writeFile(inPath, pdf);

      let exitCode: unknown = 0;
      try {
        exitCode = qpdf.callMain([inPath, ...args, outPath]);
      } catch (e) {
        console.warn('[loadPdfDocument] qpdf repair warning:', e);
        exitCode = 2;
      }

      let repaired: Uint8Array | null = null;
      if (exitCode === 0 || exitCode === 3 || exitCode === undefined) {
        try {
          const raw = qpdf.FS.readFile(outPath, { encoding: 'binary' });
          // Detach a standalone copy so Emscripten memory growth cannot mutate it
          repaired = raw ? Uint8Array.from(raw) : null;
        } catch (e) {
          console.warn('[loadPdfDocument] Failed to read repaired output:', e);
        }
      } else {
        console.warn(`[loadPdfDocument] qpdf failed with exit code ${String(exitCode)}`);
      }

      try {
        qpdf.FS.unlink(inPath);
      } catch {
        // Ignore cleanup failure
      }
      try {
        qpdf.FS.unlink(outPath);
      } catch {
        // Ignore cleanup failure
      }

      return repaired;
    } catch (e) {
      console.warn('[loadPdfDocument] qpdf not available for repair:', e);
      return null;
    }
  });
}

function repairPdfBytes(pdf: Uint8Array): Promise<Uint8Array | null> {
  return runQpdf(pdf, ['--decrypt']);
}

export async function removeUnreferencedObjects(
  pdf: Uint8Array | ArrayBuffer
): Promise<Uint8Array> {
  const cleaned = await runQpdf(
    pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf),
    []
  );
  if (!cleaned || cleaned.length === 0) {
    throw new Error(trText('Could not remove leftover data from the PDF.'));
  }
  return cleaned;
}

export async function loadPdfDocument(
  pdf: Uint8Array | ArrayBuffer,
  options?: LoadOptions
): Promise<PDFDocumentInstance> {
  const loadOpts = {
    ignoreEncryption: true,
    throwOnInvalidObject: false,
    ...options,
  };

  // Fast path: load clean, unencrypted PDFs directly without qpdf rewriting objects/streams
  try {
    return await PDFDocument.load(pdf, {
      ...loadOpts,
      ignoreEncryption: false,
      throwOnInvalidObject: true,
    });
  } catch {
    // Fall back to qpdf repair/decryption for encrypted or structurally damaged PDFs
  }

  const inputBytes = pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf);
  const repaired = await repairPdfBytes(inputBytes);

  if (repaired && repaired.length > 0) {
    try {
      return await PDFDocument.load(repaired, loadOpts);
    } catch (e) {
      console.warn(
        '[loadPdfDocument] Failed to load repaired PDF, falling back to original:',
        e
      );
    }
  }

  return PDFDocument.load(pdf, loadOpts);
}
