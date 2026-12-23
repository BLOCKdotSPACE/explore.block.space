// node --test test.js   (from frontend/previews, after `npm ci` there)
//
// What these hold in place: the card is a picture of the page (the strip, the
// figures, the block with its inscriptions, the same margin on both sides);
// a pending block's picture is dated and named by its moment; the tags are
// well formed for WhatsApp, Telegram and X (absolute https image, real PNG,
// small); and a missing block or a backend that cannot be read costs the
// picture, never the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const p = require('./index.js');
const inscriptions = require('./inscriptions.js');
const layout = require('./layout.js');
const page = require('./pagecard.js');
const snapshot = require('./snapshot.js');
const webp = require('./webp.js');

const HASH = '0000000000000000000041e8d60453454192f3742c7035473e9ba8ffff9951be';
const API_BLOCK = { id: HASH, height: 981123, timestamp: 1797903408, tx_count: 4353, size: 1777865, weight: 3992978,
  extras: { pool: { id: 111, name: 'Foundry USA', slug: 'foundryusa' }, medianFee: 1.2029718, totalFees: 5373715 } };
const BLOCK = p.summarise(API_BLOCK);
const LOCALES = new Set(['en-US', 'de', 'fr']);
const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.mempool.html'), 'utf8');

// The queue as the backend gives it: eight pending blocks, the last one a stack.
const pendingBlock = (o) => ({ blockSize: 1700000, blockVSize: 997900, nTx: 4000, totalFees: 200000, medianFee: 0.2,
  feeRange: [0.19, 0.2, 0.2, 0.2, 0.2, 0.2, 0.21], ...o });
const QUEUE = [
  pendingBlock({ blockSize: 1570000, nTx: 3050, medianFee: 2.01, feeRange: [1.32, 1.5, 2, 2.4, 3.1, 9.6, 388.2] }),
  pendingBlock({ blockSize: 3740000, nTx: 824, totalFees: 209219, medianFee: 0.21, feeRange: [0.2064, 0.2064, 0.2064, 0.2064, 0.2064, 0.2068, 0.21] }),
  pendingBlock(), pendingBlock(), pendingBlock(), pendingBlock(), pendingBlock(),
  pendingBlock({ blockSize: 112100000, blockVSize: 33400000, nTx: 54520, medianFee: 0.12, feeRange: [0.1, 0.11, 0.12, 0.13, 0.15, 0.17, 0.19] }),
];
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

test('a pending block card without the queue names the position and nothing else', () => {
  for (let i = 0; i < 8; i++) {
    const c = p.cardFor({ kind: 'pending', index: i }, null, true, null);
    const words = `${c.title} ${c.description}`.replace(/\b\d(st|nd|rd|th)\b/, '');
    assert.ok(!/\d/.test(words), `slot ${i}: "${c.title} / ${c.description}"`);
    assert.strictEqual(c.url, `https://explore.block.space/mempool-block/${i}`);
    assert.ok(!/\d/.test(p.pendingSvg(i).replace(/<[^>]*>/g, ' ').replace(/\b\d(st|nd|rd|th)?\b/g, '')), `slot ${i} image`);
  }
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 0 }, null, true).title, 'Next block');
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 2 }, null, true).title, 'Pending block · 3rd in line');
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 7 }, null, true).title, 'Pending block · 8th in line and beyond');
});

test('a pending block card is a dated picture of the queue: the page\'s title, the figures, the time, a moment in the image URL', () => {
  const c = p.cardFor({ kind: 'pending', index: 1 }, null, true, QUEUE);
  assert.strictEqual(c.title, 'Mempool block 2');
  assert.match(c.description, /^824 transactions waiting to be mined · 3\.74 MB · median fee ~0\.21 sat\/vB · fee span 0\.21 - 0\.21 sat\/vB · as of \d\d:\d\d UTC on \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  assert.strictEqual(c.url, 'https://explore.block.space/mempool-block/1');
  const m = /^https:\/\/explore\.block\.space\/og\/mempool-block\/1\.png\?v=(\d+)&t=([0-9a-z]+)$/.exec(c.image);
  assert.ok(m, c.image);
  assert.strictEqual(m[1], p.DESIGN);
  assert.ok(Math.abs(parseInt(m[2], 36) - p.momentNow()) <= 1, 'the moment is now');
  assert.match(c.alt, /as explore\.block\.space showed it at \d\d:\d\d UTC/);
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 0 }, null, true, QUEUE).title, 'Next block');
  assert.strictEqual(p.cardFor({ kind: 'pending', index: 7 }, null, true, QUEUE).title, 'Stack of 34 mempool blocks');
  // in the page head the & of the image URL is escaped, once
  const html = p.rewriteHead(INDEX, c, {});
  assert.match(metas(html, 'og:image')[0], /\.png\?v=\d+&amp;t=[0-9a-z]+$/);
});

