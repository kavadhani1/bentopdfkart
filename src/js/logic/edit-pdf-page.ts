// Logic for PDF Editor Page
import { createIcons, icons } from 'lucide';
import { showAlert, showLoader, hideLoader } from '../ui.js';
import { formatBytes, downloadFile } from '../utils/helpers.js';
import { makeUniqueFileKey } from '../utils/deduplicate-filename.js';
import { batchDecryptIfNeeded } from '../utils/password-prompt.js';
import { getEditorDisabledCategories } from '../utils/disabled-tools.js';
import { editorFontFallback } from '../config/editor-fonts.js';
import { viewerTheme } from '../config/viewer-theme.js';
import { needsFontEmbedding } from '../utils/freetext-script.js';
import { trText } from '../i18n/i18n.js';
import {
  saveAutosave,
  loadAutosave,
  clearAutosave,
  formatRelativeTime,
  computeBufferSha256,
  isValidPdfBuffer,
} from '../utils/autosave-idb.js';

const embedPdfWasmUrl = new URL(
  'bentopdf-pdfium/editcore.wasm',
  import.meta.url
).href;

import type { EmbedPdfContainer } from 'bentopdf-viewer';
import type {
  ActiveDocumentSource,
  AnnotationPluginLite,
  AppliedRedactionTracker,
  DocManagerPlugin,
  FreeTextSystemFontAnnotation,
  RedactionPluginLite,
  ViewerCommandsPlugin,
} from '@/types';

const FREETEXT_SUBTYPE = 3;

export function trackAppliedRedactions(
  redaction: RedactionPluginLite
): AppliedRedactionTracker {
  const pendingByDoc = new Map<string, Map<string, string | undefined>>();
  const appliedByDoc = new Map<string, Map<string, string | undefined>>();
  const lastLeftPendingByDoc = new Map<string, string[]>();
  const getAppliedRedactions = (documentId: string) => {
    let applied = appliedByDoc.get(documentId);
    if (!applied) {
      applied = new Map();
      appliedByDoc.set(documentId, applied);
    }
    return applied;
  };

  redaction.onPendingChange(({ documentId, pending }) => {
    const previous = pendingByDoc.get(documentId) ?? new Map();
    const next = new Map<string, string | undefined>();
    for (const items of Object.values(pending)) {
      for (const item of items) {
        next.set(item.id, item.text ?? previous.get(item.id));
      }
    }
    const applied = getAppliedRedactions(documentId);
    const leftPending: string[] = [];
    for (const [id, text] of previous) {
      if (!next.has(id)) {
        applied.set(id, text);
        leftPending.push(id);
      }
    }
    for (const id of next.keys()) applied.delete(id);
    pendingByDoc.set(documentId, next);
    lastLeftPendingByDoc.set(documentId, leftPending);
  });

  redaction.onRedactionEvent((event) => {
    const applied = appliedByDoc.get(event.documentId);
    if (event.type === 'remove' && event.id) {
      applied?.delete(event.id);
    } else if (event.type === 'clear') {
      for (const id of lastLeftPendingByDoc.get(event.documentId) ?? []) {
        applied?.delete(id);
      }
    }
  });

  return {
    appliedTexts: (documentId) => [
      ...(appliedByDoc.get(documentId)?.values() ?? []),
    ],
    forget: (documentId) => {
      pendingByDoc.delete(documentId);
      appliedByDoc.delete(documentId);
      lastLeftPendingByDoc.delete(documentId);
    },
  };
}

export function redactionScrubTerms(
  texts: Iterable<string | undefined>
): string[] {
  const terms = new Map<string, string>();
  for (const text of texts) {
    for (const line of text?.split(/[\r\n]+/) ?? []) {
      const term = line.trim();
      const key = term.toLowerCase();
      if (term && !terms.has(key)) terms.set(key, term);
    }
  }
  return [...terms.values()].sort((a, b) => b.length - a.length);
}

