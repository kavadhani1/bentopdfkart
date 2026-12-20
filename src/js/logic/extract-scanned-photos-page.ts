import '../utils/setup-pdf-worker.js';
import * as pdfjsLib from 'pdfjs-dist';
import JSZip from 'jszip';
import { createIcons, icons } from 'lucide';
import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import {
  extractCroppedScannedPhotos,
  type CroppedPhotoOutput,
} from '../utils/extract-scanned-photos.js';


let currentFile: File | null = null;
let currentBytes: Uint8Array | null = null;
let currentPageCount = 0;
let croppedPhotos: CroppedPhotoOutput[] = [];
let activeObjectUrls: string[] = [];

function revokeActiveUrls(): void {
  for (const url of activeObjectUrls) {
    URL.revokeObjectURL(url);
  }
  activeObjectUrls = [];
}

document.addEventListener('DOMContentLoaded', () => {
  const backBtn = document.getElementById('back-to-tools');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  const fileDisplayArea = document.getElementById('file-display-area');
  const toolOptions = document.getElementById('tool-options');
  const processBtn = document.getElementById('process-btn') as HTMLButtonElement | null;
  const photosSection = document.getElementById('photos-section');
  const photosGrid = document.getElementById('photos-grid');
  const photosHeading = document.getElementById('photos-heading');
  const downloadAllBtn = document.getElementById('download-all-btn');
  const sensitivityInput = document.getElementById(
    'sensitivity-range'
  ) as HTMLInputElement | null;
  const sensitivityValue = document.getElementById('sensitivity-value');
  const minAreaInput = document.getElementById(
    'min-area-range'
  ) as HTMLInputElement | null;
  const minAreaValue = document.getElementById('min-area-value');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  window.addEventListener('beforeunload', revokeActiveUrls);

  sensitivityInput?.addEventListener('input', () => {
    if (sensitivityValue) sensitivityValue.textContent = sensitivityInput.value;
  });

  minAreaInput?.addEventListener('input', () => {
    if (minAreaValue) minAreaValue.textContent = `${minAreaInput.value}%`;
  });

  const resetAll = () => {
    revokeActiveUrls();
    currentFile = null;
    currentBytes = null;
    currentPageCount = 0;
    croppedPhotos = [];
    if (fileDisplayArea) fileDisplayArea.textContent = '';
    if (toolOptions) toolOptions.classList.add('hidden');
    if (photosSection) photosSection.classList.add('hidden');
    if (photosGrid) photosGrid.textContent = '';
    if (fileInput) fileInput.value = '';
  };

  const renderFileCard = () => {
    if (!fileDisplayArea || !toolOptions) return;
    fileDisplayArea.textContent = '';
    if (!currentFile) {
      toolOptions.classList.add('hidden');
      return;
    }

    const row = document.createElement('div');
    row.className =
      'flex items-center justify-between bg-gray-700 p-3 rounded-lg text-sm';

    const info = document.createElement('div');
    info.className = 'flex flex-col overflow-hidden';
    const nameEl = document.createElement('div');
    nameEl.className = 'truncate font-medium text-gray-200 text-sm mb-0.5';
    nameEl.textContent = currentFile.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'text-xs text-gray-400';
    metaEl.textContent = `${formatBytes(currentFile.size)} • ${currentPageCount} page${currentPageCount === 1 ? '' : 's'}`;
    info.append(nameEl, metaEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', `Remove ${currentFile.name}`);
    removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'trash-2');
    icon.className = 'w-4 h-4';
    removeBtn.appendChild(icon);
    removeBtn.addEventListener('click', resetAll);

    row.append(info, removeBtn);
    fileDisplayArea.appendChild(row);
    createIcons({ icons });
    toolOptions.classList.remove('hidden');
  };

  const renderPhotosGrid = () => {
    revokeActiveUrls();
    if (!photosSection || !photosGrid) return;
    photosGrid.textContent = '';

    if (croppedPhotos.length === 0) {
      photosSection.classList.add('hidden');
      return;
    }

    if (photosHeading) {
      photosHeading.textContent = `Detected Scanned Photos (${croppedPhotos.length})`;
    }

    croppedPhotos.forEach((photo, idx) => {
      const mime = photo.format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const blob = new Blob([new Uint8Array(photo.bytes)], { type: mime });
      const url = URL.createObjectURL(blob);
      activeObjectUrls.push(url);

      const card = document.createElement('div');
      card.className =
        'bg-gray-900 border border-gray-700 rounded-xl overflow-hidden flex flex-col';

      const imgWrap = document.createElement('div');
      imgWrap.className = 'bg-black/30 p-2 flex items-center justify-center h-40';
      const imgEl = document.createElement('img');
      imgEl.src = url;
      imgEl.alt = photo.filename;
      imgEl.className = 'max-h-full max-w-full object-contain rounded';
      imgWrap.appendChild(imgEl);

      const footer = document.createElement('div');
      footer.className =
        'p-2.5 border-t border-gray-700 flex items-center justify-between gap-2';

      const metaWrap = document.createElement('div');
      metaWrap.className = 'min-w-0';
      const titleEl = document.createElement('div');
      titleEl.className = 'text-xs font-medium text-gray-200 truncate';
      titleEl.textContent = photo.filename;
      const dimsEl = document.createElement('div');
      dimsEl.className = 'text-[10px] text-gray-400';
      dimsEl.textContent = `P${photo.pageNumber} • ${photo.widthPx}×${photo.heightPx}px`;
      metaWrap.append(titleEl, dimsEl);

      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'flex items-center gap-1 flex-shrink-0';

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.title = 'Download image';
      dlBtn.setAttribute('aria-label', `Download ${photo.filename}`);
      dlBtn.className =
        'p-1.5 rounded bg-indigo-600/20 hover:bg-indigo-600/40 text-indigo-300 transition-colors';
      const dlIcon = document.createElement('i');
      dlIcon.setAttribute('data-lucide', 'download');
      dlIcon.className = 'w-3.5 h-3.5';
      dlBtn.appendChild(dlIcon);
      dlBtn.addEventListener('click', () => {
        downloadFile(blob, photo.filename);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.title = 'Remove from batch';
      delBtn.setAttribute('aria-label', `Remove ${photo.filename} from batch`);
      delBtn.className =
        'p-1.5 rounded bg-gray-800 hover:bg-rose-600/30 text-gray-400 hover:text-rose-300 transition-colors';
      const xIcon = document.createElement('i');
      xIcon.setAttribute('data-lucide', 'x');
      xIcon.className = 'w-3.5 h-3.5';
      delBtn.appendChild(xIcon);
      delBtn.addEventListener('click', () => {
        croppedPhotos.splice(idx, 1);
        renderPhotosGrid();
      });

      actionsWrap.append(dlBtn, delBtn);
      footer.append(metaWrap, actionsWrap);
      card.append(imgWrap, footer);
      photosGrid.appendChild(card);
    });

    createIcons({ icons });
    photosSection.classList.remove('hidden');
  };

  const handleFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (
      file.type !== 'application/pdf' &&
      !file.name.toLowerCase().endsWith('.pdf')
    ) {
      showAlert('Invalid File', 'Please select a PDF file.');
      return;
    }

    try {
      showLoader('Loading PDF...');
      const loaded = await loadPdfWithPasswordPrompt(file);
      hideLoader();
      if (!loaded) return;

      const pages = loaded.pdf.numPages;
      loaded.pdf.destroy();

      revokeActiveUrls();
      croppedPhotos = [];
      currentFile = loaded.file;
      currentBytes = new Uint8Array(loaded.bytes);
      currentPageCount = pages;
      renderPhotosGrid();
      renderFileCard();
    } catch (err) {
      hideLoader();
      showAlert(
        'Error',
        `Failed to load PDF: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  processBtn?.addEventListener('click', async () => {
    if (!currentBytes || !currentFile) {
      showAlert('No File', 'Please upload a scanned PDF first.');
      return;
    }

    const sensitivityThreshold = parseInt(sensitivityInput?.value || '26', 10);
    const minAreaPct = parseFloat(minAreaInput?.value || '2');
    const dpi = parseInt(
      (document.getElementById('output-dpi') as HTMLSelectElement | null)
        ?.value || '200',
      10
    );
    const outputFormat =
      (document.getElementById('output-format') as HTMLSelectElement | null)
        ?.value === 'jpeg'
        ? 'jpeg'
        : 'png';

    processBtn.disabled = true;
    showLoader('Scanning pages for separate photo regions...', 0);
    try {
      croppedPhotos = await extractCroppedScannedPhotos(
        currentBytes,
        currentFile.name,
        {
          sensitivityThreshold: Number.isFinite(sensitivityThreshold)
            ? sensitivityThreshold
            : 26,
          minAreaFraction: Number.isFinite(minAreaPct)
            ? Math.max(0.005, minAreaPct / 100)
            : 0.02,
          dpi: Number.isFinite(dpi) ? dpi : 200,
          outputFormat,
          onProgress: (page, total) => {
            showLoader(
              `Detecting & cropping page ${page} of ${total}...`,
              Math.round((page / Math.max(1, total)) * 100)
            );
          },
        }
      );
      hideLoader();
      renderPhotosGrid();

      if (croppedPhotos.length === 0) {
        showAlert(
          'No Photo Regions Detected',
          'Try adjusting Sensitivity or Minimum Photo Area sliders and scan again.'
        );
      } else {
        showAlert(
          'Detection Complete',
          `Detected and cropped ${croppedPhotos.length} region${croppedPhotos.length === 1 ? '' : 's'}. Review below and download individually or as a ZIP.`,
          'success'
        );
      }
    } catch (err) {
      hideLoader();
      showAlert(
        'Detection Error',
        err instanceof Error ? err.message : 'Failed to extract scanned photos.'
      );
    } finally {
      processBtn.disabled = false;
    }
  });

  downloadAllBtn?.addEventListener('click', async () => {
    if (croppedPhotos.length === 0) return;
    showLoader('Creating ZIP archive...');
    try {
      const zip = new JSZip();
      for (const photo of croppedPhotos) {
        zip.file(photo.filename, photo.bytes);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      hideLoader();
      downloadFile(zipBlob, 'cropped-scanned-photos.zip');
    } catch (err) {
      hideLoader();
      showAlert(
        'ZIP Error',
        err instanceof Error ? err.message : 'Failed to bundle ZIP archive.'
      );
    }
  });

  if (fileInput && dropZone) {
    fileInput.addEventListener('change', (e) => {
      handleFile((e.target as HTMLInputElement).files);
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
        handleFile(e.dataTransfer.files);
      }
    });
    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }
});