test('a moment token names its own picture only while it is recent', () => {
  const now = p.momentNow();
  assert.strictEqual(p.momentFor(now.toString(36)), now);
  assert.strictEqual(p.momentFor((now - 2).toString(36)), now - 2);
  for (const t of [(now - 500).toString(36), (now + 50).toString(36), '', undefined, '../x', 'ZZZ', 'zzzzzzzzz']) {
    assert.strictEqual(p.momentFor(t), now, String(t));
  }
  assert.deepStrictEqual(p.parseImageRoute('/og/mempool-block/3.png?v=2&t=1hivvc'), { kind: 'pending', index: 3, token: '1hivvc' });
  assert.deepStrictEqual(p.parseImageRoute('/og/mempool-block/3.png?t=1hivvc'), { kind: 'pending', index: 3, token: '1hivvc' });
  assert.deepStrictEqual(p.parseImageRoute('/og/mempool-block/3.png?v=2&amp;t=1hivvc'), { kind: 'pending', index: 3 }, 'an unescaped-wrongly URL names no moment');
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
  assert.deepStrictEqual(metas(INDEX, 'og:image'), [`https://explore.block.space${p.DEFAULT_IMAGE}?v=${p.DEFAULT_IMAGE_VERSION}`]);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', p.DEFAULT_IMAGE)), 'the default image is committed');
  assert.strictEqual(metas(INDEX, 'twitter:site').length, 0);
  assert.match(INDEX, /<link id="canonical" rel="canonical" href="https:\/\/explore\.block\.space">/);
});