export async function scrubRedactedText(
  bytes: Uint8Array,
  terms: string[]
): Promise<Uint8Array> {
  const { redactDocumentData } =
    await import('../utils/redact-document-data.js');
  return redactDocumentData(bytes, terms);
}

function confirmChoice(
  title: string,
  message: string,
  confirmLabel: string
): Promise<boolean> {
  return new Promise((resolve) => {
    const previousActive = document.activeElement as HTMLElement | null;
    const overlay = document.createElement('div');
    overlay.className =
      'fixed inset-0 bg-gray-900 bg-opacity-90 flex items-center justify-center z-50';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'edit-pdf-confirm-title');

    const panel = document.createElement('div');
    panel.className =
      'bg-gray-800 rounded-lg shadow-xl p-6 max-w-sm w-full border border-gray-700';

    const heading = document.createElement('h3');
    heading.id = 'edit-pdf-confirm-title';
    heading.className = 'text-xl font-bold text-white mb-2';
    heading.textContent = title;

    const body = document.createElement('p');
    body.className = 'text-gray-300 mb-6';
    body.textContent = message;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className =
      'flex-1 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg transition-colors duration-200';
    cancelBtn.textContent = 'Cancel';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className =
      'flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors duration-200';
    confirmBtn.textContent = confirmLabel;

    const actions = document.createElement('div');
    actions.className = 'flex gap-3';
    actions.append(cancelBtn, confirmBtn);
    panel.append(heading, body, actions);
    overlay.append(panel);

    const close = (result: boolean) => {
      overlay.remove();
      document.removeEventListener('keydown', onKeydown);
      previousActive?.focus();
      resolve(result);
    };
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };

    cancelBtn.addEventListener('click', () => close(false));
    confirmBtn.addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKeydown);
    document.body.append(overlay);
    cancelBtn.focus();
  });
}

const EDIT_PDF_AUTOSAVE_KEY = 'edit-pdf';

interface AutosavedDocEntry {
  fileName: string;
  buffer: ArrayBuffer;
  sha256: string;
  isActive: boolean;
}

