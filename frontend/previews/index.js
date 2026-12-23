//
// Link previews for explore.block.space: what WhatsApp, Telegram and X show
// when someone pastes a block link. Loaded by ../serve-native.js.
//
// THE CARD IS A PICTURE OF THE PAGE (2026-12-23). A pasted block link shows
// what the page shows: the strip of blocks with the pointer under the open
// one, the figures, and the block itself with every inscription image in its
// transaction's square. pagecard.js draws it, snapshot.js gathers it.
//
//   /block/<hash|height>   a mined block is fixed, and so is its picture once
//                          it is six blocks deep and its neighbours are final;
//                          until then the picture is kept two minutes.
//   /mempool-block/<n>     a position in the queue, refilled every few
//                          seconds. Its card is a DATED picture of the moment
//                          the link was shared: the image URL carries a time
//                          token, so each share gets its own picture and a
//                          client's cache never mixes two moments. The time
//                          is printed on the picture and in the description.
//
// A PREVIEW IS CACHED BY THE CLIENT, for days, keyed on the URL. A pending
// block's card therefore goes on showing the moment it was made, long after
// the block is mined: that is why it says when that was.
//
// When the backend cannot be read the old cards are served instead (figures
// only for a mined block, the position only for a pending one), uncached.
//
// The tags go into the page for EVERY visitor, not only for known crawlers:
// WhatsApp fetches the page from the sender's own phone, so there is no
// crawler address or reliable user agent to detect.
//
// Images are SVG rasterised by @resvg/resvg-js (previews/node_modules,
// installed by tools/autodeploy.sh). If it is missing the server still runs:
// pages keep the default card from index.html. The other dependency,
// @cwasm/webp, decodes WebP inscriptions (webp.js); without it their squares
// stay plain.
// Reading a pending block needs Node's own WebSocket client (Node 22+).
//
// The page <title> and <meta name="description"> are left alone on purpose:
// the Angular SeoService reads both at boot as its base strings, and a
// per-block value there would leak into every later page of the session.

const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getJson, pendingSnapshot, minedSnapshot, PENDING_SLOTS } = require('./snapshot');
const page = require('./pagecard');

const ORIGIN = (process.env.SITE_ORIGIN || 'https://explore.block.space').replace(/\/+$/, '');
const SITE   = 'explore.block.space';
// Bump when a card's DESIGN changes: it is part of every image URL, and a new
// URL is the only thing that gets past a client's cached preview.
const DESIGN = '2';
// The default image is a committed file named in index.html: its version moves
// only when that file is redrawn (and index.mempool.html with it).
const DEFAULT_IMAGE_VERSION = '1';
const W = 1200, H = 630;
const DEFAULT_IMAGE = '/resources/previews/explore-block-space.png';
const MAX_BLOCK_BYTES = 4000000;   // 4,000,000 weight units, all witness
const LOOKUP_TIMEOUT_MS = 1500;    // a page is never held longer than this for its card
const MOMENT_S = 20;               // pending pictures: shares within this many seconds get the same one
const SETTLED_DEPTH = 6;           // blocks on top before a mined block's picture is kept for good
// Who fetches a page only to build a preview. Used for ONE thing: starting the
// picture while the page is still being answered, so it is ready when they
// ask for it. Nothing is hidden from anyone else: the tags are in every page.
const PREVIEW_AGENTS = /twitterbot|facebookexternalhit|facebot|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|pinterest|redditbot|mastodon|bluesky|iframely|embedly|skypeuripreview|vkshare|signal/i;

// ---------------------------------------------------------------- routes

