import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const directory = dirname(fileURLToPath(import.meta.url));
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/engine.mjs', ['engine.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/aegis-symbol.svg', ['assets/aegis-symbol.svg', 'image/svg+xml']],
  ['/assets/aegis-banner.svg', ['assets/aegis-banner.svg', 'image/svg+xml']],
  ['/favicon.ico', ['assets/aegis-symbol.svg', 'image/svg+xml']]
]);

// Static-only local server. GitHub requests are made directly by the browser
// after the visitor consents, never proxied through this service.
export function createAegisServer({ root = directory } = {}) {
  const server = createServer(async (req, res) => {
    const port = server.address()?.port;
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src https://api.github.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    function reject(status, text, additional = {}) {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...additional });
      res.end(req.method === 'HEAD' ? undefined : text);
    }
    const hosts = req.headersDistinct.host;
    if (!port || hosts?.length !== 1 || hosts[0] !== '127.0.0.1:' + port) {
      reject(421, 'Use the advertised numeric loopback address.');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      reject(405, 'Method not allowed.', { Allow: 'GET, HEAD' });
      return;
    }
    // Match the exact target rather than normalizing or decoding external paths.
    // No query parameters, API endpoint, directory listing, arbitrary file read,
    // filesystem-relative path, or remote fetch.
    const entry = FILES.get(req.url);
    if (!entry) {
      reject(404, 'Not found.');
      return;
    }
    try {
      const body = await readFile(join(root, entry[0]));
      res.writeHead(200, {
        'Content-Type': entry[1],
        'Content-Length': body.length
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      reject(500, 'Application file unavailable.');
    }
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.argv[2] || 4175);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error('Use a port number from 1024 to 65535.');
    process.exitCode = 1;
  } else {
    const server = createAegisServer();
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE'
        ? 'Port already in use. Choose a different local port.'
        : 'Local server could not start.');
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => console.log('AEGIS is ready at http://127.0.0.1:' + port));
  }
}
