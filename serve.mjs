// serve.mjs — BentoPDFKart static server (Node.js built-ins only, zero npm deps).
// Serves dist/ on loopback (127.0.0.1 + ::1) with COOP/COEP headers for SharedArrayBuffer/WASM.

import http from 'node:http';
import fs   from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST      = path.resolve(__dirname, 'dist');
const PORT      = 49163;

const ALLOWED_ORIGINS = new Set([
  'null', // file:/// loading splash screen
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
]);

const MIME = {
  '.html' : 'text/html; charset=utf-8',
  '.js'   : 'application/javascript; charset=utf-8',
  '.mjs'  : 'application/javascript; charset=utf-8',
  '.css'  : 'text/css; charset=utf-8',
  '.wasm' : 'application/wasm',
  '.json' : 'application/json; charset=utf-8',
  '.png'  : 'image/png',
  '.jpg'  : 'image/jpeg',
  '.jpeg' : 'image/jpeg',
  '.gif'  : 'image/gif',
  '.webp' : 'image/webp',
  '.svg'  : 'image/svg+xml',
  '.ico'  : 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff' : 'font/woff',
  '.ttf'  : 'font/ttf',
  '.pdf'  : 'application/pdf',
  '.gz'   : 'application/gzip',
  '.br'   : 'application/x-brotli',
  '.map'  : 'application/json',
  '.txt'  : 'text/plain; charset=utf-8',
  '.xml'  : 'application/xml',
};

const TSA_CONNECT_ORIGINS =
  'https://freetsa.org http://timestamp.digicert.com http://timestamp.sectigo.com http://ts.ssl.com http://tsa.mesign.com';

const FALLBACK_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob: https://cdn.jsdelivr.net/npm/@bentopdf/pymupdf-wasm@0.11.16/ https://cdn.jsdelivr.net/npm/@bentopdf/gs-wasm@0.1.1/assets/ https://cdn.jsdelivr.net/npm/coherentpdf@2.5.5/dist/ https://cdn.jsdelivr.net/npm/tesseract.js@v7.0.0/dist/ https://cdn.jsdelivr.net/npm/tesseract.js-core@v7.0.0/; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com https://rawcdn.githack.com; connect-src 'self' blob: https://api.github.com https://fonts.gstatic.com https://cdn.jsdelivr.net https://bentopdf-cors-proxy.bentopdf.workers.dev https://rawcdn.githack.com " +
  TSA_CONNECT_ORIGINS +
  "; object-src 'none'; base-uri 'self'; frame-src 'self' blob:; frame-ancestors 'self'; form-action 'self'";

let generatedCsp = FALLBACK_CSP;
let generatedDocsCsp = FALLBACK_CSP;
try {
  const { buildSecurityHeaders } = await import('./scripts/generate-security-headers.mjs');
  const built = buildSecurityHeaders();
  generatedCsp = built.csp.replace(
    /connect-src ([^;]+)/,
    `connect-src $1 ${TSA_CONNECT_ORIGINS}`
  );
  generatedDocsCsp = built.docsCsp;
} catch {
  // Standalone deployment (no repo scripts/node_modules): read dist/_headers if present
  try {
    const rawHeaders = fs.readFileSync(path.join(DIST, '_headers'), 'utf8');
    const cspMatches = [...rawHeaders.matchAll(/^\s*Content-Security-Policy:\s*(.+)$/gm)];
    if (cspMatches[0]?.[1]) {
      generatedCsp = cspMatches[0][1].trim().replace(
        /connect-src ([^;]+)/,
        `connect-src $1 ${TSA_CONNECT_ORIGINS}`
      );
    }
    if (cspMatches[1]?.[1]) {
      generatedDocsCsp = cspMatches[1][1].trim();
    }
  } catch {
    // Keep FALLBACK_CSP
  }
}

const SECURITY_HEADERS = {
  'Content-Security-Policy'    : generatedCsp,
  'X-Frame-Options'            : 'SAMEORIGIN',
  'Referrer-Policy'            : 'strict-origin-when-cross-origin',
  'Permissions-Policy'         : 'geolocation=(), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy'   : 'same-origin',
  'Cross-Origin-Embedder-Policy' : 'credentialless',
  'Cross-Origin-Resource-Policy' : 'cross-origin',
  'X-Content-Type-Options'       : 'nosniff',
};

function resolveFile(urlPath) {
  const clean = (urlPath ?? '/').split('?')[0].split('#')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(clean) || '/';
  } catch {
    return { badRequest: true, filePath: null, stat: null };
  }

  // Normalize slashes and force relative resolution inside DIST
  const normalized = decoded.replace(/\\/g, '/');
  const full = path.resolve(DIST, '.' + (normalized.startsWith('/') ? normalized : '/' + normalized));

  // Directory traversal guard — must stay strictly inside DIST
  if (!full.startsWith(DIST + path.sep) && full !== DIST) {
    return { badRequest: false, filePath: null, stat: null };
  }

  // Never serve source maps
  if (full.toLowerCase().endsWith('.map')) {
    return { badRequest: false, filePath: null, stat: null };
  }

  const tryFile = (candidate) => {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) return { badRequest: false, filePath: candidate, stat: st };
    } catch {
      // Does not exist or unreadable
    }
    return null;
  };

  if (normalized === '/') {
    return tryFile(path.join(DIST, 'index.html')) ?? { badRequest: false, filePath: null, stat: null };
  }

  const exact = tryFile(full);
  if (exact) return exact;

  const dirIndex = tryFile(path.join(full, 'index.html'));
  if (dirIndex) return dirIndex;

  if (!full.endsWith('.html')) {
    const withHtml = tryFile(full + '.html');
    if (withHtml) return withHtml;
  }

  return { badRequest: false, filePath: null, stat: null };
}

function handleRequest(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(k, v);
  }
  const reqPath = (req.url ?? '/').split('?')[0];
  if (reqPath === '/docs' || reqPath.startsWith('/docs/')) {
    res.setHeader('Content-Security-Policy', generatedDocsCsp);
  }

  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');
    return;
  }

  const { badRequest, filePath, stat } = resolveFile(req.url);
  if (badRequest) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }

  if (!filePath || !stat) {
    const notFound = path.join(DIST, '404.html');
    try {
      const nfStat = fs.statSync(notFound);
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': nfStat.size,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(notFound)
        .on('error', (err) => res.destroy(err))
        .pipe(res);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end(req.method === 'HEAD' ? undefined : 'Not found');
    }
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';
  const headers = {
    'Content-Type': mime,
    'Content-Length': stat.size,
  };
  if (ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  // Send Content-Length and destroy socket on read failure so truncated files never appear complete
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => res.destroy(err));
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const servers = [];

function startLoopbackServer(host, required) {
  const srv = http.createServer(handleRequest);
  srv.on('error', (err) => {
    if (required) {
      console.error(`Failed to bind ${host}:${PORT}:`, err.message);
      process.exit(1);
    }
  });
  srv.listen(PORT, host, () => {
    if (host === '127.0.0.1') {
      console.log(`BentoPDFKart ready → http://localhost:${PORT}`);
    }
  });
  servers.push(srv);
}

// Bind strictly to loopback interfaces (no LAN/Wi-Fi exposure)
startLoopbackServer('127.0.0.1', true);
startLoopbackServer('::1', false);

function shutdown() {
  for (const srv of servers) {
    srv.close();
  }
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
