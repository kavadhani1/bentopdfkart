<p align="center"><img src="public/images/favicon-no-bg.svg" width="80" alt="BentoPDFKart Logo"></p>
<h1 align="center">BentoPDFKart</h1>
<p align="center">
  A privacy-first, 100% client-side PDF toolkit and local Windows desktop fork of <a href="https://github.com/alam00000/bentopdf">BentoPDF</a>, licensed under <strong>AGPL-3.0-only</strong>.
</p>

---

## Overview

I created **BentoPDFKart** by forking [alam00000/bentopdf](https://github.com/alam00000/bentopdf) (built on a `v2.8.6` base with `v2.8.12` / `main` features and security patches merged) and adapting it for everyday local use. I started this project for two practical reasons: I wanted to process sensitive documents completely offline without uploading files to third-party servers, and I wanted to explore vibe-coding by turning a browser PDF suite into a self-contained Windows desktop app.

Every PDF operation runs locally in the browser using WebAssembly and client-side JavaScript. While I have not manually tested every single upstream tool end-to-end, I have verified core workflows and automated checks to keep the build stable and bug-free. Since this project is still evolving, I welcome issue reports, suggestions, and constructive reviews.

For a plain-English walkthrough of the custom additions from my perspective, see [ABOUT_MY_FORK.md](ABOUT_MY_FORK.md).

---

## Summary of My Additions & Modifications

### 1. New & Enhanced PDF Tools
- **Auto-Redact PDF** (`auto-redact.html`, `AutoRedactNode`) — Offline detection and redaction of email addresses, phone numbers, Social Security numbers, custom keywords, and regex patterns, supporting either permanent raster burn-in or vector overlays, plus Workflow Builder integration.
- **Auto-Rename PDF** (`auto-rename.html`) — Automatically renames batch PDFs using the largest heading text on Page 1, with filename sanitization, duplicate handling, and ZIP export.
- **Extract Scanned Photos** (`extract-scanned-photos.html`) — Automatically detects and crops individual photos or receipts from multi-item flatbed scans.
- **Remove Embedded Images** (`remove-images.html`, `RemoveImagesNode`) — Strips embedded raster images while preserving searchable text and vector graphics, also usable inside the Workflow Builder.
- **Security & JS Inspector** (`security-audit.html`) — Scans PDFs for embedded JavaScript, risky actions, hidden attachments, page geometry anomalies, and internal document structure before opening or sharing.
- **Fix Page Size (`Scale` mode)** — Adds percentage-based `pageScaleFactor` / `contentScaleFactor` scaling, visual orientation detection for 90°/270° rotated scans, and safe handling of blank pages missing `/Contents`.

### 2. Editor, Workflow & UI Improvements
- **IndexedDB Session Autosave** (`src/js/utils/autosave-idb.ts`) — Saves active PDF Editor drafts every 15 seconds with SHA-256 verification and a Restore / Discard prompt, while automatically skipping password-protected PDFs so decrypted copies are never persisted.
- **Workflow Presets** (`src/js/workflow/presets.ts`) — Ready-made starter pipelines for common multi-step PDF tasks in the visual Workflow Builder.
- **Desktop Home UI** — Added **Obsidian Dark** / **Porcelain Light** theme switching, **Favorites**, **Recently Used** tracking, **Quick-Launch** shortcuts, and the full **Tools** catalog (`tools.html`).

### 3. Windows Local Packaging & Hardening
- **Portable Desktop Launcher** — `BentoPDFKart.vbs`, `BentoPDFKart-server-start.vbs`, and `loading.html` start a silent background server and launch BentoPDFKart in a standalone Microsoft Edge app window.
- **Zero-Dependency Loopback Server** (`serve.mjs`) — Serves `dist/` strictly on loopback (`127.0.0.1` / `::1`, port `49163`) using only Node.js built-ins, applying COOP/COEP headers (`SharedArrayBuffer` support for WASM) and loading generated CSP rules from `dist/_headers`.
- **Slim Distribution Builder** (`scripts/slim-dist.mjs`) — Strips redundant build outputs (such as source maps and unused extras) to keep local/portable distributions compact.
- **Security & Compatibility Fixes** — Merged `v2.8.12` security patches, added `withQpdfLock` concurrency safety, fixed Windows `editcore.wasm` path resolution (`src/js/editcore/engine-loader.js`), externalized `hash-params.js` for strict CSP compliance, improved `remove-blank-pages-node.ts` cleanup, and preserved backward-compatible redirects (`encrypt-pdf.html`, `decrypt-pdf.html`, and `pdf-to-docx.html` route to `protect-pdf`, `unlock-pdf`, and `pdf-to-word`).

---

## Inherited Core Capabilities

Alongside my additions, BentoPDFKart retains the upstream BentoPDF toolset:
- **Organize & Manage**: Merge, Split, Organize, Extract, Delete, Rotate, N-Up, Alternate & Mix, Posterize, Booklet, Multi Tool, Divide, Combine to Single Page, Blank Page, Reverse, Attachments, Metadata, Compare PDFs.
- **Edit & Modify**: PDF Editor, Edit PDF Text, Fillable Forms, Form Filler, Page Numbers, Bates Numbering, Watermarks, Headers & Footers, Crop, Deskew (OpenCV), Font to Outline, Color Adjustments, Flatten, Remove Annotations/Blank Pages, Bookmarks, Stamps, Table of Contents, Scanner Effect.
- **Automate**: Visual node-based PDF Workflow Builder.
- **Convert To / From PDF**: Images (JPG, PNG, WebP, SVG, BMP, HEIC, TIFF, PSD), Office & Documents (Word, Excel, PowerPoint, ODT/ODS/ODP, RTF, CSV, Markdown, TXT, JSON, XML, EPUB, MOBI, FB2, CBZ, XPS, EML/MSG), PDF to Image/SVG/Text/JSON/CSV/Excel/Word, and OCR PDF.
- **Secure & Optimize**: Compress & Hyper Compress, Repair, Protect/Unlock, Change Permissions, Sign, X.509 Digital Signature & Validation, Redact, Linearize, Sanitize, Duplex Collate.

---

## Getting Started

### Option 1: Portable Windows Release (Recommended)
1. Download `BentoPDFKart-v1.0.0-portable-win.zip` from [GitHub Releases](https://github.com/kavadhani1/bentopdfkart/releases).
2. Extract the archive (requires **Windows 10/11**, **Microsoft Edge**, and **Node.js 20+**).
3. Double-click **`BentoPDFKart.vbs`** to start the local server and open the app window.
   - Alternatively, run `node serve.mjs` inside the extracted folder and open `http://localhost:49163` in any browser.

### Option 2: Build & Run from Source

**Prerequisites:** [Node.js](https://nodejs.org/) 20+ (CI is verified on Node 24) and npm.

```bash
git clone https://github.com/kavadhani1/bentopdfkart.git
cd bentopdfkart
npm install
```

Run the development server:

```bash
npm run dev
```

Or build the slim production bundle and serve it locally with full COOP/COEP and CSP headers:

```bash
npm run build:slim
node scripts/generate-security-headers.mjs
node serve.mjs
```

Then open `http://localhost:49163`.

> **Notes on Local Execution & Runtime WASM Assets**
> - Features backed by `SharedArrayBuffer` (such as LibreOffice WASM) require Cross-Origin Isolation headers (`COOP`/`COEP`) and a secure context (`http://localhost` or `http://127.0.0.1`), which `serve.mjs` configures automatically while binding strictly to loopback.
> - Optional AGPL/open-source WASM backends (such as PyMuPDF, Ghostscript, CoherentPDF, and Tesseract) are configured to load from jsDelivr CDN on demand unless overridden locally.

---

## Verification & CI

Every push and pull request to `main` is checked by [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on Node.js 24:

```bash
npx tsc --noEmit           # TypeScript typecheck
npm run security:patterns  # Static code-injection pattern check
npm run test:run           # Vitest unit test suite
npm run build:slim         # Production bundle & slim-dist cleanup
```

---

## License & Attribution

- **License:** Distributed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [`LICENSE`](LICENSE). All upstream copyright notices and third-party notices remain intact.
- **Upstream & Open-Source Credits:** Built upon **[BentoPDF](https://github.com/alam00000/bentopdf)** and powered by open-source projects including PDFLib.js, PDF.js, PDFKit, EmbedPDF, Cropper.js, qpdf / qpdf-wasm, LibreOffice WASM, wasm-vips, pixelmatch, PyMuPDF (`AGPL-3.0`), Ghostscript (`AGPL-3.0`), CoherentPDF (`AGPL-3.0`), Vite, TypeScript, and Tailwind CSS.
