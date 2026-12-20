import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
let distDir = path.resolve(ROOT_DIR, 'dist');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dist' && args[i + 1]) {
    distDir = path.resolve(args[i + 1]);
    i++;
  }
}

if (!fs.existsSync(distDir)) {
  console.error(`[slim-dist] dist directory not found: ${distDir}`);
  process.exit(1);
}

// Keep viewer locales matching BentoPDF's supported languages + en-US/en-GB default fallbacks
const KEEP_VIEWER_LOCALES = new Set([
  'en-us',
  'en-gb',
  'en',
  'ar',
  'be',
  'da',
  'ru',
  'de',
  'es',
  'es-es',
  'fr',
  'id',
  'it',
  'nl',
  'pt',
  'pt-br',
  'pt-pt',
  'pl',
  'sv',
  'sv-se',
  'tr',
  'vi',
  'zh-cn',
  'zh-tw',
  'ko',
  'ja',
  'uk',
  'sk',
  'ca',
  'fa',
]);

let removedFiles = 0;
let savedBytes = 0;

function deleteFileIfExists(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (st.isFile()) {
      fs.unlinkSync(filePath);
      removedFiles++;
      savedBytes += st.size;
    }
  } catch {
    // Missing or already removed
  }
}

function deleteDirRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      deleteDirRecursive(full);
    } else if (entry.isFile()) {
      deleteFileIfExists(full);
    }
  }
  try {
    fs.rmdirSync(dirPath);
  } catch {
    // Ignore non-empty edge case
  }
}

function walkFiles(dir, onFile) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, onFile);
    } else if (entry.isFile()) {
      onFile(full, entry.name);
    }
  }
}

// 1. Remove source maps (.map) and unused Brotli sidecars (.br)
// Note: libreoffice-wasm/*.gz are required WASM runtime payloads and are preserved.
walkFiles(distDir, (full, name) => {
  if (name.endsWith('.map') || name.endsWith('.br')) {
    deleteFileIfExists(full);
  }
});

// 2. Remove duplicate dist/embedpdf/pdfium.wasm if Vite already emitted assets/pdfium-*.wasm
const assetsDir = path.join(distDir, 'assets');
const hasHashedPdfium =
  fs.existsSync(assetsDir) &&
  fs
    .readdirSync(assetsDir)
    .some((f) => /^pdfium-[^.]+\.wasm$/i.test(f));

if (hasHashedPdfium) {
  deleteDirRecursive(path.join(distDir, 'embedpdf'));
}

// 3. Remove unused OpenGraph / Twitter marketing preview PNGs
const imagesDir = path.join(distDir, 'images');
if (fs.existsSync(imagesDir)) {
  for (const name of fs.readdirSync(imagesDir)) {
    if (/^(og|twitter)-.+\.(png|jpg|jpeg|webp)$/i.test(name)) {
      deleteFileIfExists(path.join(imagesDir, name));
    }
  }
}

// 4. Prune obscure PDF.js viewer locales (~85 unused languages) while keeping English + supported UI locales
for (const viewerLocaleDir of [
  path.join(distDir, 'pdfjs-viewer', 'locale'),
  path.join(distDir, 'pdfjs-annotation-viewer', 'web', 'locale'),
]) {
  if (!fs.existsSync(viewerLocaleDir)) continue;
  for (const entry of fs.readdirSync(viewerLocaleDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!KEEP_VIEWER_LOCALES.has(entry.name.toLowerCase())) {
        deleteDirRecursive(path.join(viewerLocaleDir, entry.name));
      }
    }
  }
}

// 5. Strip legacy .woff / .ttf / .svg font fallbacks from @font-face blocks (CSS & JS-inlined CSS) that already provide .woff2
if (fs.existsSync(assetsDir)) {
  const redundantFontAssets = new Set();

  for (const file of fs.readdirSync(assetsDir)) {
    if (!file.endsWith('.css') && !file.endsWith('.js')) continue;
    const assetPath = path.join(assetsDir, file);
    const originalContent = fs.readFileSync(assetPath, 'utf-8');

    const updatedContent = originalContent.replace(
      /@font-face\{[^}\r\n]+\}/g,
      (block) => {
        if (!block.includes('.woff2') || !block.includes('font-family:')) {
          return block;
        }

        // Split out redundant fallback sources (keeping .woff2 only)
        const srcMatch = block.match(/src:([^;\}]+)/);
        if (!srcMatch) return block;

        const sources = srcMatch[1].split(',');
        const kept = [];
        for (const srcItem of sources) {
          if (srcItem.includes('.woff2')) {
            kept.push(srcItem);
          } else {
            const urlMatch = srcItem.match(
              /url\((?:['"])?([^)'"#?]+\.(?:woff|ttf|svg|eot))(?:[?#][^)'"]*)?(?:['"])?\)/i
            );
            if (urlMatch) {
              const assetBase = path.posix.basename(urlMatch[1]);
              redundantFontAssets.add(assetBase);
            }
          }
        }

        if (kept.length === 0 || kept.length === sources.length) return block;
        return block.replace(srcMatch[0], `src:${kept.join(',')}`);
      }
    );

    if (updatedContent !== originalContent) {
      fs.writeFileSync(assetPath, updatedContent, 'utf-8');
    }
  }

  for (const assetName of redundantFontAssets) {
    const candidate = path.join(assetsDir, assetName);
    // Double-check the asset isn't referenced outside stripped @font-face blocks
    let stillReferenced = false;
    for (const file of fs.readdirSync(assetsDir)) {
      if (file.endsWith('.css') || file.endsWith('.js')) {
        const content = fs.readFileSync(path.join(assetsDir, file), 'utf-8');
        if (content.includes(assetName)) {
          stillReferenced = true;
          break;
        }
      }
    }
    if (!stillReferenced) {
      for (const rootFile of fs.readdirSync(distDir)) {
        if (rootFile.endsWith('.html') || rootFile.endsWith('.webmanifest')) {
          const content = fs.readFileSync(path.join(distDir, rootFile), 'utf-8');
          if (content.includes(assetName)) {
            stillReferenced = true;
            break;
          }
        }
      }
    }
    if (!stillReferenced) {
      deleteFileIfExists(candidate);
    }
  }
}

const mbSaved = (savedBytes / (1024 * 1024)).toFixed(2);
console.log(
  `[slim-dist] Removed ${removedFiles} redundant files from ${distDir} (${mbSaved} MB freed).`
);
