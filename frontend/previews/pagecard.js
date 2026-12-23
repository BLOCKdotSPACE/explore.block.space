//
// The preview card as a picture of the page it links to.
//
// A pasted block link used to get a text card. It now gets what the page
// shows: the strip of blocks with the pointer under the one that is open,
// the title, the figures (and for a pending block the fee chart) on the left,
// and on the right the block itself with every inscription image in its
// transaction's square.
//
// Everything here is drawing: pageSvg() takes a snapshot (see snapshot.js)
// and returns SVG. The geometry and colours are the page's own, measured from
// its stylesheets (blockchain-blocks, mempool-blocks, mempool-block, styles.scss)
// and scaled to a 1200 x 630 card: the card is wider than the page view is,
// so the strip is drawn at two thirds size and the panel keeps the page's
// equal margin on both sides.

const { pack, place, RESOLUTION, BLOCK_VSIZE } = require('./layout');

const W = 1200, H = 630;
const M = 30;                      // the same margin left, right and below the panel
const FONT = 'Liberation Sans';    // what the page's font stack resolves to; shipped in fonts/

const C = {
  bg: '#000000', box: '#171c2a', stripe: '#0b1018', fg: '#ffffff', soft: '#babbbd', axis: '#6e7079',
  yellow: '#fff000', green: '#82fa00', link: '#00ddff', secondary: '#272f4e', primary: '#007cfa', alt: '#9339f4',
  pendingTop: '#403834', pendingSide: '#2d2825', pendingEmpty: '#554b45', minedTop: '#232838', minedSide: '#191c27',
  chart: '#d81b60', accelerated: '#8f5ff6',
};

// app.constants.ts: the fee-rate colour scale and where each colour starts (sat/vB)
const FEE_LEVELS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200,
  250, 300, 350, 400, 500, 600, 700, 800, 900, 1000, 1200, 1400, 1600, 1800, 2000];
const FEE_COLORS = ['007d3d', '557d00', '5d7d01', '637d02', '6d7d04', '757d05', '7d7d06', '867d08', '8c7d09', '957d0b',
  '9b7d0c', 'a67d0e', 'aa7d0f', 'b27d10', 'bb7d11', 'bf7d12', 'bf7815', 'bf7319', 'be6c1e', 'be6820', 'bd6125', 'bd5c28',
  'bc552d', 'bc4f30', 'bc4a34', 'bb4339', 'bb3d3c', 'bb373f', 'ba3243', 'b92b48', 'b9254b', 'b8214d', 'b71d4f', 'b61951',
  'b41453', 'b30e55', 'b10857', 'b00259', 'ae005b'];

// ---------------------------------------------------------------- geometry

const B = 84;                      // a cube's face; the page's is 125
const K = B / 125;
const FACE_TOP = 44;
const PITCH = 1.24 * B;            // one cube to the next
const EDGE = 0.32 * B;             // the divider to the nearest cube on either side
const RULE_Y = Math.round(FACE_TOP + 1.5 * B);   // the white rule the pointer stands on
const RULE_H = 3;
const PANEL = { x: M, y: 226, w: W - 2 * M, h: H - M - 226 };
const PAD = 15;
const GRAPH = RESOLUTION * 4;      // 344: four pixels a grid unit keeps every square crisp
const GRAPH_X = PANEL.x + PANEL.w - PAD - GRAPH, GRAPH_Y = PANEL.y + PAD;
const TABLE = { x: PANEL.x + PAD, y: PANEL.y + PAD, w: GRAPH_X - 24 - (PANEL.x + PAD) };
const VALUE_X = TABLE.x + 250;

