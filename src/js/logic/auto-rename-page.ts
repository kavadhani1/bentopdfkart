import '../utils/setup-pdf-worker.js';
import * as pdfjsLib from 'pdfjs-dist';
import JSZip from 'jszip';
import { createIcons, icons } from 'lucide';
import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { batchDecryptIfNeeded } from '../utils/password-prompt.js';
import {
  analyzePdfHeadingForRename,
  deduplicateFilenameStem,
  sanitizeFilenameStem,
  type AutoRenameAnalysis,
} from '../utils/auto-rename.js';


interface RenameRowState {
  file: File;
  bytes: Uint8Array;
  analysis: AutoRenameAnalysis;
  editedStem: string;
}

let rowsState: RenameRowState[] = [];

document.addEventListener('DOMContentLoaded', () => {
  const backBtn = document.getElementById('back-to-tools');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  const resultsSection = document.getElementById('results-section');
  const rowsContainer = document.getElementById('rename-rows');
  const addMoreBtn = document.getElementById('add-more-btn');
  const clearAllBtn = document.getElementById('clear-all-btn');
  const downloadZipBtn = document.getElementById('download-zip-btn');
  const metaFallbackCb = document.getElementById(
    'meta-fallback-cb'
  ) as HTMLInputElement | null;

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const renderRows = () => {
    if (!resultsSection || !rowsContainer) return;
    rowsContainer.textContent = '';

    if (rowsState.length === 0) {
      resultsSection.classList.add('hidden');
      return;
    }

    resultsSection.classList.remove('hidden');

    rowsState.forEach((entry, index) => {
      const card = document.createElement('div');
      card.className =
        'bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3';

      const header = document.createElement('div');
      header.className = 'flex items-center justify-between gap-2';

      const origMeta = document.createElement('div');
      origMeta.className = 'min-w-0';
      const origName = document.createElement('div');
      origName.className = 'text-xs text-gray-400 truncate';
      origName.textContent = `Original: ${entry.file.name} (${formatBytes(entry.file.size)})`;

      const statusNote = document.createElement('div');
      statusNote.className = 'text-[11px] text-gray-500 mt-0.5';
      statusNote.textContent = entry.analysis.fallbackUsed
        ? 'No large heading found — using document title or original filename fallback'
        : `Detected prominent header on page ${entry.analysis.pageScanned}`;

      origMeta.append(origName, statusNote);

      const headerBtns = document.createElement('div');
      headerBtns.className = 'flex items-center gap-2 flex-shrink-0';

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className =
        'bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors';
      dlBtn.textContent = 'Download PDF';
      dlBtn.addEventListener('click', () => {
        const cleanStem = sanitizeFilenameStem(
          entry.editedStem,
          entry.analysis.suggestedStem
        );
        downloadFile(
          new Blob([new Uint8Array(entry.bytes)], { type: 'application/pdf' }),
          `${cleanStem}.pdf`
        );
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'text-gray-400 hover:text-red-400 p-1.5';
      const trash = document.createElement('i');
      trash.setAttribute('data-lucide', 'trash-2');
      trash.className = 'w-4 h-4';
      removeBtn.setAttribute('aria-label', `Remove ${entry.file.name}`);
      removeBtn.appendChild(trash);
      removeBtn.addEventListener('click', () => {
        rowsState.splice(index, 1);
        renderRows();
      });

      headerBtns.append(dlBtn, removeBtn);
      header.append(origMeta, headerBtns);

      // Editable target filename row
      const inputWrap = document.createElement('div');
      inputWrap.className = 'flex items-center gap-2';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.value = entry.editedStem;
      nameInput.setAttribute('aria-label', `New filename for ${entry.file.name}`);
      nameInput.className =
        'flex-1 bg-gray-800 border border-gray-600 text-white rounded-lg px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none';
      nameInput.addEventListener('input', () => {
        entry.editedStem = nameInput.value;
      });

      const extBadge = document.createElement('span');
      extBadge.className =
        'text-xs font-mono text-gray-400 bg-gray-800 border border-gray-700 px-2.5 py-2 rounded-lg';
      extBadge.textContent = '.pdf';

      inputWrap.append(nameInput, extBadge);
      card.append(header, inputWrap);

      // Alternative candidates pills
      if (entry.analysis.candidates.length > 0) {
        const candRow = document.createElement('div');
        candRow.className = 'flex flex-wrap items-center gap-1.5';

        const candLabel = document.createElement('span');
        candLabel.className = 'text-[11px] text-gray-400 mr-1';
        candLabel.textContent = 'Detected headers:';
        candRow.appendChild(candLabel);

        for (const cand of entry.analysis.candidates) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className =
            'text-[11px] px-2 py-0.5 rounded bg-gray-800 hover:bg-indigo-600/30 text-gray-200 border border-gray-700 hover:border-indigo-500/50 transition-colors max-w-xs truncate';
          pill.textContent = `${cand.text} (${cand.fontSize}pt)`;
          pill.title = cand.text;
          pill.addEventListener('click', () => {
            const stem = sanitizeFilenameStem(cand.text, entry.analysis.suggestedStem);
            entry.editedStem = stem;
            nameInput.value = stem;
          });
          candRow.appendChild(pill);
        }
        card.appendChild(candRow);
      }

      rowsContainer.appendChild(card);
    });

    createIcons({ icons });
  };

  const processFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const pdfs = Array.from(fileList).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfs.length === 0) {
      showAlert('Invalid Files', 'Please select PDF files.');
      return;
    }

    try {
      const decrypted = await batchDecryptIfNeeded(pdfs);
      if (decrypted.length === 0) return;

      const usedNamesLower = new Set(
        rowsState.map(
          (r) =>
            `${sanitizeFilenameStem(r.editedStem, r.analysis.suggestedStem)}.pdf`.toLowerCase()
        )
      );
      const useMetadataTitleFallback = Boolean(metaFallbackCb?.checked ?? true);

      showLoader('Analyzing Page 1 headings...', 0);
      try {
        for (let i = 0; i < decrypted.length; i++) {
          const file = decrypted[i];
          showLoader(
            `Scanning "${file.name}" (${i + 1}/${decrypted.length})...`,
            Math.round(((i + 1) / decrypted.length) * 100)
          );
          const bytes = new Uint8Array(await file.arrayBuffer());
          const analysis = await analyzePdfHeadingForRename(
            bytes,
            file.name,
            usedNamesLower,
            { useMetadataTitleFallback }
          );
          const dedupedStem = analysis.suggestedFilename.replace(/\.pdf$/i, '');
          rowsState.push({
            file,
            bytes,
            analysis,
            editedStem: dedupedStem,
          });
        }
      } finally {
        hideLoader();
        renderRows();
      }
    } catch (err) {
      hideLoader();
      showAlert(
        'Analysis Error',
        err instanceof Error ? err.message : 'Failed to inspect PDF headings.'
      );
    }
  };

  downloadZipBtn?.addEventListener('click', async () => {
    if (rowsState.length === 0) return;
    showLoader('Packaging renamed PDFs into ZIP...');
    try {
      const zip = new JSZip();
      const usedLower = new Set<string>();
      for (const entry of rowsState) {
        const stem = sanitizeFilenameStem(
          entry.editedStem,
          entry.analysis.suggestedStem
        );
        const filename = deduplicateFilenameStem(stem, usedLower);
        zip.file(filename, entry.bytes);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      hideLoader();
      downloadFile(blob, 'auto-renamed-pdfs.zip');
    } catch (err) {
      hideLoader();
      showAlert(
        'ZIP Error',
        err instanceof Error ? err.message : 'Failed to create ZIP archive.'
      );
    }
  });

  addMoreBtn?.addEventListener('click', () => fileInput?.click());
  clearAllBtn?.addEventListener('click', () => {
    rowsState = [];
    if (fileInput) fileInput.value = '';
    renderRows();
  });

  if (fileInput && dropZone) {
    fileInput.addEventListener('change', (e) => {
      processFiles((e.target as HTMLInputElement).files);
    });
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-700');
    });
    dropZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
      if (e.dataTransfer?.files) {
        processFiles(e.dataTransfer.files);
      }
    });
    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }
});
