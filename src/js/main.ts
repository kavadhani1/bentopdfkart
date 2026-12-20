import './utils/map-upsert-polyfill.js';
import './utils/setup-pdf-worker.js';
import { categories } from './config/tools.js';
import { dom, switchView, hideAlert } from './ui.js';
import { ShortcutsManager } from './logic/shortcuts.js';
import { createIcons, icons } from 'lucide';
import '@phosphor-icons/web/regular';
import * as pdfjsLib from 'pdfjs-dist';
import '../css/styles.css';
import DOMPurify from 'dompurify';
import { escapeHtml, formatShortcutDisplay } from './utils/helpers.js';
import {
  initI18n,
  applyTranslations,
  rewriteLinks,
  injectLanguageSwitcher,
  t,
} from './i18n/index.js';
import {
  loadRuntimeConfig,
  isToolDisabled,
  isCurrentPageDisabled,
} from './utils/disabled-tools.js';
import {
  getStoredItem,
  setStoredItem,
  removeStoredItem,
} from './utils/safe-storage.js';
declare const __BRAND_NAME__: string;

type ThemeMode = 'dark' | 'light';
type CategoryAccent =
  | 'indigo'
  | 'sky'
  | 'emerald'
  | 'violet'
  | 'amber'
  | 'rose';

interface ToolItem {
  id: string;
  href: string;
  name: string;
  icon: string;
  subtitle: string;
}

interface CatalogTool {
  tool: ToolItem;
  categoryName: string;
  accent: CategoryAccent;
}

const THEME_STORAGE_KEY = 'bentopdf_theme';
const FAVORITES_STORAGE_KEY = 'bentopdf_favorites';
const RECENT_STORAGE_KEY = 'bentopdf_recent';
const MAX_RECENT_TOOLS = 8;

const CATEGORY_ACCENTS: Record<string, CategoryAccent> = {
  'Popular Tools': 'indigo',
  'Edit & Annotate': 'indigo',
  'Organize & Manage': 'sky',
  'Convert to PDF': 'emerald',
  'Convert from PDF': 'violet',
  'Optimize & Repair': 'amber',
  'Secure PDF': 'rose',
};

function getSavedTheme(): ThemeMode {
  return getStoredItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
}

function applyThemeToDocument(theme: ThemeMode): void {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
}

// Apply theme immediately to avoid flash on navigation
applyThemeToDocument(getSavedTheme());