test('without the renderer a card falls back to the default image', () => {
  const html = p.rewriteHead(INDEX, p.cardFor({ kind: 'block', hash: HASH }, BLOCK, false), {});
  assert.deepStrictEqual(metas(html, 'og:image'), [`https://explore.block.space${p.DEFAULT_IMAGE}?v=${p.DEFAULT_IMAGE_VERSION}`]);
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


// ---------------------------------------------------------------- pictures of the page

// A real PNG, w x h, one colour.
function png(w, h, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from(rgb))]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const ART = png(8, 6, [200, 30, 30]);

// An ord envelope, and a transaction revealing it in a taproot script-path spend.
const push = (b) => (b.length <= 75 ? Buffer.concat([Buffer.from([b.length]), b])
  : b.length <= 255 ? Buffer.concat([Buffer.from([0x4c, b.length]), b])
    : Buffer.concat([Buffer.from([0x4d, b.length & 255, b.length >> 8]), b]));
function envelope(contentType, body, fields = []) {
  const parts = [Buffer.from('0063036f7264', 'hex'), Buffer.from([0x01, 0x01]), push(Buffer.from(contentType))];
  for (const [tag, value] of fields) parts.push(Buffer.from([0x01, tag]), push(value));
  parts.push(Buffer.from([0x00]));
  for (let i = 0; i < body.length; i += 520) parts.push(push(body.subarray(i, i + 520)));
  parts.push(Buffer.from([0x68]));
  return Buffer.concat(parts);
}
const reveal = (script, annex) => ({ vin: [{ witness: ['aa'.repeat(64),
  Buffer.concat([Buffer.from('20' + 'bb'.repeat(32) + 'ac', 'hex'), script]).toString('hex'), 'c0' + 'cc'.repeat(32)].concat(annex ? ['50aabb'] : []) }] });

test('inscriptions: the image a witness carries, recognised by its own bytes', () => {
  const got = inscriptions.imageOf(reveal(envelope('image/png', ART)));
  assert.deepStrictEqual([got.mime, got.width, got.height], ['image/png', 8, 6]);
  assert.ok(got.data.equals(ART));
  assert.ok(inscriptions.imageOf(reveal(envelope('image/png', ART), true)), 'behind an annex');
  const big = png(300, 200, [1, 2, 3]);
  assert.ok(big.length > 520 && inscriptions.imageOf(reveal(envelope('image/png', big))).data.equals(big), 'a body in several pushes');
  const squeezed = inscriptions.imageOf(reveal(envelope('image/png', zlib.brotliCompressSync(ART), [[9, Buffer.from('br')]])));
  assert.ok(squeezed.data.equals(ART), 'a brotli body is undone');
  // a text envelope first, then the picture: the first image wins
  assert.ok(inscriptions.imageOf(reveal(Buffer.concat([envelope('text/plain', Buffer.from('hello')), envelope('image/png', ART)]))).data.equals(ART));
  // the type the inscriber wrote does not make bytes a picture, nor the other way round
  assert.strictEqual(inscriptions.imageOf(reveal(envelope('image/png', Buffer.from('<html>not a picture</html>')))), null);
  assert.strictEqual(inscriptions.imageOf(reveal(envelope('text/plain', ART))), null);
  // SVG never reaches the renderer: it could name a file on this machine
  assert.strictEqual(inscriptions.imageOf(reveal(envelope('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="/etc/hostname"/></svg>')))), null);
  // a picture too large to decode safely
  const bomb = Buffer.from(ART); bomb.writeUInt32BE(30000, 16); bomb.writeUInt32BE(30000, 20);
  assert.strictEqual(inscriptions.imageOf(reveal(envelope('image/png', bomb))), null);
  // nothing to find, or nothing whole
  const cut = envelope('image/png', ART);
  for (const tx of [null, {}, { vin: [] }, { vin: [{}] }, { vin: [{ witness: ['aa'.repeat(64)] }] },
                    { vin: [{ witness: ['aa', 'zz-not-hex', 'c0'] }] }, reveal(Buffer.from('51', 'hex')),
                    reveal(cut.subarray(0, 12)), reveal(envelope('image/png', Buffer.alloc(0)))]) {
    assert.strictEqual(inscriptions.imageOf(tx), null);
  }
});

test('inscriptions: PNG, JPEG, GIF and WebP headers, and nothing else', () => {
  const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([64, 0, 32, 0]), Buffer.alloc(8)]);
  const jpeg = Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'),
    Buffer.from('ffc0001108', 'hex'), Buffer.from([0, 32, 0, 64]), Buffer.alloc(16)]);
  const webp = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBPVP8X', 'latin1'),
    Buffer.from([10, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([63, 0, 0, 31, 0, 0])]);
  assert.deepStrictEqual(inscriptions.sniff(gif), { mime: 'image/gif', width: 64, height: 32 });
  assert.deepStrictEqual(inscriptions.sniff(jpeg), { mime: 'image/jpeg', width: 64, height: 32 });
  assert.deepStrictEqual(inscriptions.sniff(webp), { mime: 'image/webp', width: 64, height: 32 });
  assert.deepStrictEqual(inscriptions.sniff(ART), { mime: 'image/png', width: 8, height: 6 });
  for (const b of [Buffer.alloc(0), Buffer.from('<svg/>'), Buffer.from('GIF89a'), Buffer.alloc(64), Buffer.from('ffd8ff', 'hex')]) {
    assert.strictEqual(inscriptions.sniff(b), null);
  }
});

const WEBP = Buffer.from('UklGRjIAAABXRUJQVlA4TCUAAAAvBcAAEJkyRPQ/NhHR/4BBtpEKdv5id/8MgzLIEzABJCKCAfQPAA==', 'base64');   // 6 x 4, lossless

