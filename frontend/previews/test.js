// node --test test.js   (from frontend/previews, after `npm ci` there)
//
// What these hold in place: a card carries only what cannot change; the tags
// are well formed for WhatsApp, Telegram and X (absolute https image, real
// PNG, small); and a missing block or a slow backend costs the card, never
// the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const p = require('./index.js');

const HASH = '0000000000000000000041e8d60453454192f3742c7035473e9ba8ffff9951be';
const API_BLOCK = { id: HASH, height: 981123, timestamp: 1797903408, tx_count: 4353, size: 1777865, weight: 3992978,
  extras: { pool: { id: 111, name: 'Foundry USA', slug: 'foundryusa' }, medianFee: 1.2029718, totalFees: 5373715 } };
const BLOCK = p.summarise(API_BLOCK);
const LOCALES = new Set(['en-US', 'de', 'fr']);
const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.mempool.html'), 'utf8');
const metas = (html, key) => [...html.matchAll(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`, 'g'))].map((m) => m[1]);

// A stand-in for the mempool backend.
function backend(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ server: s, target: { host: '127.0.0.1', port: s.address().port } }));
  });
}
const api = (req, res) => {
  if (req.url === `/api/v1/block/${HASH}`) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(API_BLOCK)); }
  if (req.url === '/api/v1/block-height/981123') { res.writeHead(200); return res.end(HASH); }
  if (req.url.includes('/hang')) return;   // never answers
  res.writeHead(404); res.end('Block not found');
};

test('routes: block by hash or height, pending by slot, with or without a locale', () => {
  assert.deepStrictEqual(p.parseRoute(`/block/${HASH}`, LOCALES), { kind: 'block', hash: HASH });
  assert.deepStrictEqual(p.parseRoute(`/block/${HASH.toUpperCase()}?showDetails=true`, LOCALES), { kind: 'block', hash: HASH });
  assert.deepStrictEqual(p.parseRoute('/block/981123', LOCALES), { kind: 'block', height: 981123 });
  assert.deepStrictEqual(p.parseRoute('/de/block/0', LOCALES), { kind: 'block', height: 0 });
  assert.deepStrictEqual(p.parseRoute('/mempool-block/2', LOCALES), { kind: 'pending', index: 2 });
  assert.deepStrictEqual(p.parseRoute('/fr/mempool-block/7', LOCALES), { kind: 'pending', index: 7 });
  for (const u of ['/', '/block', '/block/abc', '/block/0123', '/block/123456789', '/mempool-block/8', '/mempool-block/-1',
                   '/testnet4/block/1', '/tx/' + HASH, '/block/1/extra', '/api/v1/block/1', '/block/%E0%A4%A']) {
    assert.strictEqual(p.parseRoute(u, LOCALES), null, u);
  }
});

test('image routes accept only what the pages link to', () => {
  assert.deepStrictEqual(p.parseImageRoute(`/og/block/${HASH}.png?v=1`), { kind: 'block', hash: HASH });
  assert.deepStrictEqual(p.parseImageRoute('/og/mempool-block/0.png'), { kind: 'pending', index: 0 });
  assert.deepStrictEqual(p.parseImageRoute('/og/default.png'), { kind: 'default' });
  for (const u of ['/og/block/981123.png', '/og/mempool-block/8.png', '/og/block/' + HASH, '/og/../x.png', '/resources/x.png']) {
    assert.strictEqual(p.parseImageRoute(u), null, u);
  }
});

test('a mined block card carries its figures', () => {
  const c = p.cardFor({ kind: 'block', hash: HASH }, BLOCK, true);
  assert.strictEqual(c.title, 'Block 981,123');
  assert.strictEqual(c.description, 'Mined by Foundry USA · 4,353 transactions · 1.78 MB · median fee 1.2 sat/vB · 0.054 BTC in fees · 22 Dec 2026');
  assert.strictEqual(c.url, `https://explore.block.space/block/${HASH}`);
  assert.strictEqual(c.image, `https://explore.block.space/og/block/${HASH}.png?v=${p.DESIGN}`);
});

test('a block reached by height gets the same card, addressed by hash', () => {
  const c = p.cardFor({ kind: 'block', height: 981123 }, BLOCK, true);
  assert.ok(c.url.endsWith(`/block/${HASH}`) && c.image.includes(HASH));
});

