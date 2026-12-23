//
// What a card is a picture of: one consistent look at a block, gathered from
// the mempool backend the page itself talks to.
//
//   pendingSnapshot   one websocket connection. The backend's first answer
//                     carries the strip (pending and recent blocks), the time
//                     estimate and the price; asking to track a pending block
//                     adds that block's transactions. The same messages the
//                     page draws itself from, taken at one instant.
//   minedSnapshot     plain requests: the block, its neighbours, its
//                     transactions, the price on its day.
//
// Then the inscription images: every transaction the backend flags as an
// inscription and whose square is big enough to show one is fetched whole and
// its envelope decoded (inscriptions.js; a WebP is turned into a PNG the
// renderer can draw, webp.js), largest squares first, until a deadline. What has not arrived by then stays a plain square, and the
// snapshot says so (`complete: false`) so the picture is not kept for good.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { imageOf } = require('./inscriptions');
const { unitsFor, RESOLUTION } = require('./layout');
const { GRAPH } = require('./pagecard');
const webp = require('./webp');

const PENDING_SLOTS = 8;
const INSCRIPTION_FLAG = 2 ** 26;          // TransactionFlags.inscription (filters.utils.ts)
const MAX_TILES = 200;                     // images fetched for one picture
const MIN_TILE_UNITS = 2;                  // a one-unit square is too small to show anything
const FETCHES = 6;                         // transactions fetched at a time
const MAX_TX_BYTES = 12e6;                 // a 4 MB witness is 8 MB of hex
const MAX_PICTURE_BYTES = 24e6;            // image bytes one picture may carry

// GET a backend path. Resolves to parsed JSON (or trimmed text with `asText`);
// rejects on a non-200, a timeout or a body over `maxBytes`.
function getJson(backend, apiPath, timeoutMs, asText, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: backend.host, port: backend.port, path: apiPath, timeout: timeoutMs }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(`${apiPath} -> ${r.statusCode}`)); }
      const chunks = [];
      let size = 0;
      r.on('data', (c) => { size += c.length; if (size > maxBytes) req.destroy(new Error('too large')); else chunks.push(c); });
      r.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (asText) return resolve(body.trim());
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${apiPath} timed out`)));
    req.on('error', reject);
  });
}
const optional = (p) => p.then((v) => v, () => null);

const isInscription = (flags) => Math.floor((flags || 0) / INSCRIPTION_FLAG) % 2 === 1;   // past 32 bits: no bitwise &

// The websocket's compressed transaction, opened out (common.utils.ts uncompressTx).
const stripped = (t) => ({ txid: t[0], fee: t[1], vsize: t[2], value: t[3], rate: t[4], flags: t[5], time: t[6], acc: !!t[7] });

// The page's own first two messages, over the backend's websocket: resolves to
// { pending, blocks, da, price, txs } for pending block `index`.
function liveView(backend, index, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') return reject(new Error('this Node has no WebSocket client'));
    let ws, done = false;
    const got = {};
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch (e) { /* already gone */ }
      if (err) return reject(err);
      resolve({ pending: got.pending, blocks: got.blocks, da: got.da || null, price: got.price || null, txs: got.txs });
    };
    const timer = setTimeout(() => finish(new Error('websocket timed out')), timeoutMs);
    try { ws = new WebSocket(`ws://${backend.host}:${backend.port}/`); } catch (e) { return finish(e); }
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ action: 'init' }));
      ws.send(JSON.stringify({ 'track-mempool-block': index }));
    });
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch (e) { return; }
      if (Array.isArray(m['mempool-blocks'])) got.pending = m['mempool-blocks'];
      if (Array.isArray(m.blocks)) got.blocks = m.blocks;
      if (m.da) got.da = m.da;
      if (m.conversions && m.conversions.USD > 0) got.price = m.conversions.USD;
      const p = m['projected-block-transactions'];
      if (p && p.index === index && Array.isArray(p.blockTransactions)) got.txs = p.blockTransactions.map(stripped);
      if (got.pending && got.blocks && got.txs) finish();
    });
    ws.addEventListener('error', () => finish(new Error('websocket failed')));
    ws.addEventListener('close', () => finish(new Error('websocket closed early')));
  });
}

// An inscription's image as the renderer can draw it, for a square `side`
// pixels across: PNG, JPEG and GIF as they are, WebP turned into a PNG
// (webp.js). Null when it cannot be drawn: the square then stays plain.
const UNIT_PX = GRAPH / RESOLUTION;
function drawable(image, side) {
  if (!image) return null;
  return image.mime === 'image/webp' ? webp.toPng(image.data, side) : image;
}

// Decoded images, newest last: a transaction met again (the next picture of the
// same pending block, or the block once mined) is not fetched a second time.
const decodedImages = new Map();   // txid -> image, or null for "carries none"
let decodedBytes = 0;
const DECODED_MAX_BYTES = 48e6, DECODED_MAX = 4000;
function keepImage(txid, image) {
  const old = decodedImages.get(txid);
  if (old) decodedBytes -= old.data.length;
  decodedImages.delete(txid);
  decodedImages.set(txid, image);
  if (image) decodedBytes += image.data.length;
  while (decodedImages.size > DECODED_MAX || decodedBytes > DECODED_MAX_BYTES) {
    const [first, value] = decodedImages.entries().next().value;
    if (value) decodedBytes -= value.data.length;
    decodedImages.delete(first);
  }
}