// ---------------------------------------------------------------- wording

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const int = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fixed = (n, d) => { const [a, b] = n.toFixed(d).split('.'); return a.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (b ? '.' + b : ''); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
const utcClock = (t) => { const d = new Date(t * 1000); return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`; };
const utcDay = (t) => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const utcStamp = (t) => { const d = new Date(t * 1000); return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} UTC`; };

// The fee-rounding pipe. `whole` is the block views' '1.0-0': whole numbers,
// except that a rate between 0 and 1 keeps two decimals (0.21, not 0).
function fee(f, whole) {
  if (!(f >= 0)) return '-';
  if (whole) return (f > 0 && f < 1) ? f.toFixed(2) : int(f);
  if (f >= 100) return int(f);
  if (f < 10) return f.toFixed(2);
  return f.toFixed(1);
}
// The bytes pipe at two decimals: 1 MB = 1,000,000 B, no trailing zeros.
function bytes(n, unitB = 'B', k = 'k') {
  const r = (v) => String(Math.round(v * 100) / 100);
  if (n < 1e3) return `${r(n)} ${unitB}`;
  if (n < 1e6) return `${r(n / 1e3)} ${k}${unitB}`;
  if (n < 1e9) return `${r(n / 1e6)} M${unitB}`;
  return `${r(n / 1e9)} G${unitB}`;
}
function usd(v) {
  if (!(v >= 0)) return '';
  return Math.abs(v) >= 1000 ? '$' + int(v) : '$' + fixed(v, 2);
}
function since(seconds) {
  if (seconds < 60) return 'Just now';
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return `${d} days ago`;
}
function until(ms) {
  const m = Math.max(1, Math.floor(ms / 60000));
  if (m < 120) return `In ~${m} minute${m === 1 ? '' : 's'}`;
  return `In ~${Math.floor(m / 60)} hours`;
}
// The page's own title for a pending block.
function pendingTitle(index, block, slots = 8) {
  const stack = block ? Math.ceil(block.blockVSize / BLOCK_VSIZE) : 1;
  if (index === 0) return 'Next block';
  if (index === slots - 1 && stack > 1) return `Stack of ${stack} mempool blocks`;
  return `Mempool block ${index + 1}`;
}

// ---------------------------------------------------------------- svg helpers

const n1 = (v) => Math.round(v * 10) / 10;
const rect = (x, y, w, h, fill, extra = '') => `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" fill="${fill}"${extra}/>`;
const poly = (pts, fill) => `<polygon points="${pts.map((p) => `${n1(p[0])},${n1(p[1])}`).join(' ')}" fill="${fill}"/>`;

// One line of text. `runs` is a string or [[text, { size, fill, weight }], ...]:
// runs follow one another on the line, each with its own size and colour.
function text(x, y, runs, o = {}) {
  const size = o.size || 16;
  const head = `<text x="${n1(x)}" y="${n1(y)}" font-family="${FONT}" font-size="${n1(size)}" font-weight="${o.weight || 400}" fill="${o.fill || C.fg}"` +
    `${o.anchor ? ` text-anchor="${o.anchor}"` : ''} xml:space="preserve">`;
  if (typeof runs === 'string') return head + esc(runs) + '</text>';
  return head + runs.map(([s, r = {}]) =>
    `<tspan${r.size ? ` font-size="${n1(r.size)}"` : ''}${r.fill ? ` fill="${r.fill}"` : ''}${r.weight ? ` font-weight="${r.weight}"` : ''}>${esc(s)}</tspan>`).join('') + '</text>';
}
const clip = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

// ---------------------------------------------------------------- colours

const hex = (h) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
const STRIPE_RGB = hex(C.stripe.slice(1));

// A transaction's square: its fee-rate colour, faded by its age (the block
// views' default 'age' gradient), over the picture's background.
// `now` is the time the fade is measured from, in seconds.
function squareColor(tx, now) {
  let base;
  if (tx.acc) base = hex(C.accelerated.slice(1));
  else {
    const rate = Math.max(0, tx.fee / tx.vsize);
    const level = FEE_LEVELS.findIndex((l) => rate < l) - 1;
    base = hex(FEE_COLORS[level] || FEE_COLORS[FEE_COLORS.length - 1]);
  }
  const age = tx.time ? 0.8 * Math.tanh((1 / 15) * Math.log2(Math.max(1, 0.6 * ((now - tx.time) - 60)))) : 0;
  const a = Math.max(0, Math.min(1, 1 - age));
  return '#' + base.map((c, i) => Math.round(c * a + STRIPE_RGB[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
}

// The colour a pending block's face takes for one fee rate.
function stripColor(f) {
  const found = FEE_LEVELS.slice().reverse().findIndex((l) => f >= l);
  const level = found >= 0 ? FEE_LEVELS.length - found : found;
  return '#' + (FEE_COLORS[level - 1] || FEE_COLORS[FEE_COLORS.length - 1]);
}

// ---------------------------------------------------------------- the strip

let gradientId = 0;
function gradient(defs, stops, vertical) {
  const id = `g${++gradientId}`;
  defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="${vertical ? 1 : 0}">` +
    stops.map(([o, c]) => `<stop offset="${n1(Math.max(0, Math.min(100, o)))}%" stop-color="${c}"/>`).join('') + '</linearGradient>');
  return `url(#${id})`;
}

// A cube: the face at (x, y), its top and its left side, and five centred lines.
function cube(x, y, fill, top, side, lines) {
  const cx = x + B / 2;
  const sizes = [12, 11, 16, 10, 13], base = [23.2, 42.1, 69.1, 89.5, 111.8];
  return poly([[x - 0.16 * B, y - 0.192 * B], [x + 0.84 * B, y - 0.192 * B], [x + B, y], [x, y]], top) +
    poly([[x - 0.16 * B, y - 0.192 * B], [x, y], [x, y + B], [x - 0.16 * B, y + 0.808 * B]], side) +
    rect(x, y, B, B, fill) +
    lines.map((l, i) => (l ? text(cx, y + base[i] * K, l.s, { size: sizes[i] * K, anchor: 'middle', fill: l.fill, weight: (i === 2 || l.bold) ? 700 : 400 }) : '')).join('');
}

function pendingCube(defs, x, block, index, da) {
  const empty = Math.max(100 - block.blockVSize / BLOCK_VSIZE * 100, 0), used = 100 - empty;
  const range = (index === 0 ? block.feeRange.slice(0, -1) : block.feeRange).map(stripColor);
  const stops = [[0, C.pendingEmpty], [empty, C.pendingEmpty]];
  range.forEach((c, i) => {
    stops.push([i === 0 ? empty : (i / range.length * 100) * used / 100 + empty, i === 0 ? c : range[i - 1]]);
    stops.push([Math.round((i + 1) / range.length * 100) * used / 100 + empty, c]);
  });
  const r = block.feeRange;
  const when = block.blockVSize <= BLOCK_VSIZE
    ? { s: da ? until(da.adjustedTimeAvg * (index + 1) + (da.timeOffset || 0)) : '' }
    : { s: `(${Math.ceil(block.blockVSize / BLOCK_VSIZE)} blocks)`, bold: true };
  return cube(x, FACE_TOP, gradient(defs, stops, false), C.pendingTop, C.pendingSide, [
    { s: `~${fee(block.medianFee, true)} sat/vB` },
    { s: `${fee(r[0])} - ${fee(r[r.length - 1])} sat/vB`, fill: C.yellow },
    { s: bytes(block.blockSize) },
    { s: `${int(block.nTx)} transaction${block.nTx === 1 ? '' : 's'}` },
    when,
  ]);
}

// `clock`: how the cube tells its time, 'ago' (against `now`) or 'utc'.
function minedCube(defs, x, block, now, clock, logo) {
  const e = block.extras || {};
  const free = Math.max(0, 100 - (block.weight / 4000000) * 100);
  const fill = gradient(defs, [[0, C.secondary], [free, C.secondary], [free, C.alt], [100, C.primary]], true);
  const r = Array.isArray(e.feeRange) && e.feeRange.length ? e.feeRange : null;
  const cx = x + B / 2;
  let out = text(cx - 12 * K, FACE_TOP - 39 * K, String(block.height), { size: 16 * K, fill: C.link, anchor: 'middle' }) +
    cube(x, FACE_TOP, fill, C.minedTop, C.minedSide, [
      typeof e.medianFee === 'number' ? { s: `~${fee(e.medianFee, true)} sat/vB` } : null,
      r ? { s: `${fee(r[0])} - ${fee(r[r.length - 1])} sat/vB`, fill: C.yellow } : null,
      { s: bytes(block.size) },
      { s: `${int(block.tx_count)} transaction${block.tx_count === 1 ? '' : 's'}` },
      { s: clock === 'utc' ? utcClock(block.timestamp) : since(now - block.timestamp) },
    ]);
  const pool = e.pool && typeof e.pool.name === 'string' ? e.pool : null;
  if (pool) {
    const size = 12 * K, name = clip(pool.name, 16);
    const image = logo ? logo(pool.slug) : null;
    const mark = image ? 15 * K : 0, gap = image ? 4 * K : 0;
    const width = mark + gap + name.length * size * 0.58;
    const left = cx - width / 2, baseline = FACE_TOP + B + 24 * K;
    if (image) out += `<image x="${n1(left)}" y="${n1(baseline - mark * 0.82)}" width="${n1(mark)}" height="${n1(mark)}" href="${image}"/>`;
    out += text(left + mark + gap, baseline, name, { size, weight: 700 });
  }
  return out;
}

// The strip: pending blocks left of the divider, mined blocks right of it,
// newest nearest the divider, and the pointer under the block that is open.
function strip(defs, s) {
  let out = '', pointer = null, divider = null;
  const pendingAt = (i) => divider - EDGE - i * PITCH - B;
  if (s.kind === 'pending') {
    divider = Math.round(0.73 * W);
    (s.mined || []).forEach((b, j) => {
      const x = divider + EDGE + j * PITCH;
      if (x < W + 0.2 * B) out += minedCube(defs, x, b, s.now, 'ago', s.logo);
    });
    pointer = { cx: pendingAt(s.index) + B / 2, wide: true };
  } else {
    // the open block in the middle; newer blocks to its left, older to its right
    const mine = W / 2 - B / 2;
    for (const b of s.mined || []) {
      const x = mine + (s.block.height - b.height) * PITCH;
      if (x > -B && x < W + 0.2 * B) out += minedCube(defs, x, b, s.now, 'utc', s.logo);
    }
    const tip = (s.mined || [])[0];
    if (tip && s.pending && s.pending.length && tip.height === s.tip) divider = mine + (s.block.height - tip.height) * PITCH - EDGE;
    pointer = { cx: W / 2, wide: false };
  }
  if (divider !== null) {
    (s.pending || []).forEach((b, i) => { if (pendingAt(i) > -B) out += pendingCube(defs, pendingAt(i), b, i, s.da); });
    out += `<line x1="${n1(divider)}" y1="${n1(FACE_TOP - 45 * K)}" x2="${n1(divider)}" y2="${n1(FACE_TOP + 152 * K)}" stroke="${C.fg}" stroke-width="2" stroke-dasharray="${n1(14 * K)} ${n1(13 * K)}"/>`;
  }
  // the pointer: 0.3 of a block for a pending block, 0.2 for a mined one, as on the page
  const half = (pointer.wide ? 0.3 : 0.2) * B;
  out += poly([[pointer.cx, RULE_Y - half], [pointer.cx + half, RULE_Y + 0.5], [pointer.cx - half, RULE_Y + 0.5]], C.fg);
  out += rect(M, RULE_Y, W - 2 * M, RULE_H, C.fg);
  return out;
}

// ---------------------------------------------------------------- the panel's left side

// rows: [{ label, runs } | { label, bar: { part, text } }]
function table(defs, rows, rowHeight) {
  let out = '';
  rows.forEach((row, i) => {
    const y = TABLE.y + i * rowHeight, baseline = y + rowHeight / 2 + 6;
    if (i % 2 === 0) out += rect(TABLE.x, y, TABLE.w, rowHeight, C.stripe);
    out += text(TABLE.x + 12, baseline, row.label, { size: 17 });
    if (row.bar) {
      const w = 264, h = 16, by = y + (rowHeight - h) / 2 + 1;
      const part = Math.max(0, Math.min(1, row.bar.part));
      const id = `c${++gradientId}`;
      defs.push(`<clipPath id="${id}"><rect x="${VALUE_X}" y="${n1(by)}" width="${w}" height="${h}" rx="4"/></clipPath>`);
      out += `<g clip-path="url(#${id})">` + rect(VALUE_X, by, w, h, C.secondary) +
        rect(VALUE_X, by, w * part, h, gradient(defs, [[0, C.primary], [100, C.alt]], false)) + '</g>' +
        text(VALUE_X + w / 2, by + 12, row.bar.text, { size: 12, anchor: 'middle' });
    } else out += text(VALUE_X, baseline, row.runs, { size: 17 });
  });
  return out;
}

const unit = (s) => [' ' + s, { size: 12, fill: C.soft }];
const fiat = (s) => (s ? ['   ' + s, { size: 13, fill: C.green }] : ['', {}]);

function pendingRows(s) {
  const b = s.pending[s.index], r = b.feeRange;
  const price = s.price > 0 ? s.price : null;
  return [
    { label: 'Median fee', runs: [[`~${fee(b.medianFee, true)}`], unit('sat/vB'), fiat(price ? usd(price * b.medianFee * 140 / 1e8) : '')] },
    { label: 'Fee span', runs: [[`${fee(r[0])} - ${fee(r[r.length - 1])}`, { fill: C.yellow }], unit('sat/vB')] },
    { label: 'Total fees', runs: [[fixed(b.totalFees / 1e8, 2)], unit('BTC'), fiat(price ? usd(price * b.totalFees / 1e8) : '')] },
    { label: 'Transactions', runs: [[String(b.nTx)]] },
    { label: 'Size', bar: { part: b.blockVSize / BLOCK_VSIZE, text: bytes(b.blockSize) } },
  ];
}

function minedRows(s) {
  const b = s.block, e = b.extras || {};
  const price = s.price > 0 ? s.price : null;
  const r = Array.isArray(e.feeRange) && e.feeRange.length ? e.feeRange : null;
  const rows = [
    { label: 'Hash', runs: [[`${b.id.slice(0, 10)}…${b.id.slice(-12)}`]] },
    { label: 'Timestamp', runs: [[utcStamp(b.timestamp)]] },
    { label: 'Size', runs: [[bytes(b.size)]] },
    { label: 'Weight', runs: [[bytes(b.weight, 'WU')]] },
    { label: 'Transactions', runs: [[int(b.tx_count)]] },
  ];
  if (r) rows.push({ label: 'Fee span', runs: [[`${fee(r[0])} - ${fee(r[r.length - 1])}`, { fill: C.yellow }], unit('sat/vB')] });
  if (typeof e.medianFee === 'number') rows.push({ label: 'Median fee', runs: [[`~${fee(e.medianFee, true)}`], unit('sat/vB'), fiat(price ? usd(price * e.medianFee * 140 / 1e8) : '')] });
  if (typeof e.totalFees === 'number') rows.push({ label: 'Total fees', runs: [[fixed(e.totalFees / 1e8, 3)], unit('BTC'), fiat(price ? usd(price * e.totalFees / 1e8) : '')] });
  if (e.pool && typeof e.pool.name === 'string') rows.push({ label: 'Miner', runs: [[clip(e.pool.name, 40)]] });
  return rows;
}

// The fee distribution chart (fee-distribution-graph.component.ts): effective
// fee rate against the share of the block's weight, highest rates on the right.
function feeChart(s, top, bottom) {
  const b = s.pending[s.index];
  let data;
  if (b.blockVSize > BLOCK_VSIZE) data = b.feeRange.map((v, i) => [i * 10, v]);        // a stack: its fee range only
  else {
    const SAMPLES = 200;
    const txs = s.txs.map((t) => ({ vsize: t.vsize, rate: t.rate || (t.fee / t.vsize) })).sort((x, y) => y.rate - x.rate);
    const step = BLOCK_VSIZE / SAMPLES, samples = [];
    let cum = 0, k = 0, next = 0, i = 0;
    while (next <= BLOCK_VSIZE) {
      if (i >= txs.length) { samples.push([(1 - k / SAMPLES) * 100, 0]); next += step; k++; continue; }
      while (txs[i] && next < cum + txs[i].vsize) { samples.push([(1 - k / SAMPLES) * 100, txs[i].rate]); next += step; k++; }
      cum += txs[i].vsize; i++;
    }
    data = samples.reverse();
  }
  if (!data.length) return '';
  const rates = data.map((d) => d[1]).filter((v) => v > 0);
  const hi = rates.length ? Math.max(...rates) : 1, lo = rates.length ? Math.min(...rates) : 1;
  const floor = lo >= 1 ? 1 : 0.1;
  const ceil = hi > floor ? hi : floor * 10;
  const x0 = TABLE.x + 46, x1 = TABLE.x + TABLE.w - 14, y0 = top + 26, y1 = bottom - 34;
  const span = data[data.length - 1][0] - data[0][0] || 100;
  const px = (v) => x0 + (v - data[0][0]) / span * (x1 - x0);
  const py = (v) => (v <= floor ? y1 : y1 - Math.min(1, (Math.log10(v) - Math.log10(floor)) / (Math.log10(ceil) - Math.log10(floor))) * (y1 - y0));
  const axisLabel = (v) => (v >= 100 ? String(Math.round(v)) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  const pointLabel = (v) => (v >= 100 ? String(Math.round(v)) : v.toPrecision(3));
  let out = '';
  // the scale: its two ends, and every power of ten between them
  const marks = [floor, ceil];
  for (let p = floor * 10; p < ceil * 0.999; p *= 10) if (py(p) - y0 >= 14 && y1 - py(p) >= 14) marks.push(p);   // not on top of an end's label
  for (const v of marks) {
    const y = py(v);
    if (v !== floor) out += `<line x1="${x0}" y1="${n1(y)}" x2="${x1}" y2="${n1(y)}" stroke="${C.fg}" stroke-opacity="0.18" stroke-dasharray="2 3"/>`;
    out += text(x0 - 8, y + 4, axisLabel(v), { size: 11, fill: C.axis, anchor: 'end' });
  }
  out += `<path d="M${n1(px(data[0][0]))} ${y1}${data.map((d) => `L${n1(px(d[0]))} ${n1(py(d[1]))}`).join('')}L${n1(px(data[data.length - 1][0]))} ${y1}Z" fill="${C.chart}"/>`;
  out += `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="${C.axis}"/>`;
  const every = Math.max(1, Math.round((data.length - 1) / 10));
  data.forEach((d, i) => {
    if (!i || i % every) return;
    const x = px(d[0]);
    out += `<line x1="${n1(x)}" y1="${y1}" x2="${n1(x)}" y2="${y1 + 4}" stroke="${C.axis}"/>` +
      text(x, y1 + 17, String(Math.round(d[0])), { size: 11, fill: C.axis, anchor: 'middle' });
    if (d[1] > 0) {
      out += `<circle cx="${n1(x)}" cy="${n1(py(d[1]))}" r="2" fill="#f4dcdc" stroke="#b71c1c" stroke-width="1"/>` +
        text(Math.min(x, x1 - 12), py(d[1]) - 7, pointLabel(d[1]), { size: 11, anchor: 'middle' });
    }
  });
  out += text((x0 + x1) / 2, y1 + 31, '% Weight', { size: 11, fill: C.axis, anchor: 'middle' });
  return out;
}

// ---------------------------------------------------------------- the block picture

// Every transaction as its square, and over it the inscription it carries.
// s.txs: [{ txid, fee, vsize, rate, time, acc }] in the order the page lays
// them out; s.images: Map txid -> { mime, width, height, data }.
function blockPicture(defs, s) {
  const pending = s.kind === 'pending';
  const orientation = pending ? 'left' : 'top', flip = pending;
  const fadeFrom = pending ? s.now : s.block.timestamp;
  const grid = pack(s.txs);
  const byColour = new Map();
  let tiles = '';
  s.txs.forEach((tx, i) => {
    const q = place(grid[i], GRAPH, orientation, flip);
    if (q.left >= GRAPH || q.top >= GRAPH || q.left + q.side <= 0 || q.top + q.side <= 0) return;   // rows past the top of the picture
    const image = s.images && s.images.get(tx.txid);
    if (image) {
      // a window in the mosaic: the artwork whole, never cropped, on the panel colour
      const sharp = image.width < q.side && image.height < q.side;   // enlarged pixel art stays pixel art
      tiles += rect(q.left, q.top, q.side, q.side, C.box) +
        `<image x="${q.left}" y="${q.top}" width="${q.side}" height="${q.side}" preserveAspectRatio="xMidYMid meet"` +
        `${sharp ? ' image-rendering="optimizeSpeed"' : ''} href="data:${image.mime};base64,${image.data.toString('base64')}"/>`;
      return;
    }
    const colour = squareColor(tx, fadeFrom);
    byColour.set(colour, (byColour.get(colour) || '') + `M${q.left} ${q.top}h${q.side}v${q.side}h${-q.side}z`);
  });
  const id = `c${++gradientId}`;
  defs.push(`<clipPath id="${id}"><rect x="0" y="0" width="${GRAPH}" height="${GRAPH}"/></clipPath>`);
  let squares = '';
  for (const [colour, d] of byColour) squares += `<path d="${d}" fill="${colour}"/>`;
  return `<g transform="translate(${GRAPH_X} ${GRAPH_Y})" clip-path="url(#${id})">` + rect(0, 0, GRAPH, GRAPH, C.stripe) + squares + tiles + '</g>';
}

// ---------------------------------------------------------------- the card

// snapshot -> SVG. See snapshot.js for the fields.
function pageSvg(s) {
  const defs = [];
  const pending = s.kind === 'pending';
  const title = pending ? pendingTitle(s.index, s.pending[s.index], s.slots) : `Block ${s.block.height}`;
  const stamp = pending ? `explore.block.space · ${utcDay(s.now)}, ${utcClock(s.now)}` : 'explore.block.space';
  let body = rect(0, 0, W, H, C.bg) + strip(defs, s) +
    text(M, RULE_Y + RULE_H + 41, title, { size: 30 }) +
    text(W - M, RULE_Y + RULE_H + 39, stamp, { size: 16, fill: C.soft, anchor: 'end' }) +
    rect(PANEL.x, PANEL.y, PANEL.w, PANEL.h, C.box);
  if (pending) {
    const rowHeight = 36, rows = pendingRows(s);
    body += table(defs, rows, rowHeight) + feeChart(s, TABLE.y + rows.length * rowHeight, PANEL.y + PANEL.h - PAD);
  } else body += table(defs, minedRows(s), 38);
  body += blockPicture(defs, s);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs.join('')}</defs>${body}</svg>`;
}

module.exports = {
  W, H, M, PANEL, GRAPH, GRAPH_X, GRAPH_Y, TABLE, FONT,
  pageSvg, pendingTitle, squareColor, stripColor,
  _format: { fee, bytes, usd, since, until, utcClock, utcDay, utcStamp },
};