test('WebP inscriptions become PNGs the renderer can draw', { skip: !webp.available() && '@cwasm/webp not installed' }, async () => {
  const found = inscriptions.imageOf(reveal(envelope('image/webp', WEBP)));
  assert.deepStrictEqual([found.mime, found.width, found.height], ['image/webp', 6, 4]);
  const raw = webp.decode(WEBP);
  assert.deepStrictEqual([raw.width, raw.height, raw.data.length, [...raw.data.subarray(4, 8)]], [6, 4, 96, [40, 0, 200, 255]]);
  // small art keeps every pixel; a large image is averaged down to about twice its square
  assert.deepStrictEqual(inscriptions.sniff(webp.toPng(WEBP, 111).data), { mime: 'image/png', width: 6, height: 4 });
  const flat = { width: 400, height: 200, data: Buffer.alloc(400 * 200 * 4, Buffer.from([10, 200, 30, 255])) };
  const small = webp.shrink(flat, 20);
  assert.deepStrictEqual([small.width, small.height, [...small.data.subarray(0, 4)], [...small.data.subarray(-4)]], [40, 20, [10, 200, 30, 255], [10, 200, 30, 255]]);
  assert.deepStrictEqual(inscriptions.sniff(webp.png(small)), { mime: 'image/png', width: 40, height: 20 });
  // bytes that only claim to be WebP cost nothing, and the decoder works afterwards
  assert.strictEqual(webp.toPng(Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8 nonsense nonsense nonsense', 'latin1'), 50), null);
  assert.strictEqual(webp.decode(WEBP).width, 6);
  // and it reaches the picture as a PNG
  const txid = 'e7'.repeat(32);
  const { server, target } = await backend((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(reveal(envelope('image/webp', WEBP)))); });
  try {
    const { images, complete } = await snapshot.gatherImages(target, [{ txid, vsize: 99201, flags: 8796160151561 }], Date.now() + 3000);
    assert.ok(complete);
    assert.deepStrictEqual([images.get(txid).mime, images.get(txid).width, images.get(txid).height], ['image/png', 6, 4]);
  } finally { server.close(); }
});

test('layout: the page\'s packing, and where the page puts the first square', () => {
  assert.deepStrictEqual([100, 141, 300, 600, 99201, 2e6].map((v) => layout.unitsFor(v)), [1, 1, 2, 2, 28, 86]);
  const grid = layout.pack([{ vsize: 99201 }, { vsize: 99201 }, { vsize: 99201 }, { vsize: 140 }, { vsize: 140 }, { vsize: 140 }, { vsize: 99201 }]);
  assert.deepStrictEqual(grid, [{ x: 0, y: 0, s: 28 }, { x: 28, y: 0, s: 28 }, { x: 56, y: 0, s: 28 },
    { x: 84, y: 0, s: 1 }, { x: 85, y: 0, s: 1 }, { x: 84, y: 1, s: 1 }, { x: 0, y: 28, s: 28 }]);
  // a pending block starts top right, a mined block bottom left; neighbours never touch
  assert.deepStrictEqual(layout.place(grid[0], 344, 'left', true), { left: 232, top: 0, side: 111 });
  assert.deepStrictEqual(layout.place(grid[0], 344, 'top', false), { left: 0, top: 232, side: 111 });
  assert.deepStrictEqual(layout.place(grid[1], 344, 'top', false), { left: 112, top: 232, side: 111 });
  // no two squares of a busy block share a cell
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const txs = Array.from({ length: 2500 }, () => ({ vsize: 110 + Math.floor(rnd() * rnd() * rnd() * 20000) }));
  const taken = new Set();
  for (const q of layout.pack(txs)) {
    assert.ok(q.x >= 0 && q.x + q.s <= layout.RESOLUTION);
    for (let x = q.x; x < q.x + q.s; x++) for (let y = q.y; y < q.y + q.s; y++) {
      assert.ok(!taken.has(x * 4096 + y), `cell ${x},${y} used twice`);
      taken.add(x * 4096 + y);
    }
  }
});

test('the page card: wording as the page has it', () => {
  const f = page._format;
  assert.deepStrictEqual([0.2064, 0.999, 1.909, 104.03, 0].map((v) => f.fee(v, true)), ['0.21', '1.00', '2', '104', '0']);
  assert.deepStrictEqual([0.2064, 4.7958, 60.94, 33.83, 104.03, 1234.5].map((v) => f.fee(v)), ['0.21', '4.80', '60.9', '33.8', '104', '1,235']);
  assert.deepStrictEqual([285, 1617872, 3740000, 1600000, 2000000, 112100000].map((v) => f.bytes(v)), ['285 B', '1.62 MB', '3.74 MB', '1.6 MB', '2 MB', '112.1 MB']);
  assert.strictEqual(f.bytes(3993071, 'WU'), '3.99 MWU');
  assert.deepStrictEqual([0.0138, 99.13, 1055.4].map(f.usd), ['$0.01', '$99.13', '$1,055']);
  assert.deepStrictEqual([630434, 2 * 630434, 5 * 630434, 20000].map(f.until), ['In ~10 minutes', 'In ~21 minutes', 'In ~52 minutes', 'In ~1 minute']);
  assert.deepStrictEqual([20, 61, 240, 7300].map(f.since), ['Just now', '1 minute ago', '4 minutes ago', '2 hours ago']);
  assert.deepStrictEqual([page.pendingTitle(0, QUEUE[0]), page.pendingTitle(1, QUEUE[1]), page.pendingTitle(7, QUEUE[7]), page.pendingTitle(7, QUEUE[2])],
    ['Next block', 'Mempool block 2', 'Stack of 34 mempool blocks', 'Mempool block 8']);
  // the lowest fee level is the page's green; a transaction an hour old is faded towards the background
  assert.strictEqual(page.squareColor({ fee: 21, vsize: 100 }, 1000), '#007d3d');
  assert.strictEqual(page.squareColor({ fee: 21, vsize: 100, time: 1000 }, 1000 + 3600), '#06462a');
  assert.strictEqual(page.stripColor(0.21), '#007d3d');
  assert.strictEqual(page.stripColor(33.8), '#aa7d0f');
});

// A stand-in for the mempool backend, websocket included. `tag` keeps one
// stand-in's block and transactions apart from another's (pictures and
// decoded images are remembered across requests).
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const INSCRIBED = 8796160151561, PLAIN = 1099511628810;   // flags as the backend sends them
function standIn(tag, o = {}) {
  const height = o.height || 981123, tip = o.tip || height + 100;
  const hash = (h) => (h === height ? tag.repeat(4) + HASH.slice(8) : '0'.repeat(58) + h.toString(16).padStart(6, '0'));
  const now = Math.floor(Date.now() / 1000);
  const block = (h) => ({ id: hash(h), height: h, timestamp: now - (tip - h) * 600, tx_count: 3000 + (h % 7) * 100, size: 1600000 + (h % 5) * 90000,
    weight: 3992978, extras: { pool: { id: 111, name: 'Foundry USA', slug: 'foundryusa' }, medianFee: 1.2029718, totalFees: 5373715,
      feeRange: [0.2057, 1, 1.004, 1.94, 2.92, 4.8, 104.03] } });
  const txid = (i) => tag + i.toString(16).padStart(62, '0');
  // three artworks, an inscription that is text, one too small to show, and ordinary transactions
  const txs = [];
  for (let i = 0; i < 3; i++) txs.push({ txid: txid(i), fee: 20833, vsize: 99201.25, value: 1000, rate: 0.21, flags: INSCRIBED, time: now - 900 });
  txs.push({ txid: txid(3), fee: 150, vsize: 500, value: 546, rate: 0.3, flags: INSCRIBED, time: now - 300 });
  txs.push({ txid: txid(4), fee: 40, vsize: 150, value: 546, rate: 0.27, flags: INSCRIBED, time: now - 300 });
  for (let i = 5; i < 60; i++) txs.push({ txid: txid(i), fee: 300 + i * 40, vsize: 140 + i * 30, value: 50000, rate: (300 + i * 40) / (140 + i * 30), flags: PLAIN, time: now - 120 });
  const calls = { ws: 0, tx: 0, summary: 0 };
  const json = (res, v) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
  const server = http.createServer((req, res) => {
    const u = req.url;
    let m;
    if (u === `/api/v1/block/${hash(height)}`) return json(res, block(height));
    if (u === `/api/v1/block-height/${height}`) { res.writeHead(200); return res.end(hash(height)); }
    if (u === `/api/v1/block/${hash(height)}/summary` && !o.noSummary) { calls.summary++; return json(res, txs); }
    if ((m = /^\/api\/v1\/blocks\/(\d+)$/.exec(u))) { const from = Math.min(+m[1], tip); return json(res, Array.from({ length: 15 }, (_, i) => block(from - i))); }
    if (u === '/api/v1/blocks/tip/height') { res.writeHead(200); return res.end(String(tip)); }
    if (u.startsWith('/api/v1/historical-price')) return json(res, { prices: [{ time: now, USD: 47384 }], exchangeRates: {} });
    if (u === '/api/v1/fees/mempool-blocks') return json(res, QUEUE);
    if (u === '/api/v1/difficulty-adjustment') return json(res, { adjustedTimeAvg: 630434, timeOffset: 0 });
    if ((m = /^\/api\/v1\/tx\/([0-9a-f]{64})$/.exec(u))) {
      calls.tx++;
      const i = parseInt(m[1].slice(2), 16);
      return json(res, i < 3 ? reveal(envelope('image/png', ART)) : i === 3 ? reveal(envelope('text/plain', Buffer.from('gm'))) : { vin: [{ witness: ['aa'.repeat(64)] }] });
    }
    res.writeHead(404); res.end('not found');
  });
  server.on('upgrade', (req, socket) => {
    if (o.noWs) return socket.destroy();
    calls.ws++;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64') + '\r\n\r\n');
    const say = (v) => {
      const body = Buffer.from(JSON.stringify(v));
      const head = body.length < 126 ? Buffer.from([0x81, body.length])
        : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
          : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([body.length >>> 24, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255])]);
      socket.write(Buffer.concat([head, body]));
    };
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {   // client frames: masked, and short enough here for the 7 and 16 bit lengths
        if (buf.length < 2) return;
        let len = buf[1] & 127, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len));
        for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
        const opcode = buf[0] & 15;
        buf = buf.subarray(at + 4 + len);
        if (opcode === 8) return socket.destroy();
        if (opcode !== 1) continue;
        const msg = JSON.parse(body.toString());
        if (msg.action === 'init') say({ 'mempool-blocks': QUEUE, blocks: Array.from({ length: 8 }, (_, i) => block(tip - 7 + i)), da: { adjustedTimeAvg: 630434, timeOffset: 0 }, conversions: { USD: 47384 } });
        if (Number.isInteger(msg['track-mempool-block'])) {
          say({ 'projected-block-transactions': { index: msg['track-mempool-block'], sequence: 1,
            blockTransactions: txs.map((t) => [t.txid, t.fee, t.vsize, t.value, t.rate, t.flags, t.time]) } });
        }
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, hash: hash(height), height, tip, txs,
    target: { host: '127.0.0.1', port: server.address().port },
    close: () => { server.closeAllConnections(); server.close(); } })));
}
const hasWebSocket = typeof WebSocket === 'function';
const cannotDraw = (!p.canRender() && 'resvg not installed') || (!hasWebSocket && 'this Node has no WebSocket client');

