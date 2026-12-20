# About BentoPDFKart

I took **BentoPDF** — an open-source, privacy-first PDF toolkit created by [alam00000/bentopdf](https://github.com/alam00000/bentopdf) — and customized it into **BentoPDFKart**, a faster, friendlier, everyday PDF app that runs completely locally. I started this project for two reasons-I didn't want to upload my documents online for editing and I wanted to explore vibe-coding.

I haven't used all its features, but I have tried to ensure that there are no bugs as much as possible. Every PDF is processed locally and I added several practical features and a simple Windows desktop setup so I can use it just like a regular installed program.

Because BentoPDF is licensed under **AGPL-3.0-only**, I am sharing my version under the same open-source copyleft license with full credit to the original project. Since this is all very new to me, I would appreciate any helpful suggestions or constructive reviews. 

---

## What Makes My Version Unique

Here are the new features and improvements I added in simple terms:

### 1. Auto-Redact PDF (Hide Sensitive Info Automatically)
Instead of hunting through a long document line by line to cover private details, this tool scans the PDF for me and finds things like **email addresses, phone numbers, Social Security numbers, custom keywords, or patterns**. I can choose to either:
- **Permanently burn** the redactions into the page so the hidden text cannot be copied or recovered, or
- **Cover them with a box** while keeping the rest of the text searchable.

It also works inside the visual Workflow Builder so I can combine redaction with other steps.

### 2. Auto-Rename PDF (Smart File Naming)
If I have a folder full of files named `scan001.pdf` or `document(4).pdf`, this tool looks at the **largest heading on the first page** and renames the file based on that title. It automatically cleans up invalid characters, avoids duplicate filenames, and lets me download renamed files easily (including as a ZIP).

### 3. Extract Scanned Photos (Split Flatbed Scans)
When I scan several photos or receipts on one flatbed scanner sheet, I do not want to crop each one manually. This tool detects each separate photo or receipt on the page, crops it out automatically, and lets me save them individually or bundled together.

### 4. Remove Embedded Images (Keep Text, Drop Heavy Pictures)
Sometimes I only want the readable text and clean lines from a PDF without the big photos or graphics inside. This tool strips out embedded images (and optional image overlays or thumbnails) while keeping the searchable text and vector graphics intact. It is also available as a node in the Workflow Builder.

### 5. Security & JS Inspector (Check Before You Open or Share)
Before trusting or sharing an unfamiliar PDF, I can inspect what is hiding inside it. This tool checks for **embedded JavaScript, risky external actions, hidden attachments, unusual page sizes, and internal structure details**, giving me a clear summary of what the file contains.

### 6. Smarter "Fix Page Size" with Percentage Scaling
On top of standard sizes like A4 and Letter, I added a **Scale mode** that lets me shrink or enlarge pages by percentage and adjust content margins. I also made it smarter about **rotated scans** (so a sideways landscape page stays landscape) and **blank pages** (so it never crashes when a page has no content).

### 7. Automatic Draft Saving (Autosave) in the PDF Editor
If I accidentally close the browser tab or refresh while editing a PDF, losing my progress is frustrating. My version quietly saves open editor sessions in the browser every **15 seconds**, checks them for errors so corrupted drafts are never loaded, and shows a **Restore / Discard** banner the next time I open the editor. For privacy, if a file started out password-protected, it skips autosaving so an unlocked copy is never stored on disk.

### 8. Ready-Made Workflow Presets
BentoPDF has a powerful visual Workflow Builder, and I added **prebuilt starter presets** so I can run common multi-step PDF tasks without wiring every block together from scratch.

### 9. Light & Dark Mode, Favorites, and Recent Tools
I customized the home screen so it feels cleaner and faster to navigate:
- Switch between **Obsidian Dark** and **Porcelain Light** themes.
- Star tools as **Favorites** for quick access.
- See **Recently Used** tools and **Quick-Launch** shortcuts.
- Keep a dedicated, easy-to-browse **Tools** page.

### 10. Runs Like a Windows Desktop App (100% Local & Slim)
I packaged the app with a portable Windows setup:
- A quiet **desktop launcher** (`BentoPDFKart.vbs`) that starts a lightweight local server in the background and opens BentoPDFKart in its own Microsoft Edge app window (with no clutter or address bar).
- A clean **loading splash screen** that waits for the local server and opens the app as soon as it is ready.
- A **strictly local server** that only listens on my own computer (`localhost`), never exposing files to Wi-Fi or the local network, while applying strong security headers.
- A **slim build script** that removes unnecessary build extras (like source maps, duplicate files, and unused language packs) to keep the installed app compact.

---

## Keeping Everything Smooth & Safe

Alongside the new tools above, I also keep this version aligned with upstream BentoPDF's latest updates — including **Edit PDF Text**, **Duplex Collate**, **Hyper Compress**, the upgraded **PDF Editor** and **PDF Multi Tool**, and its security patches. On top of that, I added a few behind-the-scenes improvements:
- **Old links still work** — if a bookmark or shortcut points to an older tool name (`encrypt-pdf`, `decrypt-pdf`, or `pdf-to-docx`), it smoothly opens the updated version (`protect-pdf`, `unlock-pdf`, or `pdf-to-word`).
- **Safer PDF handling on Windows** — better cleanup when removing blank pages, safer handling when multiple PDFs are repaired at the same time, and a fix so the built-in editing engine works reliably on Windows file paths.
- **Offline-friendly defaults** — language fallback and security scripts are configured to work cleanly without needing an internet connection or extra servers.

---

## Credits & License

This project builds on **[BentoPDF](https://github.com/alam00000/bentopdf)** and all of the open-source libraries that power it. It is released under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [`LICENSE`](LICENSE) for full details.
