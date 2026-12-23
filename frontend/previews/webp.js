//
// WebP inscriptions, made drawable.
//
// resvg draws PNG, JPEG and GIF but not WebP, and WebP is what a large share
// of inscriptions are. So a WebP is decoded here, by libwebp compiled to
// WebAssembly (the webp.wasm that @cwasm/webp ships), shrunk to about the size
// of the square it will fill, and handed on as a PNG.
//
// The decoder runs on bytes anyone can put on the chain. It runs inside the
// WebAssembly sandbox, so a file that breaks it can break only its own
// memory: any failure drops the instance and the next picture starts with a
// clean one. Without the package the server still runs: a WebP's square
// simply stays plain. Animated WebP is not decoded (libwebp's still-image
// call refuses it) and stays plain too.

const fs = require('fs');
const zlib = require('zlib');

const MAX_HEAP_BYTES = 96e6;   // a decoder that grew past this is replaced, to give the memory back
const stubs = {
  fd_close() { throw new Error('fd_close'); },
  fd_seek() { throw new Error('fd_seek'); },
  fd_write() { throw new Error('fd_write'); },
};

let compiled;          // undefined: not tried; null: not installed
let instance = null;
function decoder() {
  if (compiled === undefined) {
    try { compiled = new WebAssembly.Module(fs.readFileSync(require.resolve('@cwasm/webp/webp.wasm'))); }
    catch (e) { compiled = null; console.log(`previews: @cwasm/webp not installed (${e.code || e.message}); WebP inscriptions stay plain squares`); }
  }
  if (!compiled) return null;
  if (!instance) instance = new WebAssembly.Instance(compiled, { wasi_snapshot_preview1: stubs });
  return instance.exports;
}
const available = () => { try { return !!decoder(); } catch (e) { return false; } };

// WebP bytes -> { width, height, data } with data straight RGBA, or null.
function decode(input) {
  try {
    const x = decoder();
    if (!x) return null;
    const inPtr = x.malloc(input.length);
    if (!inPtr) throw new Error('out of memory');
    new Uint8Array(x.memory.buffer, inPtr, input.length).set(input);
    const meta = x.malloc(8);
    const out = x.WebPDecodeRGBA(inPtr, input.length, meta, meta + 4);
    x.free(inPtr);
    if (!out) { x.free(meta); return null; }
    const [width, height] = new Uint32Array(x.memory.buffer, meta, 2);
    x.free(meta);
    const data = Buffer.from(new Uint8Array(x.memory.buffer, out, width * height * 4));   // a copy, out of the sandbox
    x.free(out);
    if (x.memory.buffer.byteLength > MAX_HEAP_BYTES) instance = null;
    return (width > 0 && height > 0) ? { width, height, data } : null;
  } catch (e) {
    instance = null;   // the sandbox's memory is in an unknown state: never reuse it
    return null;
  }
}

// An RGBA image averaged down by a whole factor until its longer side is at
// most about 2 x `side`. Small images come back untouched: enlarged pixel art
// must keep its pixels.
function shrink(image, side) {
  const n = Math.floor(Math.max(image.width, image.height) / Math.max(1, 2 * side));
  if (n < 2) return image;
  const w = Math.max(1, Math.floor(image.width / n)), h = Math.max(1, Math.floor(image.height / n));
  const src = image.data, out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < n; dy++) {
        let i = ((y * n + dy) * image.width + x * n) * 4;
        for (let dx = 0; dx < n; dx++, i += 4) {
          const alpha = src[i + 3];
          r += src[i] * alpha; g += src[i + 1] * alpha; b += src[i + 2] * alpha; a += alpha;   // weighted, so clear pixels add no colour
        }
      }
      const o = (y * w + x) * 4;
      if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = Math.round(a / (n * n));
    }
  }
  return { width: w, height: h, data: out };
}

// zlib.crc32 arrived in Node 20.15 / 22.2; the table is for anything older.
let crcTable = null;
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// RGBA -> PNG bytes.
function png(image) {
  const { width, height, data } = image;
  const chunk = (type, body) => {
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]), out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0); typed.copy(out, 4); out.writeUInt32BE(crc32(typed), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;   // 8 bits, RGBA
  const stride = width * 4, raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);   // filter 0 on every row
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 4 })), chunk('IEND', Buffer.alloc(0))]);
}

// WebP bytes as a PNG sized for a square `side` pixels across:
// { mime, width, height, data }, or null when it cannot be decoded.
function toPng(input, side) {
  const decoded = decode(input);
  if (!decoded) return null;
  const small = shrink(decoded, side);
  return { mime: 'image/png', width: small.width, height: small.height, data: png(small) };
}

module.exports = { available, decode, shrink, png, toPng };
