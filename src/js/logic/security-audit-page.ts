import { createIcons, icons } from 'lucide';
import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import { sanitizePdf, defaultSanitizeOptions } from '../utils/sanitize.js';
import { auditPdfSecurity, type PdfAuditReport } from '../utils/pdf-audit.js';

interface PageState {
  file: File | null;
  bytes: Uint8Array | null;
  report: PdfAuditReport | null;
}

const pageState: PageState = {
  file: null,
  bytes: null,
  report: null,
};

function makeStatCard(
  label: string,
  value: string,
  accentClass = 'text-white'
): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'bg-gray-900 border border-gray-700 rounded-lg p-3';

  const labelEl = document.createElement('div');
  labelEl.className = 'text-[11px] uppercase tracking-wider text-gray-400 mb-1';
  labelEl.textContent = label;

  const valEl = document.createElement('div');
  valEl.className = `text-base font-bold ${accentClass}`;
  valEl.textContent = value;

  card.append(labelEl, valEl);
  return card;
}

function makeKvRow(label: string, value: string): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 py-1';
  const k = document.createElement('span');
  k.className = 'text-xs font-medium text-gray-400 sm:w-44 flex-shrink-0';
  k.textContent = label;
  const v = document.createElement('span');
  v.className = 'text-xs text-gray-200 break-all font-mono';
  v.textContent = value;
  li.append(k, v);
  return li;
}