function collectAllFreeTexts(
  annotationPlugin: AnnotationPluginLite | null
): FreeTextSystemFontAnnotation[] {
  if (!annotationPlugin) return [];
  try {
    const state = annotationPlugin.getState();
    const out: FreeTextSystemFontAnnotation[] = [];
    for (const tracked of Object.values(state.byUid)) {
      const obj = tracked.object;
      if (obj.type !== FREETEXT_SUBTYPE) continue;
      if (obj.intent === 'FreeTextCallout') continue;
      if (!obj.id || obj.pageIndex == null || !obj.rect) continue;
      out.push({
        id: obj.id,
        pageIndex: obj.pageIndex,
        contents: obj.contents ?? '',
        fontSize: obj.fontSize ?? 12,
        fontColor: obj.fontColor ?? '#000000',
        textAlign: obj.textAlign ?? 0,
        verticalAlign: obj.verticalAlign ?? 0,
        opacity: obj.opacity ?? 1,
        backgroundColor: obj.color ?? obj.backgroundColor,
        rect: obj.rect,
        fontPostScriptName: obj.fontPostScriptName ?? '',
        rotation: obj.rotation ?? 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

interface EditPdfAutosavePayload {
  documents?: AutosavedDocEntry[];
  // Legacy single-doc fields kept optional for backward compatibility
  fileName?: string;
  buffer?: ArrayBuffer;
}

interface DocMeta {
  fileName: string;
  isEncryptedOrigin: boolean;
}

interface ExportPluginCapability {
  saveAsCopy: () => { toPromise: () => Promise<ArrayBuffer> };
  forDocument?: (id: string) => {
    saveAsCopy: () => { toPromise: () => Promise<ArrayBuffer> };
  };
}

let viewerInstance: EmbedPdfContainer | null = null;
let docManagerPlugin: DocManagerPlugin | null = null;
let activeRedactionTracker: AppliedRedactionTracker | null = null;
let isViewerInitialized = false;
let currentFileName = 'document.pdf';
let autosaveIntervalId: number | null = null;
let autosaveTimeoutId: number | null = null;
let isAutosaving = false;
let sessionEpoch = 0;
let nextFileSeq = 0;
let activeRegistry: Awaited<EmbedPdfContainer['registry']> | null = null;

const fileEntryMap = new Map<string, HTMLElement>();
const docMetaMap = new Map<string, DocMeta>();
const pendingMetaByKey = new Map<string, DocMeta>();
const cancelledPendingKeys = new Set<string>();

function updateAutosaveStatus(text: string): void {
  const statusEl = document.getElementById('autosave-status');
  if (statusEl) statusEl.textContent = text;
}

async function persistEditorAutosave(): Promise<void> {
  if (!isViewerInitialized || !activeRegistry || isAutosaving) return;
  const epoch = sessionEpoch;
  isAutosaving = true;

  try {
    const exportPlugin = activeRegistry
      .getPlugin('export')
      .provides() as unknown as ExportPluginCapability;

    const activeId = docManagerPlugin?.getActiveDocumentId?.() ?? null;
    const orderedIds = docManagerPlugin?.getDocumentOrder?.() ?? [];
    const targetIds =
      orderedIds.length > 0 ? orderedIds : activeId ? [activeId] : [];

    if (targetIds.length === 0) return;

    const docsToSave: AutosavedDocEntry[] = [];
    let skippedEncryptedCount = 0;

    for (const docId of targetIds) {
      if (epoch !== sessionEpoch || !isViewerInitialized) return;
      const meta = docMetaMap.get(docId);
      if (meta?.isEncryptedOrigin) {
        skippedEncryptedCount++;
        continue;
      }

      const scope = exportPlugin.forDocument
        ? exportPlugin.forDocument(docId)
        : exportPlugin;
      const rawBuffer = await scope.saveAsCopy().toPromise();
      if (epoch !== sessionEpoch || !isViewerInitialized) return;

      // Clone and validate PDF header/EOF before overwriting IndexedDB
      const buffer = rawBuffer.slice(0);
      if (!isValidPdfBuffer(buffer)) {
        console.warn(
          `Edit-PDF autosave skipped invalid PDF buffer for ${meta?.fileName || docId}`
        );
        continue;
      }

      const sha256 = await computeBufferSha256(buffer);
      if (epoch !== sessionEpoch || !isViewerInitialized) return;

      docsToSave.push({
        fileName: meta?.fileName || currentFileName,
        buffer,
        sha256,
        isActive: docId === activeId,
      });
    }

    if (docsToSave.length === 0) {
      if (skippedEncryptedCount > 0) {
        updateAutosaveStatus('Autosave off (encrypted PDF)');
      }
      return;
    }

    const ok = await saveAutosave<EditPdfAutosavePayload>(
      EDIT_PDF_AUTOSAVE_KEY,
      { documents: docsToSave }
    );
    if (epoch !== sessionEpoch || !isViewerInitialized) return;

    if (ok) {
      const now = new Date();
      updateAutosaveStatus(
        `Autosaved ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      );
    }
  } catch (err) {
    console.warn('Edit-PDF autosave skipped:', err);
  } finally {
    isAutosaving = false;
  }
}

function stopEditorAutosave(): void {
  if (autosaveTimeoutId !== null) {
    window.clearTimeout(autosaveTimeoutId);
    autosaveTimeoutId = null;
  }
  if (autosaveIntervalId !== null) {
    window.clearInterval(autosaveIntervalId);
    autosaveIntervalId = null;
  }
  updateAutosaveStatus('');
}

function resetViewer() {
  sessionEpoch++;
  stopEditorAutosave();
  void clearAutosave(EDIT_PDF_AUTOSAVE_KEY);
  const pdfWrapper = document.getElementById('embed-pdf-wrapper');
  const pdfContainer = document.getElementById('embed-pdf-container');
  const downloadBtn = document.getElementById('download-edited-pdf');
  const fileDisplayArea = document.getElementById('file-display-area');
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (pdfContainer) pdfContainer.textContent = '';
  if (pdfWrapper) pdfWrapper.classList.add('hidden');
  if (downloadBtn) downloadBtn.classList.add('hidden');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';
  if (fileInput) fileInput.value = '';
  viewerInstance = null;
  docManagerPlugin = null;
  activeRedactionTracker = null;
  activeRegistry = null;
  isViewerInitialized = false;
  fileEntryMap.clear();
  docMetaMap.clear();
  pendingMetaByKey.clear();
  cancelledPendingKeys.clear();
}

function removeFileEntry(documentId: string) {
  const entry = fileEntryMap.get(documentId);
  if (entry) {
    entry.remove();
    fileEntryMap.delete(documentId);
  }
  docMetaMap.delete(documentId);
  if (fileEntryMap.size === 0 && pendingMetaByKey.size === 0) {
    resetViewer();
  } else if (isViewerInitialized) {
    void persistEditorAutosave();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePage);
} else {
  initializePage();
}

function initializePage() {
  createIcons({ icons });

  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');

  if (fileInput) {
    fileInput.addEventListener('change', handleFileUpload);
  }

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('border-indigo-500');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('border-indigo-500');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-indigo-500');
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        handleFiles(files);
      }
    });

    fileInput?.addEventListener('click', () => {
      if (fileInput) fileInput.value = '';
    });
  }

  document.getElementById('back-to-tools')?.addEventListener('click', () => {
    window.location.href = import.meta.env.BASE_URL;
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && isViewerInitialized) {
      void persistEditorAutosave();
    }
  });

  void initEditorAutosaveRestore();
}

async function initEditorAutosaveRestore() {
  const saved = await loadAutosave<EditPdfAutosavePayload>(
    EDIT_PDF_AUTOSAVE_KEY
  );
  const banner = document.getElementById('restore-session-banner');
  const infoEl = document.getElementById('restore-session-info');
  const restoreBtn = document.getElementById('restore-session-btn');
  const discardBtn = document.getElementById('discard-session-btn');
  if (!saved || !saved.payload || !banner) return;

  const rawDocs: AutosavedDocEntry[] = Array.isArray(saved.payload.documents)
    ? saved.payload.documents
    : saved.payload.buffer
      ? [
          {
            fileName: saved.payload.fileName || 'document.pdf',
            buffer: saved.payload.buffer,
            sha256: '',
            isActive: true,
          },
        ]
      : [];

  if (rawDocs.length === 0) return;

  const totalBytes = rawDocs.reduce(
    (sum, d) => sum + (d.buffer?.byteLength || 0),
    0
  );
  const label =
    rawDocs.length === 1
      ? rawDocs[0].fileName
      : `${rawDocs[0].fileName} (+${rawDocs.length - 1} more)`;
  if (infoEl) {
    infoEl.textContent = `${label} · ${formatBytes(totalBytes)} · ${formatRelativeTime(saved.updatedAt)}`;
  }
  banner.classList.remove('hidden');

  discardBtn?.addEventListener('click', async () => {
    await clearAutosave(EDIT_PDF_AUTOSAVE_KEY);
    banner.classList.add('hidden');
  });

  restoreBtn?.addEventListener('click', async () => {
    banner.classList.add('hidden');
    const restoredFiles: File[] = [];
    for (const doc of rawDocs) {
      if (!isValidPdfBuffer(doc.buffer)) {
        await clearAutosave(EDIT_PDF_AUTOSAVE_KEY);
        showAlert(
          'Restore Aborted',
          `Saved data for "${doc.fileName}" failed PDF structure verification and was cleared to prevent corruption.`
        );
        return;
      }
      if (doc.sha256) {
        const actualHash = await computeBufferSha256(doc.buffer);
        if (actualHash && actualHash !== doc.sha256) {
          await clearAutosave(EDIT_PDF_AUTOSAVE_KEY);
          showAlert(
            'Integrity Check Failed',
            `Saved autosave for "${doc.fileName}" failed SHA-256 verification (possible storage corruption) and was discarded.`
          );
          return;
        }
      }
      restoredFiles.push(
        new File([doc.buffer], doc.fileName || 'document.pdf', {
          type: 'application/pdf',
        })
      );
    }

    // Reorder so the previously active document opens first & active
    const activeIdx = rawDocs.findIndex((d) => d.isActive);
    if (activeIdx > 0) {
      const [activeFile] = restoredFiles.splice(activeIdx, 1);
      restoredFiles.unshift(activeFile);
    }

    await handleFiles(restoredFiles);
  });
}

async function handleFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    await handleFiles(input.files);
  }
}

async function handleFiles(files: FileList | File[]) {
  const originalFiles = Array.from(files).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
  );
  if (originalFiles.length === 0) {
    showAlert('Invalid File', 'Please upload a valid PDF file.');
    return;
  }

  showLoader('Loading PDF Editor...');

  try {
    const pdfWrapper = document.getElementById('embed-pdf-wrapper');
    const pdfContainer = document.getElementById('embed-pdf-container');
    const fileDisplayArea = document.getElementById('file-display-area');

    if (!pdfWrapper || !pdfContainer || !fileDisplayArea) return;

    hideLoader();
    const decryptedFiles = await batchDecryptIfNeeded(originalFiles);
    showLoader('Loading PDF Editor...');

    if (decryptedFiles.length === 0) {
      hideLoader();
      return;
    }

    // Track which files came from password decryption so we don't persist plaintext copies
    const originalFileSet = new Set<File>(originalFiles);
    const fileEntries = decryptedFiles.map((file) => ({
      file,
      uniqueKey: makeUniqueFileKey(++nextFileSeq, file.name),
      isEncryptedOrigin: !originalFileSet.has(file),
    }));

    if (!isViewerInitialized) {
      sessionEpoch++;
      const firstEntry = fileEntries[0];
      currentFileName = firstEntry.file.name;
      const firstBuffer = await firstEntry.file.arrayBuffer();

      pdfContainer.textContent = '';
      pdfWrapper.classList.remove('hidden');

      const { default: EmbedPDF } = await import('bentopdf-viewer');
      viewerInstance = EmbedPDF.init({
        disabledCategories: getEditorDisabledCategories(),
        type: 'container',
        target: pdfContainer,
        worker: true,
        wasmUrl: embedPdfWasmUrl,
        fontFallback: editorFontFallback,
        theme: viewerTheme,
        export: {
          defaultFileName: firstEntry.file.name,
        },
        documentManager: {
          maxDocuments: 10,
        },
        tabBar: 'always',
      });

      const registry = await viewerInstance.registry;
      activeRegistry = registry;
      docManagerPlugin = registry
        .getPlugin('document-manager')
        .provides() as unknown as DocManagerPlugin;
      const activeDocuments =
        docManagerPlugin as unknown as ActiveDocumentSource;

      let redactionPlugin: RedactionPluginLite | null = null;
      try {
        const candidate = registry
          .getPlugin('redaction')
          ?.provides() as unknown as Partial<RedactionPluginLite> | undefined;
        if (
          candidate &&
          typeof candidate.getState === 'function' &&
          typeof candidate.commitAllPending === 'function' &&
          typeof candidate.onPendingChange === 'function' &&
          typeof candidate.onRedactionEvent === 'function'
        ) {
          redactionPlugin = candidate as RedactionPluginLite;
        }
      } catch {
        redactionPlugin = null;
      }
      const redactionTracker = redactionPlugin
        ? trackAppliedRedactions(redactionPlugin)
        : null;
      activeRedactionTracker = redactionTracker;

      docManagerPlugin.onDocumentClosed((data) => {
        const docId = typeof data === 'string' ? data : data?.id || '';
        if (docId) {
          activeRedactionTracker?.forget(docId);
          removeFileEntry(docId);
        }
      });

      docManagerPlugin.onActiveDocumentChanged?.((data) => {
        const activeId = data?.currentDocumentId;
        if (activeId) {
          const meta = docMetaMap.get(activeId);
          if (meta) currentFileName = meta.fileName;
        }
      });

      docManagerPlugin.onDocumentOpened(
        (data: { id?: string; name?: string }) => {
          const docId = data?.id;
          const docKey = data?.name;
          if (!docId || !docKey) return;

          if (cancelledPendingKeys.delete(docKey)) {
            pendingMetaByKey.delete(docKey);
            docManagerPlugin?.closeDocument(docId);
            return;
          }

          const meta = pendingMetaByKey.get(docKey);
          pendingMetaByKey.delete(docKey);
          if (meta) {
            docMetaMap.set(docId, meta);
            if (docManagerPlugin?.getActiveDocumentId?.() === docId) {
              currentFileName = meta.fileName;
            }
          }

          const pendingEntry = fileDisplayArea.querySelector(
            `[data-pending-name="${CSS.escape(docKey)}"]`
          ) as HTMLElement | null;
          if (pendingEntry) {
            pendingEntry.removeAttribute('data-pending-name');
            fileEntryMap.set(docId, pendingEntry);
            const removeBtn = pendingEntry.querySelector(
              '[data-remove-btn]'
            ) as HTMLElement | null;
            if (removeBtn) {
              removeBtn.onclick = () => {
                docManagerPlugin?.closeDocument(docId);
              };
            }
          }
        }
      );

      addFileEntries(fileDisplayArea, fileEntries);

      pendingMetaByKey.set(firstEntry.uniqueKey, {
        fileName: firstEntry.file.name,
        isEncryptedOrigin: firstEntry.isEncryptedOrigin,
      });
      docManagerPlugin.openDocumentBuffer({
        buffer: firstBuffer,
        name: firstEntry.uniqueKey,
        autoActivate: true,
      });

      for (let i = 1; i < fileEntries.length; i++) {
        const entry = fileEntries[i];
        const buffer = await entry.file.arrayBuffer();
        pendingMetaByKey.set(entry.uniqueKey, {
          fileName: entry.file.name,
          isEncryptedOrigin: entry.isEncryptedOrigin,
        });
        docManagerPlugin.openDocumentBuffer({
          buffer,
          name: entry.uniqueKey,
          autoActivate: false,
        });
      }

      isViewerInitialized = true;

      const banner = document.getElementById('restore-session-banner');
      if (banner) banner.classList.add('hidden');

      stopEditorAutosave();
      // Give EmbedPDF a moment to finish opening buffers, then autosave and start 15s interval
      autosaveTimeoutId = window.setTimeout(() => {
        autosaveTimeoutId = null;
        void persistEditorAutosave();
      }, 1000);
      autosaveIntervalId = window.setInterval(() => {
        void persistEditorAutosave();
      }, 15000);

      let downloadBtn = document.getElementById('download-edited-pdf');
      if (!downloadBtn) {
        downloadBtn = document.createElement('button');
        downloadBtn.id = 'download-edited-pdf';
        downloadBtn.className = 'btn-gradient w-full mt-6';
        downloadBtn.textContent = 'Download Edited PDF';
        pdfWrapper.appendChild(downloadBtn);
      }
      downloadBtn.classList.remove('hidden');

      const downloadEditedPdf = async () => {
        const exportEpoch = sessionEpoch;
        try {
          const activeId =
            activeDocuments.getActiveDocumentId?.() ?? null;
          const pendingCount = redactionPlugin?.getState().pendingCount ?? 0;
          if (redactionPlugin && pendingCount > 0) {
            const marks =
              pendingCount === 1
                ? "1 redaction mark that hasn't"
                : `${pendingCount} redaction marks that haven't`;
            const shouldApply = await confirmChoice(
              'Apply redactions?',
              `This document has ${marks} been applied. Until a mark is applied, the content under it is still in the file. Apply all marks and download?`,
              'Apply and download'
            );
            if (!shouldApply || exportEpoch !== sessionEpoch) return;
            try {
              await redactionPlugin.commitAllPending().toPromise();
            } catch (err) {
              console.error('Applying redactions failed:', err);
            }
            if (exportEpoch !== sessionEpoch) return;
            if (redactionPlugin.getState().pendingCount > 0) {
              showAlert(
                'Redaction Failed',
                'Some redaction marks could not be applied, so the file was not downloaded. Apply or remove them in the editor and try again.'
              );
              return;
            }
          }

          const exportPlugin = registry
            .getPlugin('export')
            .provides() as unknown as ExportPluginCapability;
          const scope =
            activeId && exportPlugin.forDocument
              ? exportPlugin.forDocument(activeId)
              : exportPlugin;
          const arrayBuffer = await scope.saveAsCopy().toPromise();
          if (exportEpoch !== sessionEpoch) return;
          if (!isValidPdfBuffer(arrayBuffer)) {
            throw new Error('Exported PDF buffer failed integrity check');
          }
          let outBytes: Uint8Array = new Uint8Array(arrayBuffer);

          let annotationPlugin: AnnotationPluginLite | null = null;
          try {
            annotationPlugin = registry
              .getPlugin('annotation')
              .provides() as unknown as AnnotationPluginLite;
          } catch {
            annotationPlugin = null;
          }
          const allFreeTexts = collectAllFreeTexts(annotationPlugin);
          let pending = allFreeTexts;
          if (pending.length > 0) {
            try {
              const { flattenFreeTextToPageText } =
                await import('../utils/freetext-flatten.js');
              if (exportEpoch !== sessionEpoch) return;
              const res = await flattenFreeTextToPageText(outBytes, pending);
              if (exportEpoch !== sessionEpoch) return;
              if (res.flattened > 0) {
                outBytes = res.bytes;
                pending = [];
              }
            } catch (err) {
              console.error('Flatten pass failed:', err);
            }
          }
          const customFontAnnots = pending.filter(
            (a) =>
              a.fontPostScriptName.trim() !== '' ||
              needsFontEmbedding(a.contents)
          );
          if (customFontAnnots.length > 0) {
            try {
              const { embedFreeTextSystemFonts } =
                await import('../utils/freetext-font-embed.js');
              if (exportEpoch !== sessionEpoch) return;
              outBytes = await embedFreeTextSystemFonts(
                outBytes,
                customFontAnnots
              );
              if (exportEpoch !== sessionEpoch) return;
            } catch (err) {
              console.error('Font embed pass failed:', err);
            }
          }

          const appliedTexts =
            activeId && redactionTracker
              ? redactionTracker.appliedTexts(activeId)
              : [];
          if (appliedTexts.length > 0) {
            const { PDFDocument } = await import('pdf-lib');
            const exported = await PDFDocument.load(outBytes, {
              ignoreEncryption: true,
              updateMetadata: false,
            });
            if (exportEpoch !== sessionEpoch) return;
            if (exported.isEncrypted) {
              const shouldDownload = await confirmChoice(
                trText('Encrypted file'),
                trText(
                  "Your redactions are applied to the pages, but this file is encrypted, so BentoPDF can't also remove copies of the redacted text from its properties, bookmarks, and attachments. For a full cleanup, redact an unencrypted copy and add a password afterwards with Protect PDF. Download anyway?"
                ),
                trText('Download anyway')
              );
              if (!shouldDownload || exportEpoch !== sessionEpoch) return;
            } else {
              showLoader('Removing redacted text from document data...');
              try {
                outBytes = await scrubRedactedText(
                  outBytes,
                  redactionScrubTerms(appliedTexts)
                );
                if (exportEpoch !== sessionEpoch) return;
              } catch (err) {
                console.error('Redaction cleanup failed:', err);
                showAlert(
                  'Error',
                  'Could not remove the redacted text from the document data, so the file was not downloaded.'
                );
                return;
              } finally {
                hideLoader();
              }
            }
          }

          const exportName =
            (activeId ? docMetaMap.get(activeId)?.fileName : null) ||
            currentFileName;
          const blob = new Blob([new Uint8Array(outBytes)], {
            type: 'application/pdf',
          });
          downloadFile(blob, exportName);
        } catch (err) {
          console.error('Error downloading PDF:', err);
          showAlert('Error', 'Failed to download the edited PDF.');
        }
      };
      downloadBtn.onclick = downloadEditedPdf;

      const commands = registry.getPlugin('commands')?.provides() as unknown as
        | ViewerCommandsPlugin
        | undefined;
      commands?.unregisterCommand('document:export');
      commands?.registerCommand({
        id: 'document:export',
        labelKey: 'document.export',
        icon: 'download',
        categories: ['document', 'document-export'],
        action: () => void downloadEditedPdf(),
      });

      const backBtn = document.getElementById('back-to-tools');
      if (backBtn) {
        const newBackBtn = backBtn.cloneNode(true);
        backBtn.parentNode?.replaceChild(newBackBtn, backBtn);

        newBackBtn.addEventListener('click', () => {
          window.location.href = import.meta.env.BASE_URL;
        });
      }
    } else {
      addFileEntries(fileDisplayArea, fileEntries);

      for (const entry of fileEntries) {
        const buffer = await entry.file.arrayBuffer();
        pendingMetaByKey.set(entry.uniqueKey, {
          fileName: entry.file.name,
          isEncryptedOrigin: entry.isEncryptedOrigin,
        });
        docManagerPlugin.openDocumentBuffer({
          buffer,
          name: entry.uniqueKey,
          autoActivate: true,
        });
      }
      if (autosaveTimeoutId !== null) {
        window.clearTimeout(autosaveTimeoutId);
      }
      autosaveTimeoutId = window.setTimeout(() => {
        autosaveTimeoutId = null;
        void persistEditorAutosave();
      }, 1000);
    }
  } catch (error) {
    console.error('Error loading PDF Editor:', error);
    showAlert('Error', 'Failed to load the PDF Editor.');
  } finally {
    hideLoader();
  }
}

function addFileEntries(
  fileDisplayArea: HTMLElement,
  entries: Array<{ file: File; uniqueKey: string; isEncryptedOrigin: boolean }>
) {
  for (const entry of entries) {
    const { file, uniqueKey } = entry;
    const fileDiv = document.createElement('div');
    fileDiv.className =
      'flex items-center justify-between bg-gray-700 p-3 rounded-lg';
    fileDiv.setAttribute('data-pending-name', uniqueKey);

    const infoContainer = document.createElement('div');
    infoContainer.className = 'flex flex-col flex-1 min-w-0';

    const nameSpan = document.createElement('div');
    nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
    nameSpan.textContent = file.name;

    const metaSpan = document.createElement('div');
    metaSpan.className = 'text-xs text-gray-400';
    metaSpan.textContent = formatBytes(file.size);

    infoContainer.append(nameSpan, metaSpan);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
    removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
    removeBtn.setAttribute('data-remove-btn', 'true');
    removeBtn.onclick = () => {
      cancelledPendingKeys.add(uniqueKey);
      pendingMetaByKey.delete(uniqueKey);
      fileDiv.remove();
      if (fileDisplayArea.children.length === 0 && fileEntryMap.size === 0) {
        resetViewer();
      }
    };

    fileDiv.append(infoContainer, removeBtn);
    fileDisplayArea.appendChild(fileDiv);
  }

  createIcons({ icons });
}