test('a pending block is read whole over the websocket, images and all', { skip: !hasWebSocket && 'this Node has no WebSocket client' }, async () => {
  const b = await standIn('a1');
  try {
    const s = await snapshot.pendingSnapshot(b.target, 1);
    assert.strictEqual(s.kind, 'pending');
    assert.strictEqual(s.txs.length, 60);
    assert.deepStrictEqual(s.txs[0], { ...b.txs[0], acc: false });
    assert.strictEqual(s.pending.length, 8);
    assert.deepStrictEqual(s.mined.map((x) => x.height), Array.from({ length: 8 }, (_, i) => b.tip - i), 'newest first');
    assert.strictEqual(s.price, 47384);
    assert.deepStrictEqual([...s.images.keys()].sort(), b.txs.slice(0, 3).map((t) => t.txid), 'the three artworks, not the text, not the plain ones');
    assert.ok(s.complete);
    assert.strictEqual(b.calls.tx, 4, 'only inscriptions big enough to show are fetched');
    // the same transactions again cost nothing
    await snapshot.pendingSnapshot(b.target, 1);
    assert.strictEqual(b.calls.tx, 4);
  } finally { b.close(); }
  const silent = await standIn('a2', { noWs: true });
  try { await assert.rejects(snapshot.pendingSnapshot(silent.target, 1, { liveTimeoutMs: 1500 })); } finally { silent.close(); }
});