document.addEventListener('DOMContentLoaded', () => {
  const backBtn = document.getElementById('back-to-tools');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
  const fileDisplayArea = document.getElementById('file-display-area');
  const auditSection = document.getElementById('audit-section');
  const verdictBanner = document.getElementById('verdict-banner');
  const statsGrid = document.getElementById('stats-grid');
  const scriptsList = document.getElementById('scripts-list');
  const actionsList = document.getElementById('actions-list');
  const telemetryList = document.getElementById('telemetry-list');
  const fontsList = document.getElementById('fonts-list');
  const exportJsonBtn = document.getElementById('export-json-btn');
  const sanitizeCleanBtn = document.getElementById('sanitize-clean-btn');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const resetState = () => {
    pageState.file = null;
    pageState.bytes = null;
    pageState.report = null;
    if (fileDisplayArea) fileDisplayArea.textContent = '';
    if (auditSection) auditSection.classList.add('hidden');
    if (fileInput) fileInput.value = '';
  };

  const renderFileCard = () => {
    if (!fileDisplayArea) return;
    fileDisplayArea.textContent = '';
    if (!pageState.file) return;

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
    metaEl.textContent = formatBytes(pageState.file.size);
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
  };

  const renderReport = (report: PdfAuditReport) => {
    if (
      !auditSection ||
      !verdictBanner ||
      !statsGrid ||
      !scriptsList ||
      !actionsList ||
      !telemetryList ||
      !fontsList
    ) {
      return;
    }

    auditSection.classList.remove('hidden');
    verdictBanner.textContent = '';
    statsGrid.textContent = '';
    scriptsList.textContent = '';
    actionsList.textContent = '';
    telemetryList.textContent = '';
    fontsList.textContent = '';

    // Verdict banner
    const verdictStyles: Record<
      PdfAuditReport['riskLevel'],
      { wrap: string; title: string; detail: string }
    > = {
      clean: {
        wrap: 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200',
        title: 'No Embedded JavaScript or Active Actions Detected',
        detail:
          'This PDF contains no embedded /JavaScript, /Launch, /SubmitForm, external links, or attached files.',
      },
      notice: {
        wrap: 'bg-amber-500/10 border-amber-500/40 text-amber-200',
        title: 'Notice: External Links, Attachments, Forms, or Annotations Present',
        detail: `Found ${report.externalUris.length} external URI(s), ${report.embeddedFilesCount} embedded file(s), ${report.formFieldCount} form field(s), and ${report.annotationCount} annotation(s). No embedded JavaScript was detected.`,
      },
      warning: {
        wrap: 'bg-rose-500/10 border-rose-500/40 text-rose-200',
        title: 'Warning: Active Scripting or External Action Triggers Found',
        detail: `Detected ${report.scripts.length} JavaScript entry/entries and ${report.riskActions.length} external action(s). Inspect scripts below or download a sanitized clean copy.`,
      },
    };
    const vStyle = verdictStyles[report.riskLevel];
    verdictBanner.className = `rounded-xl border p-4 ${vStyle.wrap}`;
    const vTitle = document.createElement('div');
    vTitle.className = 'text-sm font-bold mb-1';
    vTitle.textContent = vStyle.title;
    const vDesc = document.createElement('p');
    vDesc.className = 'text-xs opacity-90';
    vDesc.textContent = vStyle.detail;
    verdictBanner.append(vTitle, vDesc);

    // Quick stats cards
    statsGrid.append(
      makeStatCard('Pages', String(report.pageCount)),
      makeStatCard(
        'JavaScript Snippets',
        String(report.scripts.length),
        report.scripts.length > 0 ? 'text-rose-400' : 'text-emerald-400'
      ),
      makeStatCard(
        'Embedded Files',
        String(report.embeddedFilesCount),
        report.embeddedFilesCount > 0 ? 'text-amber-300' : 'text-white'
      ),
      makeStatCard(
        'Embedded Images',
        `${report.imageCount} (${formatBytes(report.estimatedImageBytes)})`
      ),
      makeStatCard('Bookmarks / Outlines', String(report.outlineCount)),
      makeStatCard(
        'Digital Signatures',
        String(report.signatureFieldCount),
        report.signatureFieldCount > 0 ? 'text-indigo-300' : 'text-white'
      )
    );

    // Embedded JavaScript snippets
    if (report.scripts.length === 0) {
      const emptyJs = document.createElement('p');
      emptyJs.className = 'text-xs text-emerald-300/90';
      emptyJs.textContent = 'No embedded PDF JavaScript was found.';
      scriptsList.appendChild(emptyJs);
    } else {
      for (const script of report.scripts) {
        const card = document.createElement('div');
        card.className =
          'bg-gray-900 border border-rose-500/35 rounded-lg p-3 space-y-2';

        const hdr = document.createElement('div');
        hdr.className = 'flex flex-wrap items-center justify-between gap-2';

        const left = document.createElement('div');
        left.className = 'text-xs font-semibold text-rose-300';
        left.textContent = `${script.name} — ${script.location} [${script.trigger}]`;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className =
          'text-[11px] px-2 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700';
        copyBtn.textContent = 'Copy Script';
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(script.code);
            copyBtn.textContent = 'Copied!';
            setTimeout(() => {
              copyBtn.textContent = 'Copy Script';
            }, 1500);
          } catch {
            showAlert('Clipboard Error', 'Could not copy script to clipboard.');
          }
        });

        hdr.append(left, copyBtn);

        const pre = document.createElement('pre');
        pre.className =
          'text-xs font-mono text-gray-200 bg-black/40 p-2.5 rounded overflow-x-auto max-h-56 whitespace-pre-wrap break-all';
        pre.textContent = script.code || '(empty JavaScript payload)';

        card.append(hdr, pre);
        scriptsList.appendChild(card);
      }
    }

    // Actions & External URIs
    if (report.riskActions.length === 0) {
      const emptyAct = document.createElement('p');
      emptyAct.className = 'text-xs text-gray-400';
      emptyAct.textContent =
        'No URI, Launch, SubmitForm, ImportData, or remote GoToR actions detected.';
      actionsList.appendChild(emptyAct);
    } else {
      for (const act of report.riskActions) {
        const row = document.createElement('div');
        row.className =
          'flex flex-col sm:flex-row sm:items-center justify-between gap-1 bg-gray-900 border border-gray-700 rounded-lg px-3 py-2';

        const badge = document.createElement('span');
        badge.className =
          'text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 w-fit';
        badge.textContent = `${act.actionType} • ${act.location} (${act.trigger})`;

        const detail = document.createElement('span');
        detail.className = 'text-xs font-mono text-gray-200 break-all';
        detail.textContent = act.detail;

        row.append(badge, detail);
        actionsList.appendChild(row);
      }
    }

    // Telemetry details
    const firstDim = report.pageSizes[0];
    const dimLabel = firstDim
      ? report.uniformPageSize
        ? `Uniform: ${firstDim.widthPt} × ${firstDim.heightPt} pt`
        : `Mixed (${report.pageSizes.length} pages; page 1 is ${firstDim.widthPt} × ${firstDim.heightPt} pt)`
      : 'None';

    telemetryList.append(
      makeKvRow('File Size', formatBytes(report.fileSize)),
      makeKvRow('Page Dimensions', dimLabel),
      makeKvRow(
        'Tagged / Accessibility',
        `StructTreeRoot: ${report.isTaggedPdf ? 'Yes' : 'No'} | Marked: ${report.isMarkedContent ? 'Yes' : 'No'}`
      ),
      makeKvRow(
        'Optional Layers (OCG)',
        report.hasLayers ? `Yes (${report.layerCount} layer(s))` : 'No'
      ),
      makeKvRow('XMP Metadata Stream', report.hasXmpMetadata ? 'Present' : 'None'),
      makeKvRow('Custom Page Labels', report.hasPageLabels ? 'Present' : 'None'),
      makeKvRow(
        'Annotations / Links',
        `${report.annotationCount} total (${report.linkAnnotationCount} link(s))`
      ),
      makeKvRow(
        'Embedded Attachments',
        report.embeddedFileNames.length > 0
          ? report.embeddedFileNames.join(', ')
          : 'None'
      ),
      makeKvRow('Info Title', report.info.title || '—'),
      makeKvRow('Info Author', report.info.author || '—'),
      makeKvRow('Info Creator', report.info.creator || '—'),
      makeKvRow('Info Producer', report.info.producer || '—')
    );

    // Fonts
    if (report.fontNames.length === 0) {
      const noFonts = document.createElement('span');
      noFonts.className = 'text-xs text-gray-400';
      noFonts.textContent = 'No embedded or named fonts listed in page resources.';
      fontsList.appendChild(noFonts);
    } else {
      for (const fName of report.fontNames) {
        const pill = document.createElement('span');
        pill.className =
          'text-xs font-mono px-2 py-1 rounded bg-gray-900 border border-gray-700 text-gray-300';
        pill.textContent = fName;
        fontsList.appendChild(pill);
      }
    }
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
      showLoader('Inspecting PDF security & structure...');
      const loaded = await loadPdfWithPasswordPrompt(file);
      if (!loaded) {
        hideLoader();
        return;
      }
      loaded.pdf.destroy();

      const bytes = new Uint8Array(loaded.bytes);
      const report = await auditPdfSecurity(bytes);
      hideLoader();

      pageState.file = loaded.file;
      pageState.bytes = bytes;
      pageState.report = report;

      renderFileCard();
      renderReport(report);
    } catch (err) {
      hideLoader();
      showAlert(
        'Audit Error',
        err instanceof Error ? err.message : 'Could not inspect this PDF.'
      );
    }
  };

  exportJsonBtn?.addEventListener('click', () => {
    if (!pageState.report || !pageState.file) return;
    const jsonName = pageState.file.name.replace(/\.pdf$/i, '_audit.json');
    const blob = new Blob([JSON.stringify(pageState.report, null, 2)], {
      type: 'application/json',
    });
    downloadFile(blob, jsonName);
  });

  sanitizeCleanBtn?.addEventListener('click', async () => {
    if (!pageState.bytes || !pageState.file) return;
    showLoader('Sanitizing scripts, metadata, and hidden content...');
    try {
      const clean = await sanitizePdf(pageState.bytes, defaultSanitizeOptions);
      hideLoader();
      const outName = pageState.file.name.replace(/\.pdf$/i, '_sanitized.pdf');
      downloadFile(
        new Blob([new Uint8Array(clean.bytes)], { type: 'application/pdf' }),
        outName
      );
      if (clean.skipped.length > 0) {
        showAlert(
          'Sanitized With Warnings',
          `The sanitized PDF was downloaded, but these steps could not be completed: ${clean.skipped.join(', ')}. The content they cover may still be in the file.`,
          'warning'
        );
      } else {
        showAlert(
          'Sanitized Copy Created',
          'Scripts, active actions, hidden metadata, embedded files, and annotations have been stripped from the downloaded PDF.',
          'success'
        );
      }
    } catch (err) {
      hideLoader();
      showAlert(
        'Sanitize Error',
        err instanceof Error ? err.message : 'Failed to sanitize PDF.'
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
