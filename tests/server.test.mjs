import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createAegisServer } from '../server.mjs';

async function withServer(fn) {
  const server = createAegisServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  try {
    await fn(port, 'http://127.0.0.1:' + port);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
function rawStatus(port, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/', method: 'GET', ...options }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('real static entry point and all app assets served with tight security headers', async () => {
  await withServer(async (port, url) => {
    const get = await fetch(url);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /AEGIS/i);
    assert.match(get.headers.get('content-security-policy'), /connect-src https:\/\/api\.github\.com(?:;|$)/);
    assert.match(get.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(get.headers.get('content-security-policy'), /form-action 'none'/);
    assert.equal(get.headers.get('cache-control'), 'no-store');
    assert.equal(get.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(get.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(get.headers.get('x-content-type-options'), 'nosniff');
    for (const path of ['/index.html', '/styles.css', '/app.mjs', '/engine.mjs', '/assets/aegis-symbol.svg', '/assets/aegis-banner.svg']) {
      const response = await fetch(url + path, { method: 'HEAD' });
      assert.equal(response.status, 200, path);
      assert.ok(Number(response.headers.get('content-length')) > 0);
      assert.equal(await response.text(), '');
    }
  });
});

test('no endpoint can proxy requests, accept writes, or serve arbitrary local paths', async () => {
  await withServer(async (port, url) => {
    for (const path of ['/README.md', '/package.json', '/server.mjs', '/.git/config', '/api/repo', '/?repo=Rivalic%2Fargos', '/%2e%2e%2fREADME.md', '/node_modules/']) {
      assert.equal(await rawStatus(port, { path }), 404, path);
    }
    assert.equal(await rawStatus(port, { path: 'https://api.github.com/repos/Rivalic/argos' }), 404);
    const post = await fetch(url, { method: 'POST', body: 'synthetic' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  });
});

test('exact numeric loopback Host required before dispatch', async () => {
  await withServer(async (port, url) => {
    const host = '127.0.0.1:' + port;
    assert.equal(await rawStatus(port, { headers: { Host: host } }), 200);
    for (const wrong of ['localhost:' + port, 'example.invalid:' + port, '127.0.0.1', '127.0.0.1:1']) {
      assert.equal(await rawStatus(port, { headers: { Host: wrong } }), 421);
    }
    assert.equal(await rawStatus(port, { headers: { Host: 'example.invalid' }, method: 'POST' }), 421);
    assert.ok([400,421].includes(await rawStatus(port, { setHost: false })));
    assert.ok([400,421].includes(await rawStatus(port, { headers: ['Host', host, 'Host', 'example.invalid'] })));
  });
});