function readStoredToolIds(key: string): string[] {
  try {
    const raw = getStoredItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function writeStoredToolIds(key: string, ids: string[]): void {
  setStoredItem(key, JSON.stringify(ids));
}

function recordRecentToolId(toolId: string): void {
  if (!toolId || toolId === 'unknown') return;
  const current = readStoredToolIds(RECENT_STORAGE_KEY);
  const next = [toolId, ...current.filter((id) => id !== toolId)].slice(
    0,
    MAX_RECENT_TOOLS
  );
  writeStoredToolIds(RECENT_STORAGE_KEY, next);
}

const init = async () => {
  await initI18n();
  await loadRuntimeConfig();
  injectLanguageSwitcher();
  applyTranslations();

  if (isCurrentPageDisabled()) {
    document.title = t('disabledTool.title') || 'Tool Unavailable';
    const main = document.querySelector('main') || document.body;
    const heading = t('disabledTool.heading') || 'This tool has been disabled';
    const message =
      t('disabledTool.message') ||
      'This tool is not available in your deployment. Contact your administrator for more information.';
    const backHome = t('disabledTool.backHome') || 'Back to Home';

    main.textContent = '';
    const wrapper = document.createElement('div');
    wrapper.className =
      'flex flex-col items-center justify-center min-h-[60vh] text-center px-4';

    const icon = document.createElement('i');
    icon.className = 'ph ph-prohibit text-6xl text-gray-500 mb-4';

    const h1 = document.createElement('h1');
    h1.className = 'text-2xl font-bold text-white mb-2';
    h1.textContent = heading;

    const p = document.createElement('p');
    p.className = 'text-gray-400 mb-6';
    p.textContent = message;

    const link = document.createElement('a');
    link.href = import.meta.env.BASE_URL;
    link.className =
      'px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition';
    link.textContent = backHome;

    wrapper.append(icon, h1, p, link);
    main.appendChild(wrapper);
    return;
  }

  // Theme Toggle Synchronization (Navbar + Settings Modal Preferences)
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const themePrefDarkBtn = document.getElementById('theme-pref-dark');
  const themePrefLightBtn = document.getElementById('theme-pref-light');

  const syncThemeControls = (theme: ThemeMode): void => {
    applyThemeToDocument(theme);

    if (themeToggleBtn) {
      themeToggleBtn.setAttribute('aria-pressed', String(theme === 'light'));
      themeToggleBtn.title =
        theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
      const sunIcon = themeToggleBtn.querySelector('.theme-icon-sun');
      const moonIcon = themeToggleBtn.querySelector('.theme-icon-moon');
      sunIcon?.classList.toggle('hidden', theme === 'dark');
      moonIcon?.classList.toggle('hidden', theme === 'light');
    }

    if (themePrefDarkBtn && themePrefLightBtn) {
      themePrefDarkBtn.classList.toggle('active', theme === 'dark');
      themePrefLightBtn.classList.toggle('active', theme === 'light');
      themePrefDarkBtn.setAttribute('aria-pressed', String(theme === 'dark'));
      themePrefLightBtn.setAttribute(
        'aria-pressed',
        String(theme === 'light')
      );
    }
  };

  const setTheme = (theme: ThemeMode): void => {
    setStoredItem(THEME_STORAGE_KEY, theme);
    syncThemeControls(theme);
  };

  syncThemeControls(getSavedTheme());

  themeToggleBtn?.addEventListener('click', () => {
    const next: ThemeMode = getSavedTheme() === 'light' ? 'dark' : 'light';
    setTheme(next);
  });

  themePrefDarkBtn?.addEventListener('click', () => setTheme('dark'));
  themePrefLightBtn?.addEventListener('click', () => setTheme('light'));

  if (__SIMPLE_MODE__) {
    const hideBrandingSections = () => {
      const heroSection = document.getElementById('hero-section');
      if (heroSection) {
        heroSection.style.display = 'none';
      }

      const githubLink = document.querySelector(
        'a[href*="github.com/alam00000/bentopdf"]'
      );
      if (githubLink) {
        (githubLink as HTMLElement).style.display = 'none';
      }

      const featuresSection = document.getElementById('features-section');
      if (featuresSection) {
        featuresSection.style.display = 'none';
      }

      const securitySection = document.getElementById(
        'security-compliance-section'
      );
      if (securitySection) {
        securitySection.style.display = 'none';
      }

      const faqSection = document.getElementById('faq-accordion');
      if (faqSection) {
        faqSection.style.display = 'none';
      }

      const testimonialsSection = document.getElementById(
        'testimonials-section'
      );
      if (testimonialsSection) {
        testimonialsSection.style.display = 'none';
      }

      const supportSection = document.getElementById('support-section');
      if (supportSection) {
        supportSection.style.display = 'none';
      }

      const usedBySection = document.querySelector(
        '.hide-section'
      ) as HTMLElement | null;
      if (usedBySection) {
        usedBySection.style.display = 'none';
      }

      const sectionDividers = document.querySelectorAll('.section-divider');
      sectionDividers.forEach((divider) => {
        (divider as HTMLElement).style.display = 'none';
      });

      const brandName = __BRAND_NAME__ || 'BentoPDFKart';
      document.title = `${brandName} - ${t('simpleMode.title')}`;

      const toolsHeader = document.getElementById('tools-header');
      if (toolsHeader) {
        const title = toolsHeader.querySelector('h2');
        const subtitle = toolsHeader.querySelector('p');
        if (title) {
          title.textContent = t('simpleMode.title');
          title.className = 'text-3xl md:text-4xl font-bold text-white mb-2';
        }
        if (subtitle) {
          subtitle.textContent = t('simpleMode.subtitle');
          subtitle.className = 'text-base text-gray-400';
        }
      }

      const app = document.getElementById('app');
      if (app) {
        app.style.paddingTop = '1rem';
      }
    };

    hideBrandingSections();
  }

  // Hide shortcuts buttons on mobile devices (Android/iOS)
  // exclude iPad -> users can connect keyboard and use shortcuts
  const isMobile = /Android|iPhone|iPod/i.test(navigator.userAgent);
  const keyboardShortcutBtn = document.getElementById('shortcut');
  const shortcutSettingsBtn = document.getElementById('open-shortcuts-btn');

  if (isMobile) {
    if (keyboardShortcutBtn) keyboardShortcutBtn.style.display = 'none';
    if (shortcutSettingsBtn) shortcutSettingsBtn.style.display = 'none';
  } else {
    if (keyboardShortcutBtn) {
      keyboardShortcutBtn.textContent = navigator.userAgent
        .toUpperCase()
        .includes('MAC')
        ? '⌘K'
        : 'Ctrl+K';
    }
  }

  const categoryTranslationKeys: Record<string, string> = {
    'Popular Tools': 'tools:categories.popularTools',
    'Edit & Annotate': 'tools:categories.editAnnotate',
    'Convert to PDF': 'tools:categories.convertToPdf',
    'Convert from PDF': 'tools:categories.convertFromPdf',
    'Organize & Manage': 'tools:categories.organizeManage',
    'Optimize & Repair': 'tools:categories.optimizeRepair',
    'Secure PDF': 'tools:categories.securePdf',
  };

  const toolTranslationKeys: Record<string, string> = {
    'PDF Workflow Builder': 'tools:pdfWorkflow',
    'PDF Multi Tool': 'tools:pdfMultiTool',
    'Merge PDF': 'tools:mergePdf',
    'Split PDF': 'tools:splitPdf',
    'Compress PDF': 'tools:compressPdf',
    'PDF Editor': 'tools:pdfEditor',
    'Edit PDF Text': 'tools:editPdfText',
    'JPG to PDF': 'tools:jpgToPdf',
    'Sign PDF': 'tools:signPdf',
    'Crop PDF': 'tools:cropPdf',
    'Extract Pages': 'tools:extractPages',
    'Duplicate & Organize': 'tools:duplicateOrganize',
    'Delete Pages': 'tools:deletePages',
    'Edit Bookmarks': 'tools:editBookmarks',
    'Table of Contents': 'tools:tableOfContents',
    'Page Numbers': 'tools:pageNumbers',
    'Add Page Labels': 'tools:addPageLabels',
    'Add Watermark': 'tools:addWatermark',
    'Header & Footer': 'tools:headerFooter',
    'Invert Colors': 'tools:invertColors',
    'Background Color': 'tools:backgroundColor',
    'Change Text Color': 'tools:changeTextColor',
    'Add Stamps': 'tools:addStamps',
    'Bates Numbering': 'tools:batesNumbering',
    'Remove Annotations': 'tools:removeAnnotations',
    'PDF Form Filler': 'tools:pdfFormFiller',
    'Create PDF Form': 'tools:createPdfForm',
    'Remove Blank Pages': 'tools:removeBlankPages',
    'Images to PDF': 'tools:imageToPdf',
    'PNG to PDF': 'tools:pngToPdf',
    'WebP to PDF': 'tools:webpToPdf',
    'SVG to PDF': 'tools:svgToPdf',
    'BMP to PDF': 'tools:bmpToPdf',
    'HEIC to PDF': 'tools:heicToPdf',
    'TIFF to PDF': 'tools:tiffToPdf',
    'Text to PDF': 'tools:textToPdf',
    'JSON to PDF': 'tools:jsonToPdf',
    'PDF to JPG': 'tools:pdfToJpg',
    'PDF to PNG': 'tools:pdfToPng',
    'PDF to WebP': 'tools:pdfToWebp',
    'PDF to BMP': 'tools:pdfToBmp',
    'PDF to TIFF': 'tools:pdfToTiff',
    'PDF to CBZ': 'tools:pdfToCbz',
    'PDF to Greyscale': 'tools:pdfToGreyscale',
    'PDF to JSON': 'tools:pdfToJson',
    'OCR PDF': 'tools:ocrPdf',
    'Alternate & Mix Pages': 'tools:alternateMerge',
    'Duplex Collate': 'tools:duplexCollate',
    'PDF Overlay': 'tools:pdfOverlay',
    'Organize & Duplicate': 'tools:duplicateOrganize',
    'Add Attachments': 'tools:addAttachments',
    'Extract Attachments': 'tools:extractAttachments',
    'Edit Attachments': 'tools:editAttachments',
    'Divide Pages': 'tools:dividePages',
    'Add Blank Page': 'tools:addBlankPage',
    'Reverse Pages': 'tools:reversePages',
    'Rotate PDF': 'tools:rotatePdf',
    'Rotate by Custom Degrees': 'tools:rotateCustom',
    'N-Up PDF': 'tools:nUpPdf',
    'Combine to Single Page': 'tools:combineToSinglePage',
    'View Metadata': 'tools:viewMetadata',
    'Edit Metadata': 'tools:editMetadata',
    'PDFs to ZIP': 'tools:pdfsToZip',
    'Compare PDFs': 'tools:comparePdfs',
    'Posterize PDF': 'tools:posterizePdf',
    'Fix Page Size': 'tools:fixPageSize',
    'Linearize PDF': 'tools:linearizePdf',
    'Page Dimensions': 'tools:pageDimensions',
    'Remove Restrictions': 'tools:removeRestrictions',
    'Repair PDF': 'tools:repairPdf',
    'Encrypt PDF': 'tools:encryptPdf',
    'Protect PDF': 'tools:protectPdf',
    'Sanitize PDF': 'tools:sanitizePdf',
    'Decrypt PDF': 'tools:decryptPdf',
    'Unlock PDF': 'tools:unlockPdf',
    'Flatten PDF': 'tools:flattenPdf',
    'Remove Metadata': 'tools:removeMetadata',
    'Change Permissions': 'tools:changePermissions',
    'Email to PDF': 'tools:emailToPdf',
    'Font to Outline': 'tools:fontToOutline',
    'Deskew PDF': 'tools:deskewPdf',
    'Digital Signature': 'tools:digitalSignPdf',
    'Validate Signature': 'tools:validateSignaturePdf',
    'Timestamp PDF': 'tools:timestampPdf',
    'Scanner Effect': 'tools:scannerEffect',
    'Adjust Colors': 'tools:adjustColors',
    'Markdown to PDF': 'tools:markdownToPdf',
    'PDF Booklet': 'tools:pdfBooklet',
    'Word to PDF': 'tools:wordToPdf',
    'Excel to PDF': 'tools:excelToPdf',
    'PowerPoint to PDF': 'tools:powerpointToPdf',
    'XPS to PDF': 'tools:xpsToPdf',
    'MOBI to PDF': 'tools:mobiToPdf',
    'EPUB to PDF': 'tools:epubToPdf',
    'FB2 to PDF': 'tools:fb2ToPdf',
    'CBZ to PDF': 'tools:cbzToPdf',
    'WPD to PDF': 'tools:wpdToPdf',
    'WPS to PDF': 'tools:wpsToPdf',
    'XML to PDF': 'tools:xmlToPdf',
    'Pages to PDF': 'tools:pagesToPdf',
    'ODG to PDF': 'tools:odgToPdf',
    'ODS to PDF': 'tools:odsToPdf',
    'ODP to PDF': 'tools:odpToPdf',
    'PUB to PDF': 'tools:pubToPdf',
    'VSD to PDF': 'tools:vsdToPdf',
    'PSD to PDF': 'tools:psdToPdf',
    'ODT to PDF': 'tools:odtToPdf',
    'CSV to PDF': 'tools:csvToPdf',
    'RTF to PDF': 'tools:rtfToPdf',
    'PDF to SVG': 'tools:pdfToSvg',
    'PDF to CSV': 'tools:pdfToCsv',
    'PDF to Excel': 'tools:pdfToExcel',
    'PDF to Text': 'tools:pdfToText',
    'Extract Tables': 'tools:extractTables',
    'PDF to Word': 'tools:pdfToWord',
    'Extract Images': 'tools:extractImages',
    'PDF to Markdown': 'tools:pdfToMarkdown',
    'Prepare PDF for AI': 'tools:preparePdfForAi',
    'PDF OCG': 'tools:pdfOcg',
    'PDF to PDF/A': 'tools:pdfToPdfa',
    'Rasterize PDF': 'tools:rasterizePdf',
    'Auto-Redact PDF': 'tools:autoRedact',
    'Remove Embedded Images': 'tools:removeImages',
    'Security & JS Inspector': 'tools:securityAudit',
    'Auto-Rename PDF': 'tools:autoRename',
    'Extract Scanned Photos': 'tools:extractScannedPhotos',
  };

  function getToolId(tool: { id?: string; href?: string }): string {
    if (tool.id) return tool.id;
    if (tool.href) {
      const match = tool.href.match(/\/([^/]+)\.html$/);
      return match ? match[1] : tool.href;
    }
    return 'unknown';
  }

  // Track recent usage when quick-launch workbench pills are clicked
  document
    .querySelectorAll<HTMLAnchorElement>('#quick-launch-pills a[data-quick-tool]')
    .forEach((pill) => {
      pill.addEventListener('click', () => {
        const toolId = pill.dataset.quickTool;
        if (toolId) recordRecentToolId(toolId);
      });
    });

  // Homepage-only tool grid rendering (not used on individual tool pages)
  const pinnedRecentSection = document.getElementById('pinned-recent-section');

  if (dom.toolGrid) {
    dom.toolGrid.textContent = '';

    let collapsedCategories: string[] = [];
    try {
      const stored = getStoredItem('collapsedCategories');
      if (stored) collapsedCategories = JSON.parse(stored);
    } catch {
      removeStoredItem('collapsedCategories');
    }

    const saveCollapsedCategories = (): void => {
      setStoredItem('collapsedCategories', JSON.stringify(collapsedCategories));
    };

    const filteredCategories = categories
      .map((category) => ({
        ...category,
        tools: category.tools.filter((tool) => !isToolDisabled(tool.id)),
      }))
      .filter((category) => category.tools.length > 0);

    // Build deduplicated canonical catalog (prefer functional category accents over 'Popular Tools')
    const toolCatalog = new Map<string, CatalogTool>();
    filteredCategories.forEach((category) => {
      const accent = CATEGORY_ACCENTS[category.name] ?? 'indigo';
      category.tools.forEach((tool) => {
        const toolId = getToolId(tool);
        const existing = toolCatalog.get(toolId);
        if (!existing || existing.categoryName === 'Popular Tools') {
          toolCatalog.set(toolId, {
            tool,
            categoryName: category.name,
            accent,
          });
        }
      });
    });

    const getTranslatedToolName = (tool: ToolItem): string => {
      const toolKey = toolTranslationKeys[tool.name];
      if (!toolKey) return tool.name;
      const translated = t(`${toolKey}.name`);
      return translated && translated !== `${toolKey}.name`
        ? translated
        : tool.name;
    };

    const getTranslatedToolSubtitle = (tool: ToolItem): string => {
      if (!tool.subtitle) return '';
      const toolKey = toolTranslationKeys[tool.name];
      if (!toolKey) return tool.subtitle;
      const translated = t(`${toolKey}.subtitle`);
      return translated && translated !== `${toolKey}.subtitle`
        ? translated
        : tool.subtitle;
    };

    const getTranslatedCategoryName = (categoryName: string): string => {
      const categoryKey = categoryTranslationKeys[categoryName];
      if (!categoryKey) return categoryName;
      const translated = t(categoryKey);
      return translated && translated !== categoryKey ? translated : categoryName;
    };

    let favorites = readStoredToolIds(FAVORITES_STORAGE_KEY).filter((id) =>
      toolCatalog.has(id)
    );
    let recentTools = readStoredToolIds(RECENT_STORAGE_KEY).filter((id) =>
      toolCatalog.has(id)
    );
    let activeFilter = 'all';

    const searchBar = document.getElementById(
      'search-bar'
    ) as HTMLInputElement | null;
    const searchClearBtn = document.getElementById(
      'search-clear-btn'
    ) as HTMLButtonElement | null;
    const searchCountBadge = document.getElementById('search-count');
    const categoryFiltersContainer =
      document.getElementById('category-filters');

    const syncFavoriteCardsInDom = (): void => {
      const favSet = new Set(favorites);
      document.querySelectorAll<HTMLElement>('.tool-card').forEach((card) => {
        const id = card.dataset.toolId;
        if (!id) return;
        const isFav = favSet.has(id);
        card.classList.toggle('is-favorite', isFav);
        const btn = card.querySelector<HTMLButtonElement>('.tool-favorite-btn');
        if (btn) {
          btn.setAttribute('aria-pressed', String(isFav));
          btn.title = isFav ? 'Remove from favorites' : 'Pin to favorites';
          btn.setAttribute(
            'aria-label',
            isFav ? 'Remove from favorites' : 'Pin to favorites'
          );
        }
      });

      const favCountEl = document.getElementById('fav-pill-count');
      if (favCountEl) {
        favCountEl.textContent = String(favorites.length);
        favCountEl.classList.toggle('hidden', favorites.length === 0);
      }

      const recentCountEl = document.getElementById('recent-pill-count');
      if (recentCountEl) {
        recentCountEl.textContent = String(recentTools.length);
        recentCountEl.classList.toggle('hidden', recentTools.length === 0);
      }
    };

    const createToolCard = (
      tool: ToolItem,
      accentOverride?: CategoryAccent
    ): HTMLElement => {
      const toolId = getToolId(tool);
      const canonical = toolCatalog.get(toolId);
      const accent = accentOverride ?? canonical?.accent ?? 'indigo';
      const isFav = favorites.includes(toolId);

      const card = document.createElement('div');
      card.className = `tool-card${isFav ? ' is-favorite' : ''}`;
      card.dataset.toolId = toolId;
      card.dataset.accent = accent;

      const link = document.createElement('a');
      link.href = tool.href || '#';
      link.className = 'tool-card-link';
      link.addEventListener('click', () => {
        recordRecentToolId(toolId);
      });

      const iconWrap = document.createElement('div');
      iconWrap.className = 'tool-card-icon-wrap';
      iconWrap.dataset.accent = accent;

      const icon = document.createElement('i');
      if (tool.icon.startsWith('ph-')) {
        icon.className = `ph ${tool.icon} tool-card-icon`;
      } else {
        icon.className = 'tool-card-icon';
        icon.setAttribute('data-lucide', tool.icon);
      }
      iconWrap.appendChild(icon);

      const body = document.createElement('div');
      body.className = 'tool-card-body';

      const toolName = document.createElement('h3');
      toolName.className = 'tool-card-title';
      toolName.textContent = getTranslatedToolName(tool);
      body.appendChild(toolName);

      const subtitleText = getTranslatedToolSubtitle(tool);
      if (subtitleText) {
        const toolSubtitle = document.createElement('p');
        toolSubtitle.className = 'tool-card-desc';
        toolSubtitle.textContent = subtitleText;
        body.appendChild(toolSubtitle);
      }

      link.append(iconWrap, body);

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'tool-favorite-btn';
      favBtn.setAttribute('aria-pressed', String(isFav));
      favBtn.title = isFav ? 'Remove from favorites' : 'Pin to favorites';
      favBtn.setAttribute(
        'aria-label',
        isFav ? 'Remove from favorites' : 'Pin to favorites'
      );

      const starIcon = document.createElement('i');
      starIcon.setAttribute('data-lucide', 'star');
      starIcon.className = 'w-3.5 h-3.5';
      favBtn.appendChild(starIcon);

      favBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFavorite(toolId);
      });

      card.append(link, favBtn);
      return card;
    };

    const createEmptyState = (
      iconName: string,
      title: string,
      subtitle: string,
      actionLabel?: string,
      onAction?: () => void
    ): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'workbench-empty-state col-span-full';

      const iconWrap = document.createElement('div');
      iconWrap.className = 'workbench-empty-icon';
      const icon = document.createElement('i');
      icon.setAttribute('data-lucide', iconName);
      icon.className = 'w-6 h-6';
      iconWrap.appendChild(icon);

      const heading = document.createElement('h3');
      heading.className = 'text-base font-semibold text-white mt-3';
      heading.textContent = title;

      const desc = document.createElement('p');
      desc.className = 'text-sm text-gray-400 mt-1 max-w-md';
      desc.textContent = subtitle;

      box.append(iconWrap, heading, desc);

      if (actionLabel && onAction) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          'mt-4 px-4 py-1.5 rounded-full text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors';
        btn.textContent = actionLabel;
        btn.addEventListener('click', onAction);
        box.appendChild(btn);
      }

      return box;
    };

    const renderPinnedAndRecentShelf = (): void => {
      if (!pinnedRecentSection) return;
      pinnedRecentSection.textContent = '';

      const favItems = favorites
        .map((id) => toolCatalog.get(id))
        .filter((item): item is CatalogTool => Boolean(item));
      const recentItems = recentTools
        .map((id) => toolCatalog.get(id))
        .filter((item): item is CatalogTool => Boolean(item));

      if (favItems.length === 0 && recentItems.length === 0) {
        pinnedRecentSection.classList.add('hidden');
        return;
      }

      const buildShelfBlock = (
        label: string,
        iconName: string,
        items: CatalogTool[],
        onClear?: () => void
      ): HTMLElement => {
        const section = document.createElement('div');
        section.className = 'workbench-shelf';

        const header = document.createElement('div');
        header.className = 'flex items-center justify-between mb-3';

        const left = document.createElement('div');
        left.className = 'flex items-center gap-2';

        const icon = document.createElement('i');
        icon.setAttribute('data-lucide', iconName);
        icon.className = 'w-4 h-4 text-indigo-400';

        const title = document.createElement('h3');
        title.className = 'text-sm font-semibold text-white';
        title.textContent = label;

        const count = document.createElement('span');
        count.className = 'shelf-count-pill';
        count.textContent = String(items.length);

        left.append(icon, title, count);
        header.appendChild(left);

        if (onClear) {
          const clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className =
            'text-xs text-gray-400 hover:text-white transition-colors';
          clearBtn.textContent = 'Clear';
          clearBtn.addEventListener('click', onClear);
          header.appendChild(clearBtn);
        }

        const grid = document.createElement('div');
        grid.className =
          'category-tools grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 md:gap-4';
        items.forEach((item) => {
          grid.appendChild(createToolCard(item.tool, item.accent));
        });

        section.append(header, grid);
        return section;
      };

      if (favItems.length > 0) {
        pinnedRecentSection.appendChild(
          buildShelfBlock('Favorites', 'star', favItems)
        );
      }

      if (recentItems.length > 0) {
        pinnedRecentSection.appendChild(
          buildShelfBlock('Recently Used', 'clock', recentItems, () => {
            recentTools = [];
            writeStoredToolIds(RECENT_STORAGE_KEY, []);
            syncFavoriteCardsInDom();
            renderPinnedAndRecentShelf();
            updateGridDisplay();
          })
        );
      }
    };

    const toggleFavorite = (toolId: string): void => {
      if (favorites.includes(toolId)) {
        favorites = favorites.filter((id) => id !== toolId);
      } else {
        favorites = [toolId, ...favorites];
      }
      writeStoredToolIds(FAVORITES_STORAGE_KEY, favorites);
      syncFavoriteCardsInDom();
      renderPinnedAndRecentShelf();
      if (activeFilter === 'favorites') {
        updateGridDisplay();
      } else {
        createIcons({ icons });
        rewriteLinks();
      }
    };

    // Build category groups in #tool-grid
    filteredCategories.forEach((category) => {
      const categoryGroup = document.createElement('div');
      categoryGroup.className = 'category-group col-span-full';
      categoryGroup.dataset.categoryName = category.name;

      const header = document.createElement('button');
      header.className = 'category-header';
      header.type = 'button';

      const titleWrap = document.createElement('span');
      titleWrap.className = 'flex items-center gap-2.5';

      const dot = document.createElement('span');
      dot.className = 'category-accent-dot';
      dot.dataset.accent = CATEGORY_ACCENTS[category.name] ?? 'indigo';

      const title = document.createElement('span');
      title.textContent = getTranslatedCategoryName(category.name);

      const countBadge = document.createElement('span');
      countBadge.className = 'category-count-pill';
      countBadge.textContent = String(category.tools.length);

      titleWrap.append(dot, title, countBadge);

      const chevron = document.createElement('i');
      chevron.setAttribute('data-lucide', 'chevron-down');
      chevron.className =
        'category-chevron w-4 h-4 text-gray-400 transition-transform duration-300';

      header.append(titleWrap, chevron);

      const toolsContainer = document.createElement('div');
      toolsContainer.className =
        'category-tools grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 md:gap-4';

      const isCollapsed = collapsedCategories.includes(category.name);
      if (isCollapsed) {
        categoryGroup.classList.add('collapsed');
        toolsContainer.style.maxHeight = '0px';
      }

      toolsContainer.addEventListener('transitionend', (e) => {
        if ((e as TransitionEvent).propertyName !== 'max-height') return;
        if (!categoryGroup.classList.contains('collapsed')) {
          toolsContainer.style.maxHeight = 'none';
          toolsContainer.style.overflow = 'visible';
        }
      });

      header.addEventListener('click', () => {
        const collapsed = categoryGroup.classList.toggle('collapsed');
        if (collapsed) {
          toolsContainer.style.maxHeight = toolsContainer.scrollHeight + 'px';
          toolsContainer.style.overflow = 'hidden';
          requestAnimationFrame(() => {
            toolsContainer.style.maxHeight = '0px';
          });
          if (!collapsedCategories.includes(category.name)) {
            collapsedCategories.push(category.name);
          }
        } else {
          toolsContainer.style.overflow = 'hidden';
          toolsContainer.style.maxHeight = toolsContainer.scrollHeight + 'px';
          collapsedCategories = collapsedCategories.filter(
            (n) => n !== category.name
          );
        }
        saveCollapsedCategories();
      });

      category.tools.forEach((tool) => {
        const canonicalAccent =
          category.name === 'Popular Tools'
            ? undefined
            : (CATEGORY_ACCENTS[category.name] ?? 'indigo');
        toolsContainer.appendChild(createToolCard(tool, canonicalAccent));
      });

      categoryGroup.append(header, toolsContainer);
      dom.toolGrid.appendChild(categoryGroup);

      if (!isCollapsed) {
        toolsContainer.style.maxHeight = 'none';
        toolsContainer.style.overflow = 'visible';
      }
    });

    const categoryGroups = Array.from(
      dom.toolGrid.querySelectorAll<HTMLElement>('.category-group')
    );

    const searchResultsContainer = document.createElement('div');
    searchResultsContainer.id = 'search-results';
    searchResultsContainer.className =
      'hidden category-tools grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 md:gap-4 col-span-full';
    dom.toolGrid.insertBefore(searchResultsContainer, dom.toolGrid.firstChild);

    const filteredViewContainer = document.createElement('div');
    filteredViewContainer.id = 'filtered-view';
    filteredViewContainer.className =
      'hidden category-tools grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 md:gap-4 col-span-full';
    dom.toolGrid.insertBefore(
      filteredViewContainer,
      searchResultsContainer.nextSibling
    );

    // Build horizontal Category Filter Pills
    const buildFilterPills = (): void => {
      if (!categoryFiltersContainer) return;
      categoryFiltersContainer.textContent = '';

      const makePill = (
        filterKey: string,
        label: string,
        options?: {
          iconName?: string;
          accent?: CategoryAccent;
          countId?: string;
          initialCount?: number;
        }
      ): HTMLButtonElement => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `filter-pill${activeFilter === filterKey ? ' active' : ''}`;
        btn.dataset.filter = filterKey;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(activeFilter === filterKey));

        if (options?.iconName) {
          const icon = document.createElement('i');
          icon.setAttribute('data-lucide', options.iconName);
          icon.className = 'w-3.5 h-3.5 flex-shrink-0';
          btn.appendChild(icon);
        } else if (options?.accent) {
          const dot = document.createElement('span');
          dot.className = 'category-accent-dot';
          dot.dataset.accent = options.accent;
          btn.appendChild(dot);
        }

        const span = document.createElement('span');
        span.textContent = label;
        btn.appendChild(span);

        if (options?.countId !== undefined) {
          const badge = document.createElement('span');
          badge.id = options.countId;
          badge.className = `filter-pill-count${
            (options.initialCount ?? 0) === 0 ? ' hidden' : ''
          }`;
          badge.textContent = String(options.initialCount ?? 0);
          btn.appendChild(badge);
        }

        btn.addEventListener('click', () => {
          activeFilter = filterKey;
          if (searchBar && searchBar.value) {
            searchBar.value = '';
          }
          categoryFiltersContainer
            .querySelectorAll<HTMLButtonElement>('.filter-pill')
            .forEach((pill) => {
              const isActive = pill.dataset.filter === activeFilter;
              pill.classList.toggle('active', isActive);
              pill.setAttribute('aria-selected', String(isActive));
            });
          updateGridDisplay();
        });

        return btn;
      };

      categoryFiltersContainer.appendChild(
        makePill('all', t('nav.allTools') !== 'nav.allTools' ? t('nav.allTools') : 'All Tools', {
          iconName: 'layout-grid',
        })
      );
      categoryFiltersContainer.appendChild(
        makePill('favorites', 'Favorites', {
          iconName: 'star',
          countId: 'fav-pill-count',
          initialCount: favorites.length,
        })
      );
      categoryFiltersContainer.appendChild(
        makePill('recent', 'Recent', {
          iconName: 'clock',
          countId: 'recent-pill-count',
          initialCount: recentTools.length,
        })
      );

      filteredCategories.forEach((category) => {
        categoryFiltersContainer.appendChild(
          makePill(
            category.name,
            getTranslatedCategoryName(category.name),
            {
              accent: CATEGORY_ACCENTS[category.name] ?? 'indigo',
            }
          )
        );
      });
    };

    const updateCountBadge = (text: string): void => {
      if (searchCountBadge) {
        searchCountBadge.textContent = text;
      }
    };

    const updateGridDisplay = (): void => {
      const searchTerm = searchBar ? searchBar.value.toLowerCase().trim() : '';

      if (searchClearBtn) {
        searchClearBtn.classList.toggle('hidden', searchTerm.length === 0);
      }

      if (searchTerm.length > 0) {
        pinnedRecentSection?.classList.add('hidden');
        filteredViewContainer.classList.add('hidden');
        filteredViewContainer.textContent = '';

        categoryGroups.forEach((group) => {
          group.style.display = 'none';
        });

        searchResultsContainer.textContent = '';
        searchResultsContainer.classList.remove('hidden');

        const matches: CatalogTool[] = [];
        toolCatalog.forEach((entry) => {
          const translatedName = getTranslatedToolName(entry.tool).toLowerCase();
          const englishName = entry.tool.name.toLowerCase();
          const translatedSub = getTranslatedToolSubtitle(
            entry.tool
          ).toLowerCase();
          const toolId = entry.tool.id.toLowerCase();

          if (
            translatedName.includes(searchTerm) ||
            englishName.includes(searchTerm) ||
            translatedSub.includes(searchTerm) ||
            toolId.includes(searchTerm)
          ) {
            matches.push(entry);
          }
        });

        if (matches.length === 0) {
          searchResultsContainer.appendChild(
            createEmptyState(
              'search-x',
              'No matching tools',
              `No PDF tools matched "${searchBar?.value.trim() || searchTerm}".`,
              'Clear search',
              () => {
                if (searchBar) {
                  searchBar.value = '';
                  searchBar.focus();
                }
                updateGridDisplay();
              }
            )
          );
        } else {
          matches.forEach((entry) => {
            searchResultsContainer.appendChild(
              createToolCard(entry.tool, entry.accent)
            );
          });
        }

        updateCountBadge(
          matches.length === 1 ? '1 match' : `${matches.length} matches`
        );
        createIcons({ icons });
        rewriteLinks();
        return;
      }

      searchResultsContainer.classList.add('hidden');
      searchResultsContainer.textContent = '';

      if (activeFilter === 'all') {
        filteredViewContainer.classList.add('hidden');
        filteredViewContainer.textContent = '';

        if (pinnedRecentSection) {
          const hasShelf = favorites.length > 0 || recentTools.length > 0;
          pinnedRecentSection.classList.toggle('hidden', !hasShelf);
        }

        categoryGroups.forEach((group) => {
          group.style.display = '';
          const toolsContainer =
            group.querySelector<HTMLElement>('.category-tools');
          if (toolsContainer) {
            if (group.classList.contains('collapsed')) {
              toolsContainer.style.maxHeight = '0px';
            } else {
              toolsContainer.style.maxHeight = 'none';
              toolsContainer.style.overflow = 'visible';
            }
          }
        });

        updateCountBadge(`${toolCatalog.size} tools`);
      } else if (activeFilter === 'favorites') {
        pinnedRecentSection?.classList.add('hidden');
        categoryGroups.forEach((group) => {
          group.style.display = 'none';
        });

        filteredViewContainer.textContent = '';
        filteredViewContainer.classList.remove('hidden');

        const favItems = favorites
          .map((id) => toolCatalog.get(id))
          .filter((item): item is CatalogTool => Boolean(item));

        if (favItems.length === 0) {
          filteredViewContainer.appendChild(
            createEmptyState(
              'star',
              'No pinned favorites yet',
              'Hover any tool card and click the star icon to pin your most-used PDF tools here.'
            )
          );
        } else {
          favItems.forEach((item) => {
            filteredViewContainer.appendChild(
              createToolCard(item.tool, item.accent)
            );
          });
        }

        updateCountBadge(`${favItems.length} pinned`);
      } else if (activeFilter === 'recent') {
        pinnedRecentSection?.classList.add('hidden');
        categoryGroups.forEach((group) => {
          group.style.display = 'none';
        });

        filteredViewContainer.textContent = '';
        filteredViewContainer.classList.remove('hidden');

        const recentItems = recentTools
          .map((id) => toolCatalog.get(id))
          .filter((item): item is CatalogTool => Boolean(item));

        if (recentItems.length === 0) {
          filteredViewContainer.appendChild(
            createEmptyState(
              'clock',
              'No recent tools yet',
              'Tools you launch will appear here automatically for quick 1-click access.'
            )
          );
        } else {
          const toolbar = document.createElement('div');
          toolbar.className =
            'col-span-full flex items-center justify-between mb-1';
          const label = document.createElement('span');
          label.className = 'text-xs font-medium text-gray-400';
          label.textContent = 'Recently opened tools (most recent first)';
          const clearRecentBtn = document.createElement('button');
          clearRecentBtn.type = 'button';
          clearRecentBtn.className =
            'text-xs font-medium text-indigo-400 hover:text-indigo-300 transition-colors';
          clearRecentBtn.textContent = 'Clear history';
          clearRecentBtn.addEventListener('click', () => {
            recentTools = [];
            writeStoredToolIds(RECENT_STORAGE_KEY, []);
            syncFavoriteCardsInDom();
            renderPinnedAndRecentShelf();
            updateGridDisplay();
          });
          toolbar.append(label, clearRecentBtn);
          filteredViewContainer.appendChild(toolbar);

          recentItems.forEach((item) => {
            filteredViewContainer.appendChild(
              createToolCard(item.tool, item.accent)
            );
          });
        }

        updateCountBadge(`${recentItems.length} recent`);
      } else {
        pinnedRecentSection?.classList.add('hidden');
        filteredViewContainer.classList.add('hidden');
        filteredViewContainer.textContent = '';

        let matchedCount = 0;
        categoryGroups.forEach((group) => {
          const isMatch = group.dataset.categoryName === activeFilter;
          group.style.display = isMatch ? '' : 'none';
          if (isMatch) {
            const toolsContainer =
              group.querySelector<HTMLElement>('.category-tools');
            if (toolsContainer) {
              toolsContainer.style.maxHeight = 'none';
              toolsContainer.style.overflow = 'visible';
              matchedCount = toolsContainer.querySelectorAll('.tool-card').length;
            }
          }
        });

        updateCountBadge(`${matchedCount} tools`);
      }

      createIcons({ icons });
      rewriteLinks();
    };

    buildFilterPills();
    renderPinnedAndRecentShelf();
    updateGridDisplay();

    if (searchBar) {
      searchBar.addEventListener('input', updateGridDisplay);
      searchBar.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (searchBar.value.length > 0) {
            e.preventDefault();
            searchBar.value = '';
            updateGridDisplay();
          } else {
            searchBar.blur();
          }
        }
      });
    }

    searchClearBtn?.addEventListener('click', () => {
      if (searchBar) {
        searchBar.value = '';
        searchBar.focus();
      }
      updateGridDisplay();
    });

    window.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      const isMac = navigator.userAgent.toUpperCase().includes('MAC');
      const isCtrlK = e.ctrlKey && key === 'k';
      const isCmdK = isMac && e.metaKey && key === 'k';

      if ((isCtrlK || isCmdK) && searchBar) {
        e.preventDefault();
        searchBar.focus();
        searchBar.select();
      }
    });
  }

  if (dom.backToGridBtn) {
    dom.backToGridBtn.addEventListener('click', () => switchView('grid'));
  }

  if (dom.alertOkBtn) {
    dom.alertOkBtn.addEventListener('click', hideAlert);
  }

  const faqAccordion = document.getElementById('faq-accordion');
  if (faqAccordion) {
    faqAccordion.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const questionButton = target?.closest('.faq-question');
      if (!questionButton) return;

      const faqItem = questionButton.parentElement;
      const answer = faqItem?.querySelector('.faq-answer') as HTMLElement | null;
      if (!faqItem || !answer) return;

      faqItem.classList.toggle('open');

      if (faqItem.classList.contains('open')) {
        answer.style.maxHeight = answer.scrollHeight + 'px';
      } else {
        answer.style.maxHeight = '0px';
      }
    });
  }

  createIcons({ icons });

  // Initialize Shortcuts System
  ShortcutsManager.init();

  // Tab switching for settings modal
  const shortcutsTabBtn = document.getElementById('shortcuts-tab-btn');
  const preferencesTabBtn = document.getElementById('preferences-tab-btn');
  const shortcutsTabContent = document.getElementById('shortcuts-tab-content');
  const preferencesTabContent = document.getElementById(
    'preferences-tab-content'
  );
  const shortcutsTabFooter = document.getElementById('shortcuts-tab-footer');
  const preferencesTabFooter = document.getElementById(
    'preferences-tab-footer'
  );
  const resetShortcutsBtn = document.getElementById('reset-shortcuts-btn');

  const activateSettingsTab = (tab: 'shortcuts' | 'preferences'): void => {
    if (!shortcutsTabBtn || !preferencesTabBtn) return;

    if (tab === 'shortcuts') {
      shortcutsTabBtn.classList.add('bg-indigo-600', 'text-white');
      shortcutsTabBtn.classList.remove('text-gray-300');
      preferencesTabBtn.classList.remove('bg-indigo-600', 'text-white');
      preferencesTabBtn.classList.add('text-gray-300');
      shortcutsTabContent?.classList.remove('hidden');
      preferencesTabContent?.classList.add('hidden');
      shortcutsTabFooter?.classList.remove('hidden');
      preferencesTabFooter?.classList.add('hidden');
      resetShortcutsBtn?.classList.remove('hidden');
    } else {
      preferencesTabBtn.classList.add('bg-indigo-600', 'text-white');
      preferencesTabBtn.classList.remove('text-gray-300');
      shortcutsTabBtn.classList.remove('bg-indigo-600', 'text-white');
      shortcutsTabBtn.classList.add('text-gray-300');
      preferencesTabContent?.classList.remove('hidden');
      shortcutsTabContent?.classList.add('hidden');
      preferencesTabFooter?.classList.remove('hidden');
      shortcutsTabFooter?.classList.add('hidden');
      resetShortcutsBtn?.classList.add('hidden');
    }
  };

  if (shortcutsTabBtn && preferencesTabBtn) {
    shortcutsTabBtn.addEventListener('click', () =>
      activateSettingsTab('shortcuts')
    );
    preferencesTabBtn.addEventListener('click', () =>
      activateSettingsTab('preferences')
    );
  }

  // Full-width toggle functionality
  const fullWidthToggle = document.getElementById(
    'full-width-toggle'
  ) as HTMLInputElement | null;
  const toolInterface = document.getElementById('tool-interface');

  const applyFullWidthMode = (enabled: boolean): void => {
    if (toolInterface) {
      if (enabled) {
        toolInterface.classList.remove('max-w-4xl');
      } else {
        toolInterface.classList.add('max-w-4xl');
      }
    }

    const pageUploaders = document.querySelectorAll(
      '#tool-uploader, #signature-editor'
    );
    pageUploaders.forEach((uploader) => {
      if (enabled) {
        uploader.classList.remove('max-w-2xl', 'max-w-5xl');
      } else {
        if (
          !uploader.classList.contains('max-w-2xl') &&
          !uploader.classList.contains('max-w-5xl')
        ) {
          uploader.classList.add('max-w-2xl');
        }
      }
    });
  };

  const savedFullWidth = getStoredItem('fullWidthMode') !== 'false';
  if (fullWidthToggle) {
    fullWidthToggle.checked = savedFullWidth;
    applyFullWidthMode(savedFullWidth);
  }

  if (fullWidthToggle) {
    fullWidthToggle.addEventListener('change', (e) => {
      const enabled = (e.target as HTMLInputElement).checked;
      setStoredItem('fullWidthMode', enabled.toString());
      applyFullWidthMode(enabled);
    });
  }

  const compactModeToggle = document.getElementById(
    'compact-mode-toggle'
  ) as HTMLInputElement | null;

  const applyCompactMode = (enabled: boolean): void => {
    if (dom.toolGrid) {
      dom.toolGrid.classList.toggle('compact-mode', enabled);
      dom.toolGrid
        .querySelectorAll('.category-group:not(.collapsed) .category-tools')
        .forEach((container) => {
          (container as HTMLElement).style.maxHeight = 'none';
        });
    }
    if (pinnedRecentSection) {
      pinnedRecentSection.classList.toggle('compact-mode', enabled);
    }
  };

  const savedCompactMode = getStoredItem('compactMode') === 'true';
  if (compactModeToggle) {
    compactModeToggle.checked = savedCompactMode;
  }
  applyCompactMode(savedCompactMode);

  if (compactModeToggle) {
    compactModeToggle.addEventListener('change', (e) => {
      const enabled = (e.target as HTMLInputElement).checked;
      setStoredItem('compactMode', enabled.toString());
      applyCompactMode(enabled);
    });
  }

  const openSettingsModal = (tab: 'shortcuts' | 'preferences'): void => {
    if (!dom.shortcutsModal) return;
    if (tab === 'shortcuts') {
      renderShortcutsList();
    }
    activateSettingsTab(tab);
    dom.shortcutsModal.classList.remove('hidden');
    createIcons({ icons });
  };

  // Search-bar shortcuts button
  if (dom.openShortcutsBtn) {
    dom.openShortcutsBtn.addEventListener('click', () => {
      openSettingsModal('shortcuts');
    });
  }

  // Navbar settings gear button
  const navSettingsBtn = document.getElementById('nav-settings-btn');
  if (navSettingsBtn) {
    navSettingsBtn.addEventListener('click', () => {
      if (dom.shortcutsModal) {
        openSettingsModal('preferences');
      } else {
        const homeHref =
          document
            .querySelector<HTMLAnchorElement>('#nav-brand a')
            ?.getAttribute('href') || 'index.html';
        const separator = homeHref.includes('?') ? '&' : '?';
        window.location.href = `${homeHref}${separator}settings=preferences`;
      }
    });
  }

  // Auto-open settings modal if navigated from a tool subpage
  const urlParams = new URLSearchParams(window.location.search);
  const requestedSettings = urlParams.get('settings');
  if (
    dom.shortcutsModal &&
    (requestedSettings === 'preferences' || requestedSettings === 'shortcuts')
  ) {
    openSettingsModal(requestedSettings);
    urlParams.delete('settings');
    const cleanQuery = urlParams.toString();
    const cleanUrl =
      window.location.pathname +
      (cleanQuery ? `?${cleanQuery}` : '') +
      window.location.hash;
    window.history.replaceState({}, '', cleanUrl);
  }

  if (dom.closeShortcutsModalBtn) {
    dom.closeShortcutsModalBtn.addEventListener('click', () => {
      dom.shortcutsModal?.classList.add('hidden');
    });
  }

  // Close modal on outside click
  if (dom.shortcutsModal) {
    dom.shortcutsModal.addEventListener('click', (e) => {
      if (e.target === dom.shortcutsModal) {
        dom.shortcutsModal?.classList.add('hidden');
      }
    });
  }

  // Close settings modal on Escape (unless capturing shortcut input)
  window.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      dom.shortcutsModal &&
      !dom.shortcutsModal.classList.contains('hidden')
    ) {
      const active = document.activeElement;
      if (!active || !active.classList.contains('shortcut-input')) {
        dom.shortcutsModal.classList.add('hidden');
      }
    }
  });

  if (dom.resetShortcutsBtn) {
    dom.resetShortcutsBtn.addEventListener('click', async () => {
      const confirmed = await showWarningModal(
        t('settings.warnings.resetTitle'),
        t('settings.warnings.resetMessage'),
        true
      );

      if (confirmed) {
        ShortcutsManager.reset();
        renderShortcutsList();
      }
    });
  }

  if (dom.exportShortcutsBtn) {
    dom.exportShortcutsBtn.addEventListener('click', () => {
      ShortcutsManager.exportSettings();
    });
  }

  if (dom.importShortcutsBtn) {
    dom.importShortcutsBtn.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = async (loadEvent) => {
            const content = loadEvent.target?.result as string;
            if (ShortcutsManager.importSettings(content)) {
              renderShortcutsList();
              await showWarningModal(
                t('settings.warnings.importSuccessTitle'),
                t('settings.warnings.importSuccessMessage'),
                false
              );
            } else {
              await showWarningModal(
                t('settings.warnings.importFailTitle'),
                t('settings.warnings.importFailMessage'),
                false
              );
            }
          };
          reader.readAsText(file);
        }
      };
      input.click();
    });
  }

  if (dom.shortcutSearch) {
    dom.shortcutSearch.addEventListener('input', (e) => {
      const term = (e.target as HTMLInputElement).value.toLowerCase();
      if (!dom.shortcutsList) return;
      const sections = dom.shortcutsList.querySelectorAll('.category-section');

      sections.forEach((section) => {
        const items = section.querySelectorAll('.shortcut-item');
        let visibleCount = 0;

        items.forEach((item) => {
          const text = item.textContent?.toLowerCase() || '';
          if (text.includes(term)) {
            item.classList.remove('hidden');
            visibleCount++;
          } else {
            item.classList.add('hidden');
          }
        });

        if (visibleCount === 0) {
          section.classList.add('hidden');
        } else {
          section.classList.remove('hidden');
        }
      });
    });
  }

  const RESERVED_SHORTCUTS: Record<string, { mac?: string; windows?: string }> =
    {
      'mod+w': { mac: 'Closes tab', windows: 'Closes tab' },
      'mod+t': { mac: 'Opens new tab', windows: 'Opens new tab' },
      'mod+n': { mac: 'Opens new window', windows: 'Opens new window' },
      'mod+shift+n': {
        mac: 'Opens incognito window',
        windows: 'Opens incognito window',
      },
      'mod+q': { mac: 'Quits application (cannot be overridden)' },
      'mod+m': { mac: 'Minimizes window' },
      'mod+h': { mac: 'Hides window' },
      'mod+r': { mac: 'Reloads page', windows: 'Reloads page' },
      'mod+shift+r': { mac: 'Hard reloads page', windows: 'Hard reloads page' },
      'mod+l': { mac: 'Focuses address bar', windows: 'Focuses address bar' },
      'mod+d': { mac: 'Bookmarks page', windows: 'Bookmarks page' },
      'mod+shift+t': {
        mac: 'Reopens closed tab',
        windows: 'Reopens closed tab',
      },
      'mod+shift+w': { mac: 'Closes window', windows: 'Closes window' },
      'mod+tab': { mac: 'Switches tabs', windows: 'Switches apps' },
      'alt+f4': { windows: 'Closes window' },
      'ctrl+tab': { mac: 'Switches tabs', windows: 'Switches tabs' },
    };

  function getReservedShortcutWarning(
    combo: string,
    isMac: boolean
  ): string | null {
    const reserved = RESERVED_SHORTCUTS[combo];
    if (!reserved) return null;

    const description = isMac ? reserved.mac : reserved.windows;
    if (!description) return null;

    return description;
  }

  function showWarningModal(
    title: string,
    message: string,
    confirmMode: boolean = true
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (
        !dom.warningModal ||
        !dom.warningTitle ||
        !dom.warningMessage ||
        !dom.warningCancelBtn ||
        !dom.warningConfirmBtn
      ) {
        resolve(confirmMode ? confirm(message) : (alert(message), true));
        return;
      }

      dom.warningTitle.textContent = title;
      const sanitized = DOMPurify.sanitize(message, {
        ALLOWED_TAGS: ['strong', 'em', 'br', 'b', 'i'],
        ALLOWED_ATTR: [],
      });
      const parsed = new DOMParser().parseFromString(sanitized, 'text/html');
      dom.warningMessage.replaceChildren(...Array.from(parsed.body.childNodes));
      dom.warningModal.classList.remove('hidden');
      dom.warningModal.classList.add('flex');

      if (confirmMode) {
        dom.warningCancelBtn.style.display = '';
        dom.warningConfirmBtn.textContent = t('warning.proceed');
      } else {
        dom.warningCancelBtn.style.display = 'none';
        dom.warningConfirmBtn.textContent = t('alert.ok');
      }

      const handleConfirm = () => {
        cleanup();
        resolve(true);
      };

      const handleCancel = () => {
        cleanup();
        resolve(false);
      };

      const cleanup = () => {
        dom.warningModal?.classList.add('hidden');
        dom.warningModal?.classList.remove('flex');
        dom.warningConfirmBtn?.removeEventListener('click', handleConfirm);
        dom.warningCancelBtn?.removeEventListener('click', handleCancel);
      };

      dom.warningConfirmBtn.addEventListener('click', handleConfirm);
      dom.warningCancelBtn.addEventListener('click', handleCancel);

      dom.warningModal.addEventListener(
        'click',
        (e) => {
          if (e.target === dom.warningModal) {
            if (confirmMode) {
              handleCancel();
            } else {
              handleConfirm();
            }
          }
        },
        { once: true }
      );
    });
  }

  function renderShortcutsList() {
    if (!dom.shortcutsList) return;
    dom.shortcutsList.textContent = '';

    const allShortcuts = ShortcutsManager.getAllShortcuts();
    const isMac = navigator.userAgent.toUpperCase().includes('MAC');
    const shortcutCategories = categories
      .map((category) => ({
        ...category,
        tools: category.tools.filter((tool) => !isToolDisabled(tool.id)),
      }))
      .filter((category) => category.tools.length > 0);
    const allTools = shortcutCategories.flatMap((c) => c.tools);

    shortcutCategories.forEach((category) => {
      const section = document.createElement('div');
      section.className = 'category-section mb-6 last:mb-0';

      const header = document.createElement('h3');
      header.className =
        'text-gray-400 text-xs font-bold uppercase tracking-wider mb-3 pl-1';
      const categoryKey = categoryTranslationKeys[category.name];
      header.textContent = categoryKey ? t(categoryKey) : category.name;
      section.appendChild(header);

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'space-y-2';
      section.appendChild(itemsContainer);

      let hasTools = false;

      category.tools.forEach((tool) => {
        hasTools = true;
        const toolId = getToolId(tool);
        const currentShortcut = allShortcuts.get(toolId) || '';

        const item = document.createElement('div');
        item.className =
          'shortcut-item flex items-center justify-between p-3 bg-gray-900 rounded-lg border border-gray-700 hover:border-gray-600 transition-colors';

        const left = document.createElement('div');
        left.className = 'flex items-center gap-3';

        const icon = document.createElement('i');
        if (tool.icon.startsWith('ph-')) {
          icon.className = `ph ${tool.icon} w-5 h-5 text-indigo-400`;
        } else {
          icon.className = 'w-5 h-5 text-indigo-400';
          icon.setAttribute('data-lucide', tool.icon);
        }

        const name = document.createElement('span');
        name.className = 'text-gray-200 font-medium';
        const toolKey = toolTranslationKeys[tool.name];
        name.textContent = toolKey ? t(`${toolKey}.name`) : tool.name;

        left.append(icon, name);

        const right = document.createElement('div');
        right.className = 'relative';

        const input = document.createElement('input');
        input.type = 'text';
        input.className =
          'shortcut-input w-32 bg-gray-800 border border-gray-600 text-white text-center text-sm rounded px-2 py-1 focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none transition-all';
        input.placeholder = t('settings.clickToSet');
        input.value = formatShortcutDisplay(currentShortcut, isMac);
        input.readOnly = true;

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className =
          'absolute -right-2 -top-2 bg-gray-700 hover:bg-red-600 text-white rounded-full p-0.5 hidden group-hover:block shadow-sm';
        const clearIcon = document.createElement('i');
        clearIcon.setAttribute('data-lucide', 'x');
        clearIcon.className = 'w-3 h-3';
        clearBtn.appendChild(clearIcon);
        if (currentShortcut) {
          right.classList.add('group');
        }

        clearBtn.onclick = (e) => {
          e.stopPropagation();
          ShortcutsManager.setShortcut(toolId, '');
          renderShortcutsList();
        };

        input.onkeydown = async (e) => {
          e.preventDefault();
          e.stopPropagation();

          if (e.key === 'Backspace' || e.key === 'Delete') {
            ShortcutsManager.setShortcut(toolId, '');
            renderShortcutsList();
            return;
          }

          const keys: string[] = [];
          if (isMac) {
            if (e.metaKey) keys.push('mod');
            if (e.ctrlKey) keys.push('ctrl');
          } else {
            if (e.ctrlKey || e.metaKey) keys.push('mod');
          }
          if (e.altKey) keys.push('alt');
          if (e.shiftKey) keys.push('shift');

          let key = e.key.toLowerCase();

          if (e.altKey && e.code) {
            if (e.code.startsWith('Key')) {
              key = e.code.slice(3).toLowerCase();
            } else if (e.code.startsWith('Digit')) {
              key = e.code.slice(5);
            }
          }

          const isModifier = ['control', 'shift', 'alt', 'meta'].includes(key);
          const isDeadKey = key === 'dead' || key.startsWith('dead');

          if (isDeadKey) {
            input.value = formatShortcutDisplay(
              ShortcutsManager.getShortcut(toolId) || '',
              isMac
            );
            return;
          }

          if (!isModifier) {
            keys.push(key);
          }

          const combo = keys.join('+');

          input.value = formatShortcutDisplay(combo, isMac);

          if (!isModifier) {
            const existingToolId = ShortcutsManager.findToolByShortcut(combo);

            if (existingToolId && existingToolId !== toolId) {
              const existingTool = allTools.find(
                (tItem) => getToolId(tItem) === existingToolId
              );
              const existingToolName = existingTool?.name || existingToolId;
              const displayCombo = formatShortcutDisplay(combo, isMac);

              const existingToolKey = existingTool
                ? toolTranslationKeys[existingTool.name]
                : null;
              const translatedToolName = existingToolKey
                ? t(`${existingToolKey}.name`)
                : existingToolName;

              await showWarningModal(
                t('settings.warnings.alreadyInUse'),
                `<strong>${escapeHtml(displayCombo)}</strong> ${escapeHtml(t('settings.warnings.assignedTo'))}<br><br>` +
                  `<em>"${escapeHtml(translatedToolName)}"</em><br><br>` +
                  escapeHtml(t('settings.warnings.chooseDifferent')),
                false
              );

              input.value = formatShortcutDisplay(
                ShortcutsManager.getShortcut(toolId) || '',
                isMac
              );
              input.classList.remove('border-indigo-500', 'text-indigo-400');
              input.blur();
              return;
            }

            const reservedWarning = getReservedShortcutWarning(combo, isMac);
            if (reservedWarning) {
              const displayCombo = formatShortcutDisplay(combo, isMac);
              const shouldProceed = await showWarningModal(
                t('settings.warnings.reserved'),
                `<strong>${escapeHtml(displayCombo)}</strong> ${escapeHtml(t('settings.warnings.commonlyUsed'))}<br><br>` +
                  `"<em>${escapeHtml(reservedWarning)}</em>"<br><br>` +
                  `${escapeHtml(t('settings.warnings.unreliable'))}<br><br>` +
                  escapeHtml(t('settings.warnings.useAnyway'))
              );

              if (!shouldProceed) {
                input.value = formatShortcutDisplay(
                  ShortcutsManager.getShortcut(toolId) || '',
                  isMac
                );
                input.classList.remove('border-indigo-500', 'text-indigo-400');
                input.blur();
                return;
              }
            }

            ShortcutsManager.setShortcut(toolId, combo);
            renderShortcutsList();
          }
        };

        input.onfocus = () => {
          input.value = t('settings.pressKeys');
          input.classList.add('border-indigo-500', 'text-indigo-400');
        };

        input.onblur = () => {
          input.value = formatShortcutDisplay(
            ShortcutsManager.getShortcut(toolId) || '',
            isMac
          );
          input.classList.remove('border-indigo-500', 'text-indigo-400');
        };

        right.append(input);
        if (currentShortcut) right.append(clearBtn);

        item.append(left, right);
        itemsContainer.appendChild(item);
      });

      if (hasTools) {
        dom.shortcutsList?.appendChild(section);
      }
    });

    createIcons({ icons });
  }

  const scrollToTopBtn = document.getElementById('scroll-to-top-btn');

  if (scrollToTopBtn) {
    let lastScrollY = window.scrollY;

    window.addEventListener('scroll', () => {
      const currentScrollY = window.scrollY;

      if (currentScrollY < lastScrollY && currentScrollY > 300) {
        scrollToTopBtn.classList.add('visible');
      } else {
        scrollToTopBtn.classList.remove('visible');
      }

      lastScrollY = currentScrollY;
    });

    scrollToTopBtn.addEventListener('click', () => {
      window.scrollTo({
        top: 0,
        behavior: 'instant',
      });
    });
  }

  // Rewrite links after all dynamic content is fully loaded
  rewriteLinks();
};

window.addEventListener('load', init);
