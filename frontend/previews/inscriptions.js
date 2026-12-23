//
// Inscription images, read straight from a transaction's witness.
//
// The block views draw an inscription inside its transaction's square. For a
// transaction that is not mined yet ord knows nothing, so the page decodes the
// ord envelope from the witness itself (src/app/shared/ord/inscription.utils.ts).
// A link preview has to show the same picture, so this is that decoder again,
// for Node, plus the checks a server needs before it hands bytes from the
// chain to an image decoder.
//
// Only raster images are returned: PNG, JPEG, GIF and WebP, recognised by
// their own first bytes and never by the content type the inscriber wrote.
// SVG is left out on purpose: resvg would resolve an <image href> inside it
// against this machine's disk.

const zlib = require('zlib');

const MARK = Buffer.from([0x00, 0x63, 0x03, 0x6f, 0x72, 0x64]);   // OP_FALSE OP_IF PUSH3 "ord"
const MARK_HEX = MARK.toString('hex');
const OP_ENDIF = 0x68;
const TAG_CONTENT_TYPE = 1, TAG_CONTENT_ENCODING = 9;
const MAX_BODY = 4000000;          // a witness cannot be larger
const MAX_SIDE = 4096;             // pixels; a decoded image is width x height x 4 bytes
const MAX_PIXELS = 12000000;
const EMPTY = Buffer.alloc(0);

// The tapscript of a taproot script-path spend, as hex, or null.
// The last witness item is the control block, or the annex (first byte 0x50)
// with the control block before it; the script is the item before that.
function tapscript(witness) {
  if (!Array.isArray(witness) || witness.length < 2) return null;
  const last = witness[witness.length - 1];
  const annex = typeof last === 'string' && last.startsWith('50');
  if (witness.length <= (annex ? 2 : 1)) return null;
  const script = witness[witness.length - (annex ? 3 : 2)];
  return typeof script === 'string' ? script : null;
}

// One data push at `p`: [bytes, next position]. Throws on anything else.
function readPush(buf, p) {
  if (p >= buf.length) throw new Error('script ends inside an envelope');
  const op = buf[p++];
  if (op === 0x00) return [EMPTY, p];
  if (op === 0x4f) return [Buffer.from([0x81]), p];                    // OP_1NEGATE
  if (op >= 0x51 && op <= 0x60) return [Buffer.from([op - 0x50]), p];   // OP_1 .. OP_16
  let n;
  if (op >= 1 && op <= 75) n = op;
  else if (op === 0x4c) { n = buf[p]; p += 1; }
  else if (op === 0x4d) { n = buf.readUInt16LE(p); p += 2; }
  else if (op === 0x4e) { n = buf.readUInt32LE(p); p += 4; }
  else throw new Error(`opcode ${op} is not a push`);
  return [buf.subarray(p, p + n), p + n];
}

// The envelope whose fields start at `p` (just after the mark), or null.
function envelopeAt(buf, p) {
  try {
    const fields = [];
    let chunk;
    while (p < buf.length && buf[p] !== 0x00 && buf[p] !== OP_ENDIF) {
      [chunk, p] = readPush(buf, p);
      const tag = chunk.length === 1 ? chunk[0] : chunk.length ? chunk.readUIntLE(0, Math.min(chunk.length, 6)) : 0;
      [chunk, p] = readPush(buf, p);
      fields.push([tag, chunk]);
    }
    if (p < buf.length && buf[p] === 0x00) p++;       // OP_0: the body follows
    const parts = [];
    let size = 0;
    while (p < buf.length && buf[p] !== OP_ENDIF) {
      [chunk, p] = readPush(buf, p);
      size += chunk.length;
      if (size > MAX_BODY) return null;
      parts.push(chunk);
    }
    const field = (tag) => { const f = fields.find((x) => x[0] === tag); return f ? f[1].toString('utf8') : null; };
    return { contentType: field(TAG_CONTENT_TYPE), contentEncoding: field(TAG_CONTENT_ENCODING), body: Buffer.concat(parts, size) };
  } catch (e) { return null; }
}

// Every envelope in a script.
function envelopes(script) {
  const out = [];
  for (let at = script.indexOf(MARK); at !== -1; at = script.indexOf(MARK, at + MARK.length)) {
    const e = envelopeAt(script, at + MARK.length);
    if (e) out.push(e);
  }
  return out;
}

// What kind of picture these bytes are, and how large: { mime, width, height },
// or null when they are not a PNG, JPEG, GIF or WebP this server will decode.
function sniff(b) {
  let mime = null, width = 0, height = 0;
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    mime = 'image/png'; width = b.readUInt32BE(16); height = b.readUInt32BE(20);
  } else if (b.length >= 10 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a')) {
    mime = 'image/gif'; width = b.readUInt16LE(6); height = b.readUInt16LE(8);
  } else if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    mime = 'image/webp';
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8 ') { width = b.readUInt16LE(26) & 0x3fff; height = b.readUInt16LE(28) & 0x3fff; }
    else if (kind === 'VP8L') { const v = b.readUInt32LE(21); width = (v & 0x3fff) + 1; height = ((v >>> 14) & 0x3fff) + 1; }
    else if (kind === 'VP8X') { width = b.readUIntLE(24, 3) + 1; height = b.readUIntLE(27, 3) + 1; }
  } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    mime = 'image/jpeg';
    // walk the segments to the frame header (SOF0..SOF15, less the three that are not frames)
    for (let p = 2; p + 9 < b.length;) {
      if (b[p] !== 0xff) { p++; continue; }
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { height = b.readUInt16BE(p + 5); width = b.readUInt16BE(p + 7); break; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      p += 2 + b.readUInt16BE(p + 2);
    }
  }
  if (!mime || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) return null;
  return { mime, width, height };
}

// A body as stored, undone from its content encoding. Null when it cannot be.
function decoded(e) {
  const enc = (e.contentEncoding || '').trim().toLowerCase();
  if (!enc || enc === 'identity') return e.body;
  try {
    if (enc === 'br') return zlib.brotliDecompressSync(e.body, { maxOutputLength: MAX_BODY });
    if (enc === 'gzip') return zlib.gunzipSync(e.body, { maxOutputLength: MAX_BODY });
  } catch (err) { /* not what it says it is */ }
  return null;
}

// The picture a transaction inscribes: { mime, width, height, data }, or null.
// `tx` is the explorer API's transaction (vin[].witness as hex strings). The
// first image envelope wins, as on the page.
function imageOf(tx) {
  for (const vin of (tx && tx.vin) || []) {
    const hex = tapscript(vin.witness);
    if (!hex || !hex.includes(MARK_HEX)) continue;
    let script;
    try { script = Buffer.from(hex, 'hex'); } catch (e) { continue; }
    for (const e of envelopes(script)) {
      if (!e.body.length || !(e.contentType || '').toLowerCase().startsWith('image/')) continue;
      const data = decoded(e);
      const kind = data && sniff(data);
      if (kind) return { ...kind, data };
    }
  }
  return null;
}

module.exports = { tapscript, envelopes, sniff, imageOf, MAX_SIDE, MAX_PIXELS };