test('the page card: the same margin on both sides, the page\'s title, the art in its squares', { skip: cannotDraw }, async () => {
  // the panel and the rule keep one margin left, right and below; the block picture one inset inside the panel
  assert.strictEqual(page.PANEL.x, page.M);
  assert.strictEqual(page.W - (page.PANEL.x + page.PANEL.w), page.M);
  assert.strictEqual(page.H - (page.PANEL.y + page.PANEL.h), page.M);
  const inset = page.GRAPH_Y - page.PANEL.y;
  assert.strictEqual(page.PANEL.x + page.PANEL.w - (page.GRAPH_X + page.GRAPH), inset);
  assert.strictEqual(page.PANEL.y + page.PANEL.h - (page.GRAPH_Y + page.GRAPH), inset);
  assert.strictEqual(page.TABLE.x - page.PANEL.x, inset);
  assert.strictEqual(page.GRAPH % layout.RESOLUTION, 0, 'a whole number of pixels to a grid unit');

  const b = await standIn('b1', { height: 981500, tip: 981501 });
  try {
    const pending = await snapshot.pendingSnapshot(b.target, 1);
    const svg = page.pageSvg(pending);
    assert.ok(svg.includes('>Mempool block 2</text>'));
    assert.match(svg, /explore\.block\.space · \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC/);
    assert.ok(svg.includes(`<rect x="${page.M}" y="170" width="${page.W - 2 * page.M}" height="3" fill="#ffffff"/>`), 'the rule spans margin to margin');
    assert.strictEqual(svg.split(`data:image/png;base64,${ART.toString('base64')}`).length - 1, 3, 'each artwork in its square');
    for (const words of ['Median fee', 'Fee span', 'Total fees', 'Transactions', '% Weight', '824 transactions', 'In ~21 minutes', '(34 blocks)', String(b.tip), 'Foundry USA']) {
      assert.ok(svg.includes(words), words);
    }
    const drawn = await p.toPng(svg);
    assert.deepStrictEqual(pngInfo(drawn), { width: 1200, height: 630 });
    assert.ok(drawn.length < 600 * 1024, `${drawn.length} bytes`);

    // a mined block near the tip: its own title and figures, clock times, the queue beside it
    const mined = await snapshot.minedSnapshot(b.target, b.hash);
    assert.deepStrictEqual([mined.tip, mined.confirmations, mined.images.size, mined.complete], [981501, 2, 3, true]);
    const view = page.pageSvg(mined);
    for (const words of ['>Block 981500</text>', 'Hash', 'Timestamp', 'Weight', 'Miner', '3.99 MWU', ' UTC', 'In ~10 minutes']) assert.ok(view.includes(words), words);
    assert.ok(!view.includes(' ago<'), 'a mined block\'s card tells times by the clock');
    assert.deepStrictEqual(pngInfo(await p.toPng(view)), { width: 1200, height: 630 });
  } finally { b.close(); }
});