// txid -> image for the squares that will show one. Never rejects.
// Resolves to { images, complete }: complete is false when a transaction could
// not be fetched or the deadline came first.
async function gatherImages(backend, txs, deadline) {
  const images = new Map();
  const wanted = txs.filter((tx) => isInscription(tx.flags) && unitsFor(tx.vsize) >= MIN_TILE_UNITS)
    .sort((a, b) => b.vsize - a.vsize).slice(0, MAX_TILES);
  let complete = true, bytes = 0, next = 0;
  const take = (txid, image) => {
    if (!image) return;
    if (bytes + image.data.length > MAX_PICTURE_BYTES) return;
    bytes += image.data.length;
    images.set(txid, image);
  };
  const worker = async () => {
    while (next < wanted.length) {
      const tx = wanted[next++];
      if (decodedImages.has(tx.txid)) { take(tx.txid, decodedImages.get(tx.txid)); continue; }
      const left = deadline - Date.now();
      if (left <= 100) { complete = false; return; }
      try {
        const full = await getJson(backend, `/api/v1/tx/${tx.txid}`, left, false, MAX_TX_BYTES);
        const image = drawable(imageOf(full), unitsFor(tx.vsize) * UNIT_PX);
        keepImage(tx.txid, image);
        take(tx.txid, image);
      } catch (e) { complete = false; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCHES, wanted.length) }, worker));
  return { images, complete };
}

// Mining-pool logos, as the page serves them, for the labels under mined blocks.
function logos(root) {
  const cache = new Map();
  return (slug) => {
    if (!root || typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) return null;
    if (cache.has(slug)) return cache.get(slug);
    let uri = null;
    for (const name of [slug, 'default']) {
      try {
        const svg = fs.readFileSync(path.join(root, 'resources', 'mining-pools', `${name}.svg`));
        if (svg.length < 200000) { uri = `data:image/svg+xml;base64,${svg.toString('base64')}`; break; }
      } catch (e) { /* no such logo */ }
    }
    cache.set(slug, uri);
    return uri;
  };
}

const newestFirst = (blocks) => blocks.filter((b) => b && Number.isInteger(b.height)).sort((a, b) => b.height - a.height);

// Pending block `index` as the page shows it now. Rejects when the backend
// cannot say (down, still loading its mempool, no such block in the queue).
async function pendingSnapshot(backend, index, opts = {}) {
  const started = Date.now();
  const live = await liveView(backend, index, opts.liveTimeoutMs || 4000);
  if (!live.pending[index]) throw new Error(`no pending block ${index}`);
  const { images, complete } = await gatherImages(backend, live.txs, started + (opts.budgetMs || 7000));
  return {
    kind: 'pending', index, slots: PENDING_SLOTS, now: Math.floor(Date.now() / 1000), price: live.price,
    pending: live.pending, mined: newestFirst(live.blocks), da: live.da, txs: live.txs, images, complete,
    logo: logos(opts.root),
  };
}

// A mined block as its page shows it. Rejects when the block is unknown.
async function minedSnapshot(backend, hash, opts = {}) {
  const started = Date.now(), wait = opts.liveTimeoutMs || 4000;
  const block = await getJson(backend, `/api/v1/block/${hash}`, wait);
  if (!block || block.id !== hash || !Number.isInteger(block.height)) throw new Error('no such block');
  const [summary, around, tipText, history] = await Promise.all([
    getJson(backend, `/api/v1/block/${hash}/summary`, wait * 2, false, 8e6),
    optional(getJson(backend, `/api/v1/blocks/${block.height + 5}`, wait, false, 4e6)),
    optional(getJson(backend, '/api/v1/blocks/tip/height', wait, true)),
    optional(getJson(backend, `/api/v1/historical-price?currency=USD&timestamp=${block.timestamp}`, wait)),
  ]);
  const tip = /^\d+$/.test(tipText || '') ? parseInt(tipText, 10) : null;
  let mined = newestFirst(Array.isArray(around) ? around : []).filter((b) => b.id !== hash && b.height !== block.height);
  mined = newestFirst(mined.concat([block]));
  // the queue is part of the view only while this block is still near the tip
  let pending = null, da = null;
  if (tip !== null && mined[0].height === tip && tip - block.height <= 5) {
    [pending, da] = await Promise.all([
      optional(getJson(backend, '/api/v1/fees/mempool-blocks', wait)),
      optional(getJson(backend, '/api/v1/difficulty-adjustment', wait)),
    ]);
  }
  const txs = (Array.isArray(summary) ? summary : []).filter((t) => t && typeof t.txid === 'string' && t.vsize > 0);
  const { images, complete } = await gatherImages(backend, txs, started + (opts.budgetMs || 8000));
  const price = history && Array.isArray(history.prices) && history.prices[0] && history.prices[0].USD > 0 ? history.prices[0].USD : null;
  return {
    kind: 'block', block, tip, confirmations: tip !== null ? tip - block.height + 1 : null,
    now: Math.floor(Date.now() / 1000), price, mined, pending: Array.isArray(pending) ? pending : null, da,
    txs, images, complete, logo: logos(opts.root),
  };
}

module.exports = { PENDING_SLOTS, getJson, liveView, gatherImages, pendingSnapshot, minedSnapshot, isInscription, logos };
