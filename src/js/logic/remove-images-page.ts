import { createIcons, icons } from 'lucide';
import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import { removeImagesFromPdf } from '../utils/remove-images.js';

interface PageState {
  file: File | null;
  bytes: Uint8Array | null;
  pageCount: number;
}

const pageState: PageState = {
  file: null,
  bytes: null,
  pageCount: 0,
};

document.addEventListener('DOMContentLoaded', () => {
  const backBtn = document.getElementById('back-to-tools');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  const fileDisplayArea = document.getElementById('file-display-area');
  const toolOptions = document.getElementById('tool-options');
  const processBtn = document.getElementById('process-btn') as HTMLButtonElement | null;
  const resultBanner = document.getElementById('result-banner');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const resetState = () => {
    pageState.file = null;
    pageState.bytes = null;
    pageState.pageCount = 0;
    if (fileDisplayArea) fileDisplayArea.textContent = '';
    if (toolOptions) toolOptions.classList.add('hidden');
    if (resultBanner) {
      resultBanner.classList.add('hidden');
      resultBanner.textContent = '';
    }
    if (fileInput) fileInput.value = '';
  };

  const renderFileCard = () => {
    if (!fileDisplayArea || !toolOptions) return;
    fileDisplayArea.textContent = '';
    if (!pageState.file) {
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
    nameEl.textContent = pageState.file.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'text-xs text-gray-400';
    metaEl.textContent = `${formatBytes(pageState.file.size)} • ${pageState.pageCount} page${pageState.pageCount === 1 ? '' : 's'}`;
    info.append(nameEl, metaEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', `Remove ${pageState.file.name}`);
    removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'trash-2');
    icon.className = 'w-4 h-4';
    removeBtn.appendChild(icon);
    removeBtn.addEventListener('click', resetState);

    row.append(info, removeBtn);
    fileDisplayArea.appendChild(row);
    createIcons({ icons });
    toolOptions.classList.remove('hidden');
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

      const count = loaded.pdf.numPages;
      loaded.pdf.destroy();

      pageState.file = loaded.file;
      pageState.bytes = new Uint8Array(loaded.bytes);
      pageState.pageCount = count;
      if (resultBanner) resultBanner.classList.add('hidden');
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
    if (!pageState.bytes || !pageState.file) {
      showAlert('No File', 'Please upload a PDF first.');
      return;
    }

    const removePageXObjects = Boolean(
      (document.getElementById('opt-page-xobjects') as HTMLInputElement | null)
        ?.checked
    );
    const removeFormXObjects = Boolean(
      (document.getElementById('opt-form-xobjects') as HTMLInputElement | null)
        ?.checked
    );
    const removeAnnotationImages = Boolean(
      (document.getElementById('opt-annot-images') as HTMLInputElement | null)
        ?.checked
    );
    const removeThumbnails = Boolean(
      (document.getElementById('opt-thumbnails') as HTMLInputElement | null)
        ?.checked
    );

    if (
      !removePageXObjects &&
      !removeFormXObjects &&
      !removeAnnotationImages &&
      !removeThumbnails
    ) {
      showAlert('No Options', 'Select at least one image target to remove.');
      return;
    }

    processBtn.disabled = true;
    showLoader('Removing embedded images...');
    try {
      const result = await removeImagesFromPdf(pageState.bytes, {
        removePageXObjects,
        removeFormXObjects,
        removeAnnotationImages,
        removeThumbnails,
      });
      hideLoader();

      const totalRemoved = result.removedImageCount + result.removedThumbnails;
      const outName = pageState.file.name.replace(/\.pdf$/i, '_no_images.pdf');

      downloadFile(
        new Blob([new Uint8Array(result.bytes)], { type: 'application/pdf' }),
        outName
      );

      if (resultBanner) {
        const savedPct =
          result.originalSize > 0
            ? Math.max(
                0,
                Math.round(
                  ((result.originalSize - result.newSize) /
                    result.originalSize) *
                    100
                )
              )
            : 0;
        resultBanner.textContent = `Removed ${result.removedImageCount} image resource${result.removedImageCount === 1 ? '' : 's'} and ${result.removedThumbnails} page thumbnail${result.removedThumbnails === 1 ? '' : 's'} across ${result.pagesAffected} page${result.pagesAffected === 1 ? '' : 's'}. Size: ${formatBytes(result.originalSize)} → ${formatBytes(result.newSize)} (${savedPct}% smaller).`;
        resultBanner.classList.remove('hidden');
      }

      if (totalRemoved === 0) {
        showAlert(
          'No Embedded Images Found',
          'No embedded XObject images or thumbnails matched your options. A clean copy was still downloaded.',
          'success'
        );
      } else {
        showAlert(
          'Images Removed',
          `Successfully stripped ${result.removedImageCount} image${result.removedImageCount === 1 ? '' : 's'} while preserving vector text.`,
          'success'
        );
      }
    } catch (err) {
      hideLoader();
      showAlert(
        'Error',
        err instanceof Error ? err.message : 'Failed to strip images.'
      );
    } finally {
      processBtn.disabled = false;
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