test('pictures over HTTP: a mined block, a pending block, and what is served when the backend cannot be read', { skip: cannotDraw }, async () => {
  const settled = await standIn('c1');                                        // a hundred blocks deep
  const fresh = await standIn('c2', { height: 981700, tip: 981702 });          // two blocks deep
  const bare = await standIn('c3', { height: 981800, noSummary: true, noWs: true });
  const serve = (b) => backend((req, res) => { if (!p.serveImage(req, res, b.target, {})) { res.writeHead(418); res.end(); } });
  const get = (front, url, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ ...front.target, path: url, method }, (r) => {
      const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
  const fronts = [await serve(settled), await serve(fresh), await serve(bare)];
  try {
    // mined and settled: kept for good, one picture however it is asked for
    const block = await get(fronts[0], `/og/block/${settled.hash}.png?v=2`);
    assert.strictEqual(block.status, 200);
    assert.strictEqual(block.headers['content-type'], 'image/png');
    assert.match(block.headers['cache-control'], /immutable/);
    assert.deepStrictEqual(pngInfo(block.body), { width: 1200, height: 630 });
    assert.ok((await get(fronts[0], `/og/block/${settled.hash}.png?v=other`)).body.equals(block.body), 'a second URL for the same block is the same picture');
    assert.deepStrictEqual([settled.calls.summary, settled.calls.tx, settled.calls.ws], [1, 4, 0], 'built once, without the websocket');
    // mined a moment ago: its neighbours and the queue are still moving
    assert.strictEqual((await get(fronts[1], `/og/block/${fresh.hash}.png?v=2`)).headers['cache-control'], 'public, max-age=120');
    // pending, named by its moment: kept for good; without a moment in the URL: a minute
    const token = p.momentNow().toString(36);
    const pending = await get(fronts[0], `/og/mempool-block/1.png?v=2&t=${token}`);
    assert.strictEqual(pending.status, 200);
    assert.match(pending.headers['cache-control'], /immutable/);
    assert.deepStrictEqual(pngInfo(pending.body), { width: 1200, height: 630 });
    assert.ok(!pending.body.equals(block.body));
    assert.strictEqual((await get(fronts[0], '/og/mempool-block/5.png')).headers['cache-control'], 'public, max-age=60');
    // the backend cannot say what is in the block: the plain cards, never kept
    const plainBlock = await get(fronts[2], `/og/block/${bare.hash}.png?v=2`);
    assert.deepStrictEqual([plainBlock.status, plainBlock.headers['cache-control']], [200, 'no-store']);
    assert.deepStrictEqual(pngInfo(plainBlock.body), { width: 1200, height: 630 });
    const plainPending = await get(fronts[2], `/og/mempool-block/2.png?v=2&t=${token}`);
    assert.deepStrictEqual([plainPending.status, plainPending.headers['cache-control']], [200, 'no-store']);
    // and the rest as before
    const missing = await get(fronts[0], `/og/block/${'f'.repeat(64)}.png`);
    assert.strictEqual(missing.status, 404);
    assert.match(missing.headers['cache-control'], /no-store/);
    assert.strictEqual((await get(fronts[0], '/og/mempool-block/2.png', 'POST')).status, 405);
    const head = await get(fronts[0], `/og/block/${settled.hash}.png`, 'HEAD');
    assert.deepStrictEqual([head.status, head.body.length], [200, 0]);
    assert.strictEqual((await get(fronts[0], '/og/default.png')).status, 200);
    assert.strictEqual((await get(fronts[0], '/og/nothing.png')).status, 418, 'not ours: left to the static server');
  } finally { for (const f of fronts) f.server.close(); settled.close(); fresh.close(); bare.close(); }
});

test('a preview fetcher\'s page request starts the picture; anyone else\'s does not', { skip: cannotDraw }, async () => {
  const b = await standIn('d1');
  const front = await backend((req, res) => { if (!p.serveImage(req, res, b.target, {})) { res.writeHead(418); res.end(); } });
  const settle = async (want) => { for (let i = 0; i < 100 && b.calls.ws < want; i++) await new Promise((r) => setTimeout(r, 30)); };
  try {
    const browser = await p.cardForRequest('/mempool-block/3', LOCALES, b.target, { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0' });
    assert.strictEqual(browser.title, 'Mempool block 4');
    await new Promise((r) => setTimeout(r, 150));
    assert.strictEqual(b.calls.ws, 0, 'a reader\'s visit builds nothing');
    const card = await p.cardForRequest('/mempool-block/3', LOCALES, b.target, { userAgent: 'Twitterbot/1.0' });
    await settle(1);
    assert.strictEqual(b.calls.ws, 1, 'the picture is under way before it is asked for');
    const url = card.image.replace('https://explore.block.space', '');
    const got = await new Promise((resolve, reject) => http.get({ ...front.target, path: url }, (r) => { r.resume(); r.on('end', () => resolve(r)); }).on('error', reject));
    assert.strictEqual(got.statusCode, 200);
    assert.strictEqual(b.calls.ws, 1, 'and is not built twice');
    for (const ua of ['facebookexternalhit/1.1', 'WhatsApp/2.23.20', 'TelegramBot (like TwitterBot)', 'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 (compatible; Discordbot/2.0)']) assert.ok(p.PREVIEW_AGENTS.test(ua), ua);
    for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', 'curl/8.5.0', '']) assert.ok(!p.PREVIEW_AGENTS.test(ua), ua);
  } finally { front.server.close(); b.close(); }
});