test('a pending block card carries no figures at all', () => {
  for (let i = 0; i < 8; i++) {
    const c = p.cardFor({ kind: 'pending', index: i }, null, true);
    const words = `${c.title} ${c.description}`.replace(/\b\d(st|nd|rd|th)\b/, '');
    assert.ok(!/\d/.test(words), `slot ${i}: "${c.title} / ${c.description}"`);
    assert.strictEqual(c.url, `https://explore.block.space/mempool-block/${i}`);
    assert.ok(!/\d/.test(p.pendingSvg(i).replace(/<[^>]*>/g, ' ').replace(/\b\d(st|nd|rd|th)?\b/g, '')), `slot ${i} image`);
  }
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 0 }, null, true).title, 'Next block');
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 2 }, null, true).title, 'Pending block · 3rd in line');
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 7 }, null, true).title, 'Pending block · 8th in line and beyond');
});

test('wording: sub-1 rates, sizes and ordinals', () => {
  const f = p._format;
  assert.deepStrictEqual([0.19, 0.999, 1, 1.2029, 9.96, 12.4, 1234.5, 0].map(f.rate), ['0.19', '1', '1', '1.2', '10', '12', '1,235', '0']);
  assert.deepStrictEqual([285, 1500, 250000, 999999, 1777865, 3940914].map(f.bytes), ['285 B', '1.5 kB', '250 kB', '1.00 MB', '1.78 MB', '3.94 MB']);
  assert.deepStrictEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(f.ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
  assert.deepStrictEqual([0, 189605, 5373715, 1234567890].map(f.btc), ['0 BTC', '0.002 BTC', '0.054 BTC', '12.35 BTC']);
  const genesis = p.cardFor({ kind: 'block', height: 0 }, { hash: HASH, height: 0, time: 1231006505, txs: 1, size: 285, pool: null, medianFee: 0, totalFees: 0 }, true);
  assert.strictEqual(genesis.description, '1 transaction · 285 B · median fee 0 sat/vB · 0 BTC in fees · 3 Jan 2009');
});

test('the page head: one card, absolute https image, base strings untouched', () => {
  const card = p.cardFor({ kind: 'block', hash: HASH }, BLOCK, true);
  const html = p.rewriteHead(INDEX, card, { '/resources/config.js': 'abc123', '/resources/customize.js': 'def456' });
  for (const k of ['og:title', 'og:description', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'og:image:type',
                   'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    assert.strictEqual(metas(html, k).length, 1, `exactly one ${k}`);
  }
  assert.deepStrictEqual(metas(html, 'og:title'), ['Block 981,123']);
  assert.deepStrictEqual(metas(html, 'twitter:card'), ['summary_large_image']);
  assert.match(metas(html, 'og:image')[0], /^https:\/\/explore\.block\.space\/og\/block\/[0-9a-f]{64}\.png\?v=\d+$/);
  assert.strictEqual(metas(html, 'og:image')[0], metas(html, 'twitter:image')[0]);
  assert.deepStrictEqual([metas(html, 'og:image:width')[0], metas(html, 'og:image:height')[0]], ['1200', '630']);
  // SeoService reads these two at boot as its base strings: they must stay the site's own.
  assert.match(html, /<title>explore\.block\.space - Bitcoin Explorer<\/title>/);
  assert.deepStrictEqual(metas(html, 'description'), metas(INDEX, 'description'));
  assert.match(html, new RegExp(`<link id="canonical" rel="canonical" href="https://explore.block.space/block/${HASH}">`));
  assert.ok(html.includes('src="/resources/config.js?v=abc123"') && html.includes('src="/resources/customize.js?v=def456"'));
  assert.ok(!/mempool\.space/.test(html.slice(0, html.indexOf('<!-- END FAVICONS -->'))), 'no mempool.space left in the head tags');
  // WhatsApp reads only the start of a page: the card must sit near the top.
  assert.ok(html.indexOf('og:image') < 3000);
});

test('the page head: text from the chain is escaped', () => {
  const card = p.cardFor({ kind: 'block', hash: HASH }, { ...BLOCK, pool: 'Evil"><script>alert(1)</script> & Co' }, true);
  const html = p.rewriteHead(INDEX, card, {});
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(html.includes('Mined by Evil&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co'));
});

test('the page head: no card, or unexpected markup, leaves the default card', () => {
  const versioned = p.rewriteHead(INDEX, null, { '/resources/config.js': 'abc123' });
  assert.deepStrictEqual(metas(versioned, 'og:title'), ['explore.block.space - Bitcoin Explorer']);
  assert.ok(versioned.includes('src="/resources/config.js?v=abc123"'));
  assert.strictEqual(p.rewriteHead(INDEX, null, {}), INDEX);
  const bare = '<html><head><title>x</title></head></html>';
  assert.strictEqual(p.rewriteHead(bare, p.cardFor({ kind: 'pending', index: 1 }, null, true), {}), bare);
});

test('the default tags in index.mempool.html are the site\'s own', () => {
  assert.deepStrictEqual(metas(INDEX, 'og:image'), [`https://explore.block.space${p.DEFAULT_IMAGE}?v=${p.DESIGN}`]);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', p.DEFAULT_IMAGE)), 'the default image is committed');
  assert.strictEqual(metas(INDEX, 'twitter:site').length, 0);
  assert.match(INDEX, /<link id="canonical" rel="canonical" href="https:\/\/explore\.block\.space">/);
});

test('without the renderer a card falls back to the default image', () => {
  const html = p.rewriteHead(INDEX, p.cardFor({ kind: 'block', hash: HASH }, BLOCK, false), {});
  assert.deepStrictEqual(metas(html, 'og:image'), [`https://explore.block.space${p.DEFAULT_IMAGE}?v=${p.DESIGN}`]);
  assert.deepStrictEqual(metas(html, 'og:title'), ['Block 981,123']);
});

test('block lookup: by hash, by height, unknown, and a backend that hangs', async () => {
  const { server, target } = await backend(api);
  try {
    assert.strictEqual((await p.lookupBlock(target, { kind: 'block', height: 981123 })).hash, HASH);
    assert.strictEqual((await p.lookupBlock(target, { kind: 'block', hash: HASH })).height, 981123);
    assert.strictEqual(await p.lookupBlock(target, { kind: 'block', hash: 'f'.repeat(64) }), null);
    assert.strictEqual(await p.lookupBlock(target, { kind: 'block', height: 99999999 }), null);
    assert.strictEqual(await p.cardForRequest('/tx/abc', LOCALES, target), null);
    assert.strictEqual((await p.cardForRequest('/de/block/981123', LOCALES, target)).title, 'Block 981,123');
  } finally { server.close(); }

  const hung = await backend((req, res) => {});
  try {
    const t = Date.now();
    assert.strictEqual(await p.lookupBlock(hung.target, { kind: 'block', hash: 'e'.repeat(64) }, 300), null);
    assert.ok(Date.now() - t < 1500, 'a hung backend costs the card, not the page');
  } finally { hung.server.closeAllConnections(); hung.server.close(); }
  assert.strictEqual(await p.lookupBlock({ host: '127.0.0.1', port: 1 }, { kind: 'block', hash: 'd'.repeat(64) }), null);
});

function pngInfo(buf) {
  assert.strictEqual(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('images: real PNGs, 1200x630, small enough for WhatsApp', { skip: !p.canRender() && 'resvg not installed' }, async () => {
  const worst = { ...BLOCK, height: 9999999, txs: 99999, size: 3999999, pool: 'W'.repeat(60), medianFee: 9999.9, totalFees: 99999999999 };
  const svgs = [p.blockSvg(BLOCK), p.blockSvg(worst), p.blockSvg({ ...BLOCK, pool: null, medianFee: null, totalFees: null }), p.defaultSvg()];
  for (let i = 0; i < 8; i++) svgs.push(p.pendingSvg(i));
  for (const svg of svgs) {
    const png = await p.toPng(svg);
    assert.deepStrictEqual(pngInfo(png), { width: 1200, height: 630 });
    assert.ok(png.length < 300 * 1024, `${png.length} bytes`);
  }
});

test('images over HTTP: block, pending, unknown block, wrong method', { skip: !p.canRender() && 'resvg not installed' }, async () => {
  const { server, target } = await backend(api);
  const front = await backend((req, res) => { if (!p.serveImage(req, res, target)) { res.writeHead(418); res.end(); } });
  const get = (url, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ ...front.target, path: url, method }, (r) => {
      const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
  try {
    const block = await get(`/og/block/${HASH}.png?v=1`);
    assert.strictEqual(block.status, 200);
    assert.strictEqual(block.headers['content-type'], 'image/png');
    assert.match(block.headers['cache-control'], /immutable/);
    assert.deepStrictEqual(pngInfo(block.body), { width: 1200, height: 630 });
    assert.ok((await get(`/og/block/${HASH}.png?v=other`)).body.equals(block.body), 'a second URL for the same block is the same picture');
    assert.strictEqual((await get('/og/mempool-block/2.png')).status, 200);
    const missing = await get(`/og/block/${'f'.repeat(64)}.png`);
    assert.strictEqual(missing.status, 404);
    assert.match(missing.headers['cache-control'], /no-store/);
    assert.strictEqual((await get('/og/mempool-block/2.png', 'POST')).status, 405);
    const head = await get('/og/mempool-block/2.png', 'HEAD');
    assert.deepStrictEqual([head.status, head.body.length], [200, 0]);
    assert.strictEqual((await get('/og/nothing.png')).status, 418, 'not ours: left to the static server');
  } finally { server.close(); front.server.close(); }
});
