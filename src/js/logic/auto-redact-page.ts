import '../utils/setup-pdf-worker.js';
import * as pdfjsLib from 'pdfjs-dist';
import { createIcons, icons } from 'lucide';
import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import {
  BUILTIN_REDACTION_PRESETS,
  applyAutoRedactions,
  compileRedactionRules,
  findAutoRedactionMatches,
  type RedactionMatch,
  type RedactionPresetId,
} from '../utils/auto-redact.js';


interface PageState {
  file: File | null;
  bytes: Uint8Array | null;
  pageCount: number;
  matches: RedactionMatch[];
  isBusy: boolean;
}

const pageState: PageState = {
  file: null,
  bytes: null,
  pageCount: 0,
  matches: [],
  isBusy: false,
};

document.addEventListener('DOMContentLoaded', () => {
  const backBtn = document.getElementById('back-to-tools');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  const fileDisplayArea = document.getElementById('file-display-area');
  const toolOptions = document.getElementById('tool-options');
  const scanBtn = document.getElementById('scan-btn') as HTMLButtonElement | null;
  const applyBtn = document.getElementById('apply-btn') as HTMLButtonElement | null;
  const matchesSection = document.getElementById('matches-section');
  const matchesList = document.getElementById('matches-list');
  const matchesCount = document.getElementById('matches-count');
  const selectAllBtn = document.getElementById('select-all-matches');
  const clearAllBtn = document.getElementById('clear-all-matches');
  const modeSelect = document.getElementById('redact-mode') as HTMLSelectElement | null;
  const dpiWrapper = document.getElementById('dpi-wrapper');
  const modeWarning = document.getElementById('vector-mode-warning');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const syncModeUi = () => {
    const isVector = modeSelect?.value === 'vector-overlay';
    dpiWrapper?.classList.toggle('hidden', Boolean(isVector));
    modeWarning?.classList.toggle('hidden', !isVector);
  };
  modeSelect?.addEventListener('change', syncModeUi);
  syncModeUi();

  const updateMatchSummary = () => {
    const enabledCount = pageState.matches.filter((m) => m.enabled).length;
    if (matchesCount) {
      matchesCount.textContent = `${enabledCount} of ${pageState.matches.length} match${pageState.matches.length === 1 ? '' : 'es'} selected`;
    }
    if (applyBtn) {
      applyBtn.disabled = enabledCount === 0 || pageState.isBusy;
      applyBtn.classList.toggle('opacity-50', enabledCount === 0);
      applyBtn.classList.toggle('cursor-not-allowed', enabledCount === 0);
    }
  };

  const renderMatches = () => {
    if (!matchesSection || !matchesList) return;
    matchesList.textContent = '';

    if (pageState.matches.length === 0) {
      matchesSection.classList.add('hidden');
      updateMatchSummary();
      return;
    }

    matchesSection.classList.remove('hidden');

    for (const match of pageState.matches) {
      const row = document.createElement('label');
      row.className =
        'flex items-start gap-3 p-2.5 rounded-lg bg-gray-900 border border-gray-700 hover:border-indigo-500/40 cursor-pointer transition-colors';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = match.enabled;
      cb.className =
        'mt-0.5 w-4 h-4 text-indigo-600 bg-gray-700 border-gray-600 rounded focus:ring-indigo-500 flex-shrink-0';
      cb.addEventListener('change', () => {
        match.enabled = cb.checked;
        updateMatchSummary();
      });

      const body = document.createElement('div');
      body.className = 'min-w-0 flex-1';

      const meta = document.createElement('div');
      meta.className = 'flex flex-wrap items-center gap-2 mb-0.5';

      const pageBadge = document.createElement('span');
      pageBadge.className =
        'text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30';
      pageBadge.textContent = `Page ${match.pageNumber}`;

      const ruleBadge = document.createElement('span');
      ruleBadge.className =
        'text-[10px] font-medium px-1.5 py-0.5 rounded bg-gray-800 text-gray-300 border border-gray-700';
      ruleBadge.textContent = match.ruleLabel;

      const matchedToken = document.createElement('code');
      matchedToken.className =
        'text-xs font-mono text-rose-300 bg-rose-500/10 px-1.5 py-0.5 rounded break-all';
      matchedToken.textContent = match.matchedText;

      meta.append(pageBadge, ruleBadge, matchedToken);

      const snippet = document.createElement('p');
      snippet.className = 'text-xs text-gray-400 truncate';
      snippet.textContent = match.snippet;

      body.append(meta, snippet);
      row.append(cb, body);
      matchesList.appendChild(row);
    }

    updateMatchSummary();
  };

  const resetState = () => {
    pageState.file = null;
    pageState.bytes = null;
    pageState.pageCount = 0;
    pageState.matches = [];
    if (fileDisplayArea) fileDisplayArea.textContent = '';
    if (toolOptions) toolOptions.classList.add('hidden');
    if (matchesSection) matchesSection.classList.add('hidden');
    if (matchesList) matchesList.textContent = '';
    if (fileInput) fileInput.value = '';
    updateMatchSummary();
  };

  const renderFileCard = () => {
    if (!fileDisplayArea || !toolOptions) return;
    fileDisplayArea.textContent = '';

    if (!pageState.file) {
      toolOptions.classList.add('hidden');
      return;
    }

    const fileDiv = document.createElement('div');
    fileDiv.className =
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
    const trashIcon = document.createElement('i');
    trashIcon.setAttribute('data-lucide', 'trash-2');
    trashIcon.className = 'w-4 h-4';
    removeBtn.appendChild(trashIcon);
    removeBtn.addEventListener('click', resetState);

    fileDiv.append(info, removeBtn);
    fileDisplayArea.appendChild(fileDiv);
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
      pageState.matches = [];
      renderMatches();
      renderFileCard();
    } catch (err) {
      hideLoader();
      showAlert(
        'Error',
        `Failed to load PDF: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const gatherRules = () => {
    const selectedPresets = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        'input[name="redact-preset"]:checked'
      )
    )
      .map((cb) => cb.value as RedactionPresetId)
      .filter((id) => BUILTIN_REDACTION_PRESETS.some((p) => p.id === id));

    const keywordsRaw =
      (document.getElementById('keywords-input') as HTMLTextAreaElement | null)
        ?.value || '';
    const keywords = keywordsRaw
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const customRegex =
      (document.getElementById('custom-regex') as HTMLInputElement | null)
        ?.value || '';
    const caseSensitive = Boolean(
      (document.getElementById('case-sensitive') as HTMLInputElement | null)
        ?.checked
    );
    const wholeWord = Boolean(
      (document.getElementById('whole-word') as HTMLInputElement | null)
        ?.checked
    );

    return compileRedactionRules({
      presets: selectedPresets,
      keywords,
      customRegex,
      caseSensitive,
      wholeWord,
    });
  };

  const runScan = async () => {
    if (!pageState.bytes || pageState.isBusy) return;
    pageState.isBusy = true;
    try {
      const rules = gatherRules();
      if (rules.length === 0) {
        showAlert(
          'No Rules Selected',
          'Select at least one PII preset, enter keywords, or provide a custom regex.'
        );
        return;
      }

      const paddingVal = parseFloat(
        (document.getElementById('box-padding') as HTMLInputElement | null)
          ?.value || '1.5'
      );

      showLoader('Scanning pages for matches...', 0);
      const found = await findAutoRedactionMatches(pageState.bytes, rules, {
        paddingPt: Number.isFinite(paddingVal) ? paddingVal : 1.5,
        onProgress: (page, total) => {
          showLoader(
            `Scanning page ${page} of ${total}...`,
            Math.round((page / Math.max(1, total)) * 100)
          );
        },
      });
      hideLoader();

      pageState.matches = found;
      renderMatches();

      if (found.length === 0) {
        showAlert(
          'No Matches Found',
          'No text in this PDF matched your selected patterns or keywords.'
        );
      }
    } catch (err) {
      hideLoader();
      showAlert(
        'Scan Error',
        err instanceof Error ? err.message : 'Failed to scan document.'
      );
    } finally {
      pageState.isBusy = false;
      updateMatchSummary();
    }
  };

  const runApply = async () => {
    if (!pageState.bytes || !pageState.file || pageState.isBusy) return;
    const enabled = pageState.matches.filter((m) => m.enabled);
    if (enabled.length === 0) {
      showAlert('Nothing Selected', 'Select at least one match to redact.');
      return;
    }

    pageState.isBusy = true;
    updateMatchSummary();
    try {
      const mode =
        modeSelect?.value === 'vector-overlay'
          ? 'vector-overlay'
          : 'permanent-raster';
      const dpi = parseInt(
        (document.getElementById('redact-dpi') as HTMLSelectElement | null)
          ?.value || '200',
        10
      );
      const fillColorHex =
        (document.getElementById('redact-color') as HTMLInputElement | null)
          ?.value || '#000000';
      const labelText =
        (document.getElementById('redact-label') as HTMLInputElement | null)
          ?.value || '';
      const scrubMetadata = Boolean(
        (document.getElementById('scrub-metadata') as HTMLInputElement | null)
          ?.checked
      );

      showLoader('Applying redactions...', 0);
      const summary = await applyAutoRedactions(
        pageState.bytes,
        pageState.matches,
        {
          mode,
          dpi: Number.isFinite(dpi) ? dpi : 200,
          fillColorHex,
          labelText,
          scrubMetadata,
          onProgress: (page, total) => {
            showLoader(
              `Redacting page ${page} of ${total}...`,
              Math.round((page / Math.max(1, total)) * 100)
            );
          },
        }
      );
      hideLoader();

      const outName = pageState.file.name.replace(/\.pdf$/i, '_redacted.pdf');
      downloadFile(
        new Blob([new Uint8Array(summary.bytes)], { type: 'application/pdf' }),
        outName
      );

      showAlert(
        'Redaction Complete',
        `Applied ${summary.appliedMatches} redaction${summary.appliedMatches === 1 ? '' : 's'} across ${summary.redactedPages} page${summary.redactedPages === 1 ? '' : 's'} (${summary.modeUsed === 'permanent-raster' ? 'Permanent Burn' : 'Vector Mask'}).`,
        'success'
      );
    } catch (err) {
      hideLoader();
      showAlert(
        'Redaction Failed',
        err instanceof Error ? err.message : 'An unexpected error occurred.'
      );
    } finally {
      pageState.isBusy = false;
      updateMatchSummary();
    }
  };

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

  scanBtn?.addEventListener('click', runScan);
  applyBtn?.addEventListener('click', runApply);

  selectAllBtn?.addEventListener('click', () => {
    pageState.matches.forEach((m) => {
      m.enabled = true;
    });
    renderMatches();
  });

  clearAllBtn?.addEventListener('click', () => {
    pageState.matches.forEach((m) => {
      m.enabled = false;
    });
    renderMatches();
  });
});