// '/block/<hash>', '/block/<height>', '/mempool-block/<n>', with or without a
// locale prefix. Mainnet only: /testnet4/block/… and the rest fall through.
function parseRoute(url, locales) {
  let segs;
  try { segs = decodeURIComponent((url || '/').split(/[?#]/)[0]).split('/').filter(Boolean); }
  catch (e) { return null; }
  if (segs.length && locales && locales.has(segs[0])) segs = segs.slice(1);
  if (segs.length !== 2) return null;
  const [kind, id] = segs;
  if (kind === 'block') {
    if (/^[0-9a-fA-F]{64}$/.test(id)) return { kind: 'block', hash: id.toLowerCase() };
    if (/^(0|[1-9][0-9]{0,7})$/.test(id)) return { kind: 'block', height: parseInt(id, 10) };
  }
  if (kind === 'mempool-block' && /^[0-9]$/.test(id) && +id < PENDING_SLOTS) {
    return { kind: 'pending', index: +id };
  }
  return null;
}

// '/og/block/<hash>.png', '/og/mempool-block/<n>.png', '/og/default.png'
function parseImageRoute(url) {
  const p = (url || '').split(/[?#]/)[0];
  let m;
  if ((m = /^\/og\/block\/([0-9a-f]{64})\.png$/.exec(p))) return { kind: 'block', hash: m[1] };
  if ((m = /^\/og\/mempool-block\/([0-7])\.png$/.exec(p))) {
    const t = /[?&]t=([0-9a-z]{1,9})(?:&|$)/.exec((url || '').split('#')[0]);
    return t ? { kind: 'pending', index: +m[1], token: t[1] } : { kind: 'pending', index: +m[1] };
  }
  if (p === '/og/default.png') return { kind: 'default' };
  return null;
}

// ---------------------------------------------------------------- block data

// What a card needs from a block, and nothing else.
function summarise(b) {
  const x = b.extras || {};
  return {
    hash: b.id, height: b.height, time: b.timestamp, txs: b.tx_count, size: b.size,
    pool: (x.pool && typeof x.pool.name === 'string' && x.pool.name !== 'Unknown') ? x.pool.name : null,
    medianFee: typeof x.medianFee === 'number' ? x.medianFee : null,
    totalFees: typeof x.totalFees === 'number' ? x.totalFees : null,
  };
}

const blocks  = new Map();   // hash -> summary. A mined block never changes.
const heights = new Map();   // height -> { hash, at }. Brief: the tip can reorg.
const BLOCKS_MAX = 2000, HEIGHT_TTL_MS = 10 * 60 * 1000;

function remember(map, key, value, max) {
  map.delete(key); map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}

// Resolves to a summary, or null when the block is unknown, the backend is
// down or it did not answer in time. Never rejects: a card is optional.
async function lookupBlock(backend, route, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  try {
    let hash = route.hash;
    if (!hash) {
      const hit = heights.get(route.height);
      if (hit && Date.now() - hit.at < HEIGHT_TTL_MS) hash = hit.hash;
      else {
        hash = await getJson(backend, `/api/v1/block-height/${route.height}`, timeoutMs, true);
        if (!/^[0-9a-f]{64}$/.test(hash)) return null;
        remember(heights, route.height, { hash, at: Date.now() }, BLOCKS_MAX);
      }
    }
    if (blocks.has(hash)) return blocks.get(hash);
    const left = deadline - Date.now();
    if (left <= 50) return null;
    const b = await getJson(backend, `/api/v1/block/${hash}`, left);
    if (!b || b.id !== hash || !Number.isInteger(b.height) || b.stale) return null;
    const s = summarise(b);
    remember(blocks, hash, s, BLOCKS_MAX);
    return s;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- wording

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const int   = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const day   = (t) => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const clock = (t) => { const d = new Date(t * 1000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };
// The explorer's own units: 1 MB = 1,000,000 bytes, two decimals.
function bytes(n) {
  if (n >= 999500) return `${(n / 1e6).toFixed(2)} MB`;   // 999,999 B is 1.00 MB, not "1000 kB"
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)} kB`;
  return `${n} B`;
}
// Sub-1 sat/vB rates keep two decimals (the fork's fee-rounding rule): a
// 0.19 median must not read as 0.
function rate(f) {
  if (f <= 0) return '0';
  if (f < 1) return f.toFixed(2).replace(/^1\.00$/, '1');
  if (f < 10) return f.toFixed(1).replace(/\.0$/, '');
  return int(f);
}
function btc(sats) {
  if (sats <= 0) return '0 BTC';
  const v = sats / 1e8;
  return `${v >= 1 ? v.toFixed(2) : v >= 0.001 ? v.toFixed(3) : v.toFixed(5)} BTC`;
}
function ordinal(n) {
  const t = n % 100, s = (t >= 11 && t <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return n + s;
}
const plural = (n, one, many) => `${int(n)} ${n === 1 ? one : many}`;

function pendingWords(index) {
  if (index === 0) {
    return { title: 'Next block', line: 'Live view of the transactions expected in the next Bitcoin block.' };
  }
  const last = index === PENDING_SLOTS - 1;
  return {
    title: `Pending block · ${ordinal(index + 1)} in line${last ? ' and beyond' : ''}`,
    line: 'Live view of the transactions waiting to be mined on Bitcoin.',
  };
}

// The queue of pending blocks, for a pending card's words. Kept a few seconds:
// it is asked for on every pending-block page view. Never rejects.
let queueHit = null;   // { at, key, value }
async function lookupQueue(backend, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const key = `${backend.host}:${backend.port}`;
  if (queueHit && queueHit.key === key && Date.now() - queueHit.at < 3000) return queueHit.value;
  try {
    const q = await getJson(backend, '/api/v1/fees/mempool-blocks', timeoutMs);
    const value = Array.isArray(q) && q.every((b) => b && b.blockVSize > 0 && Array.isArray(b.feeRange) && b.feeRange.length) ? q : null;
    queueHit = { at: Date.now(), key, value };
    return value;
  } catch (e) { return null; }
}

// Pending pictures are named by the moment they show: seconds / MOMENT_S, base 36.
const momentNow = () => Math.floor(Date.now() / 1000 / MOMENT_S);
// The moment a requested token stands for: its own while that is recent, else now.
function momentFor(token) {
  const now = momentNow();
  const m = /^[0-9a-z]{1,9}$/.test(token || '') ? parseInt(token, 36) : NaN;
  return (m <= now && m >= now - 3) ? m : now;
}

// The card as data: { title, description, url, image, alt }.
// `block` is a summary from lookupBlock; `canRender` is whether /og/ images work;
// `queue` is lookupQueue's answer, for a pending card (null: say only the position).
function cardFor(route, block, canRender, queue) {
  if (route.kind === 'block' && block) {
    const parts = [];
    if (block.pool) parts.push(`Mined by ${block.pool}`);
    parts.push(plural(block.txs, 'transaction', 'transactions'), bytes(block.size));
    if (block.medianFee !== null) parts.push(`median fee ${rate(block.medianFee)} sat/vB`);
    if (block.totalFees !== null) parts.push(`${btc(block.totalFees)} in fees`);
    parts.push(day(block.time));
    return {
      title: `Block ${int(block.height)}`,
      description: parts.join(' · '),
      url: `${ORIGIN}/block/${block.hash}`,
      image: canRender ? `${ORIGIN}/og/block/${block.hash}.png?v=${DESIGN}` : null,
      alt: `Bitcoin block ${int(block.height)} as explore.block.space shows it: ${bytes(block.size)} of blockspace used${block.pool ? `, mined by ${block.pool}` : ''}, each transaction a square, with the inscriptions they carry.`,
    };
  }
  if (route.kind === 'pending') {
    const w = pendingWords(route.index);
    const now = Math.floor(Date.now() / 1000);
    const image = canRender ? `${ORIGIN}/og/mempool-block/${route.index}.png?v=${DESIGN}&t=${momentNow().toString(36)}` : null;
    const b = queue && queue[route.index];
    if (!b) {
      return { title: w.title, description: w.line, url: `${ORIGIN}/mempool-block/${route.index}`, image,
               alt: `The queue of pending Bitcoin blocks, with the ${ordinal(route.index + 1)} highlighted.` };
    }
    const f = page._format, r = b.feeRange, when = `${f.utcClock(now)} on ${f.utcDay(now)}`;
    return {
      title: page.pendingTitle(route.index, b, PENDING_SLOTS),
      description: [`${plural(b.nTx, 'transaction', 'transactions')} waiting to be mined`, page._format.bytes(b.blockSize),
                    `median fee ~${f.fee(b.medianFee, true)} sat/vB`, `fee span ${f.fee(r[0])} - ${f.fee(r[r.length - 1])} sat/vB`,
                    `as of ${when}`].join(' · '),
      url: `${ORIGIN}/mempool-block/${route.index}`,
      image,
      alt: `The ${ordinal(route.index + 1)} pending Bitcoin block as explore.block.space showed it at ${when}: its place in the queue, its figures, and each transaction a square, with the inscriptions they carry.`,
    };
  }
  return null;
}

// ---------------------------------------------------------------- the page head

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function cardTags(card) {
  const image = card.image || `${ORIGIN}${DEFAULT_IMAGE}?v=${DEFAULT_IMAGE_VERSION}`;
  const alt = card.image ? card.alt : `${SITE}: a bar of blockspace with a claimed segment`;
  return [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE}" />`,
    `<meta property="og:title" content="${esc(card.title)}" />`,
    `<meta property="og:description" content="${esc(card.description)}" />`,
    `<meta property="og:url" content="${esc(card.url)}" />`,
    `<meta property="og:image" content="${esc(image)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${W}" />`,
    `<meta property="og:image:height" content="${H}" />`,
    `<meta property="og:image:alt" content="${esc(alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(card.title)}">`,
    `<meta name="twitter:description" content="${esc(card.description)}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
    `<meta name="twitter:image:alt" content="${esc(alt)}" />`,
  ];
}

// index.html with this route's card in place of the default one, and the two
// fixed-name scripts given a version. `card` may be null (default card kept);
// `versions` maps '/resources/config.js' -> hash and may be empty.
// Anything unexpected in the markup leaves that part of the page as it was.
function rewriteHead(html, card, versions) {
  let out = html;
  if (card) {
    const a = out.indexOf('<!-- META -->'), b = out.indexOf('<!-- END META -->');
    if (a !== -1 && b > a) {
      const kept = out.slice(a + '<!-- META -->'.length, b).split('\n')
        .filter((l) => l.trim() && !/(property="og:|name="twitter:)/.test(l));
      const lines = kept.concat(cardTags(card).map((t) => '  ' + t));
      out = out.slice(0, a) + '<!-- META -->\n' + lines.join('\n') + '\n  ' + out.slice(b);
      out = out.replace(/(<link id="canonical" rel="canonical" href=")[^"]*(")/, (m, p, q) => p + esc(card.url) + q);
    }
  }
  for (const [src, v] of Object.entries(versions || {})) {
    if (v) out = out.split(`src="${src}"`).join(`src="${src}?v=${v}"`);
  }
  return out;
}

// VERSIONED SCRIPT URLS. /resources/config.js and customize.js keep one name
// across builds, yet everything under /resources/ is served immutable for a
// year, so Cloudflare and every returning browser kept the old file (seen
// 2026-12-21: the edge still served a config.js four days stale). A ?v= of
// the file's hash makes a changed file a new URL. Recomputed when mtime moves.
const fileVersions = new Map();   // absolute path -> { mtime, v }
function scriptVersions(root) {
  const out = {};
  for (const src of ['/resources/config.js', '/resources/customize.js']) {
    const file = path.join(root, src);
    try {
      const mtime = fs.statSync(file).mtimeMs;
      let hit = fileVersions.get(file);
      if (!hit || hit.mtime !== mtime) {
        hit = { mtime, v: crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10) };
        fileVersions.set(file, hit);
      }
      out[src] = hit.v;
    } catch (e) { /* no such file: leave its URL bare */ }
  }
  return out;
}

// ---------------------------------------------------------------- the images

const C = { bg: '#0e100f', rule: '#383835', accent: '#3987e5', ink: '#ffffff', ink2: '#b9bcb8', ink3: '#82867f', slot: '#1c1f1d' };
const SANS = 'Ubuntu Sans', MONO = 'Ubuntu Sans Mono';
const PAD = 72;

const text = (x, y, s, o = {}) =>
  `<text x="${x}" y="${y}" font-family="${o.mono ? MONO : SANS}" font-size="${o.size || 32}" font-weight="${o.weight || 400}"` +
  ` fill="${o.fill || C.ink}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}${o.spacing ? ` letter-spacing="${o.spacing}"` : ''}>${esc(s)}</text>`;

// Shrink a line that would overrun its width. Ubuntu Sans averages a little
// over half an em per character; this only has to be safe, not exact.
const fit = (s, size, width, em = 0.56) => Math.min(size, Math.floor(width / (Math.max(1, s.length) * em)));

function frame(inner, right) {
  // The site's mark (favicon geometry): a bar of blockspace with a claimed segment.
  const mark = `<rect x="${PAD}" y="58" width="66" height="18" rx="3" fill="${C.rule}"/><rect x="${PAD}" y="58" width="18" height="18" rx="3" fill="${C.accent}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>${mark}` +
    text(PAD + 84, 77, SITE, { size: 30, fill: C.ink2 }) +
    (right ? text(W - PAD, 77, right, { size: 28, fill: C.ink3, anchor: 'end', mono: true }) : '') +
    inner + `</svg>`;
}

function blockSvg(b) {
  const used = Math.max(0, Math.min(1, b.size / MAX_BLOCK_BYTES));
  const barW = W - 2 * PAD, barY = 400, barH = 52;
  const segW = Math.max(barH / 2, Math.round(barW * used));
  const stats = [[int(b.txs), b.txs === 1 ? 'transaction' : 'transactions']];
  if (b.medianFee !== null) stats.push([`${rate(b.medianFee)} sat/vB`, 'median fee']);
  if (b.totalFees !== null) stats.push([btc(b.totalFees), 'total fees']);
  const colW = barW / 3;
  const height = int(b.height);
  // On the label's row, not the number's: a long pool name must not run into the height.
  const pool = b.pool && b.pool.length > 40 ? b.pool.slice(0, 39).trimEnd() + '…' : b.pool;
  const miner = pool ? `Mined by ${pool}` : '';
  return frame(
    text(PAD, 168, 'BLOCK', { size: 28, fill: C.ink3, spacing: 6, weight: 700 }) +
    text(PAD - 6, 296, height, { size: fit(height, 150, barW, 0.6), weight: 700 }) +
    (miner ? text(W - PAD, 168, miner, { size: fit(miner, 34, 760), fill: C.ink2, anchor: 'end' }) : '') +
    text(PAD, 380, `${bytes(b.size)} of blockspace`, { size: 32, weight: 700 }) +
    text(W - PAD, 380, 'of a 4 MB maximum', { size: 26, fill: C.ink3, anchor: 'end' }) +
    `<rect x="${PAD}" y="${barY}" width="${barW}" height="${barH}" rx="9" fill="${C.rule}"/>` +
    `<rect x="${PAD}" y="${barY}" width="${segW}" height="${barH}" rx="9" fill="${C.accent}"/>` +
    stats.map(([v, l], i) =>
      text(PAD + i * colW, 530, v, { size: 42, mono: true, weight: 600 }) +
      text(PAD + i * colW, 572, l, { size: 26, fill: C.ink3 })).join(''),
    `${day(b.time)} · ${clock(b.time)}`);
}

function pendingSvg(index) {
  const w = pendingWords(index);
  const big = index === 0 ? 'Next block' : `${ordinal(index + 1)} in line${index === PENDING_SLOTS - 1 ? ' and beyond' : ''}`;
  const size = 104, gap = (W - 2 * PAD - PENDING_SLOTS * size) / (PENDING_SLOTS - 1), y = 356;
  let slots = '';
  for (let i = 0; i < PENDING_SLOTS; i++) {
    const x = PAD + i * (size + gap), on = i === index;
    slots += `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="12" fill="${on ? C.accent : C.slot}" stroke="${on ? C.accent : C.rule}" stroke-width="2"/>` +
      text(x + size / 2, y + size / 2 + 13, String(i + 1), { size: 36, mono: true, weight: 600, anchor: 'middle', fill: on ? C.ink : C.ink3 });
  }
  return frame(
    text(PAD, 168, 'PENDING BLOCK', { size: 28, fill: C.ink3, spacing: 6, weight: 700 }) +
    text(PAD - 4, 280, big, { size: fit(big, 104, W - 2 * PAD - 40, 0.5), weight: 700 }) +
    slots +
    text(PAD, 530, w.line, { size: 30, fill: C.ink2 }) +
    text(PAD, 572, 'Not yet mined: its contents change until it is.', { size: 26, fill: C.ink3 }),
    'live');
}

function defaultSvg() {
  const barW = W - 2 * PAD;
  return frame(
    text(PAD - 4, 290, SITE, { size: 112, weight: 700 }) +
    text(PAD, 356, 'The Bitcoin block and transaction explorer of block.space.', { size: 36, fill: C.ink2 }) +
    `<rect x="${PAD}" y="440" width="${barW}" height="64" rx="11" fill="${C.rule}"/>` +
    `<rect x="${PAD}" y="440" width="${Math.round(barW * 6 / 22)}" height="64" rx="11" fill="${C.accent}"/>`,
    null);
}

// resvg is loaded on first use and its absence is remembered: the explorer
// must serve whether or not `npm ci` has run in this directory.
let resvg;
function renderer() {
  if (resvg === undefined) {
    try { resvg = require('@resvg/resvg-js'); }
    catch (e) { resvg = null; console.log(`previews: @resvg/resvg-js not installed (${e.code || e.message}); block cards fall back to the default image`); }
  }
  return resvg;
}
const canRender = () => !!renderer();

const FONT_DIR = path.join(__dirname, 'fonts');
const FONT_FILES = ['UbuntuSans-Regular.ttf', 'UbuntuSans-Bold.ttf', 'UbuntuSansMono-Regular.ttf', 'UbuntuSansMono-SemiBold.ttf',
  'LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf']
  .map((f) => path.join(FONT_DIR, f));

async function toPng(svg) {
  const r = renderer();
  if (!r) throw new Error('renderer unavailable');
  const image = await r.renderAsync(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: SANS } });
  return image.asPng();
}

// PICTURES. A picture is { png, cache }: `cache` is how long it stays true,
// 'forever', a number of seconds, or 0 for a stand-in drawn because the
// backend could not be read. Kept in memory newest last, so the edge asking
// again under another URL, or two crawlers at once, cost one build.
const pictures = new Map();   // key -> { png, cache, at }
let pictureBytes = 0;
const PICTURES_MAX = 400, PICTURES_MAX_BYTES = 64e6, STAND_IN_S = 15;
const BUILD_MAX_ACTIVE = 2, BUILD_MAX_WAITING = 40;
const inflight = new Map();
let active = 0;
const waiting = [];

function keepPicture(key, picture) {
  const old = pictures.get(key);
  if (old) pictureBytes -= old.png.length;
  pictures.delete(key);
  pictures.set(key, picture);
  pictureBytes += picture.png.length;
  while (pictures.size > PICTURES_MAX || (pictureBytes > PICTURES_MAX_BYTES && pictures.size > 1)) {
    const [first, value] = pictures.entries().next().value;
    pictureBytes -= value.png.length;
    pictures.delete(first);
  }
}
const stillTrue = (p) => p.cache === 'forever' || Date.now() - p.at < Math.max(p.cache, STAND_IN_S) * 1000;

// The picture under `key`, built by `build()` (-> { png, cache }) unless one
// that is still true is kept or already being built. At most BUILD_MAX_ACTIVE
// builds run at once: a build reads megabytes from the backend and rasterises.
function picture(key, build) {
  const hit = pictures.get(key);
  if (hit && stillTrue(hit)) return Promise.resolve(hit);
  if (inflight.has(key)) return inflight.get(key);
  if (waiting.length >= BUILD_MAX_WAITING) return Promise.reject(Object.assign(new Error('busy'), { busy: true }));
  const p = new Promise((resolve, reject) => {
    const run = () => {
      active++;
      Promise.resolve().then(build).then((made) => { const kept = { ...made, at: Date.now() }; keepPicture(key, kept); resolve(kept); }, reject)
        .finally(() => { active--; inflight.delete(key); const next = waiting.shift(); if (next) next(); });
    };
    if (active < BUILD_MAX_ACTIVE) run(); else waiting.push(run);
  });
  inflight.set(key, p);
  return p;
}

// A pending block at this moment; the position-only card if the queue cannot be read.
function pendingPicture(backend, index, moment, opts) {
  return picture(`p${index}:${moment}`, async () => {
    let snapshot;
    try { snapshot = await pendingSnapshot(backend, index, opts); }
    catch (e) { return { png: await toPng(pendingSvg(index)), cache: 0 }; }
    return { png: await toPng(page.pageSvg(snapshot)), cache: snapshot.complete ? 'forever' : 60 };
  });
}

// A mined block; its figures-only card if its transactions cannot be read.
// `block` is lookupBlock's summary: the block is known to exist.
function minedPicture(backend, block, opts) {
  return picture(`b${block.hash}`, async () => {
    let snapshot;
    try { snapshot = await minedSnapshot(backend, block.hash, opts); }
    catch (e) { return { png: await toPng(blockSvg(block)), cache: 0 }; }
    const settled = snapshot.complete && snapshot.tip !== null && snapshot.tip - snapshot.block.height >= SETTLED_DEPTH;
    return { png: await toPng(page.pageSvg(snapshot)), cache: settled ? 'forever' : 120 };
  });
}

const FOREVER = 'public, max-age=31536000, immutable';
const cacheHeader = (cache) => (cache === 'forever' ? FOREVER : cache > 0 ? `public, max-age=${cache}` : 'no-store');

// Answers /og/… requests. Returns false when the URL is not one of ours.
// opts.root: the built frontend's directory, for the mining-pool logos.
function serveImage(req, res, backend, opts = {}) {
  const route = parseImageRoute(req.url);
  if (!route) return false;
  const fail = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end(msg + '\n'); };
  if (req.method !== 'GET' && req.method !== 'HEAD') { fail(405, 'method not allowed'); return true; }
  if (!canRender()) {   // the page tags never point here in this state; be useful anyway
    res.writeHead(302, { location: `${DEFAULT_IMAGE}?v=${DEFAULT_IMAGE_VERSION}`, 'cache-control': 'no-store' }); res.end();
    return true;
  }
  (async () => {
    let made, cache;
    if (route.kind === 'block') {
      const block = await lookupBlock(backend, route, 8000);
      if (!block) return fail(404, 'no such block');
      made = await minedPicture(backend, block, opts);
      cache = made.cache;
    } else if (route.kind === 'pending') {
      made = await pendingPicture(backend, route.index, momentFor(route.token), opts);
      // a URL without a moment in it names no particular picture: never kept long
      cache = made.cache === 'forever' && !route.token ? 60 : made.cache;
    } else {
      made = await picture('default', async () => ({ png: await toPng(defaultSvg()), cache: 'forever' }));
      cache = made.cache;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': made.png.length, 'cache-control': cacheHeader(cache) });
    res.end(req.method === 'HEAD' ? undefined : made.png);
  })().catch((e) => fail(e.busy ? 503 : 500, e.busy ? 'busy' : 'render failed'));
  return true;
}

// The card for a page request, or null. Never rejects and never takes longer
// than the lookup timeout. opts.userAgent: when it is a preview fetcher's, the
// picture is started now so it is ready when they ask for it; opts.root as above.
async function cardForRequest(url, locales, backend, opts = {}) {
  const route = parseRoute(url, locales);
  if (!route) return null;
  const eager = canRender() && PREVIEW_AGENTS.test(opts.userAgent || '');
  if (route.kind === 'pending') {
    const card = cardFor(route, null, canRender(), await lookupQueue(backend));
    if (eager) pendingPicture(backend, route.index, momentNow(), opts).catch(() => {});
    return card;
  }
  const block = await lookupBlock(backend, route);
  if (!block) return null;
  if (eager) minedPicture(backend, block, opts).catch(() => {});
  return cardFor(route, block, canRender());
}

module.exports = {
  ORIGIN, DESIGN, DEFAULT_IMAGE, DEFAULT_IMAGE_VERSION, W, H,
  parseRoute, parseImageRoute, summarise, lookupBlock, lookupQueue, cardFor, cardForRequest, cardTags,
  rewriteHead, scriptVersions, blockSvg, pendingSvg, defaultSvg, toPng, canRender, serveImage,
  momentFor, momentNow, MOMENT_S, PREVIEW_AGENTS,
  _format: { int, bytes, rate, btc, ordinal, day, clock },
};
