//
// Where each transaction's square sits in a block picture.
//
// This is the packing of src/app/components/block-overview-graph/block-scene.ts
// (BlockLayout and its rows of free slots), kept to the part a still picture
// needs: place every transaction once, in the order given. A preview that
// packed its own way would show a different block from the page it links to.
//
// The grid is `resolution` units a side and is laid out bottom row first;
// place() turns a grid position into pixels for the page's two views:
//   pending blocks   orientation 'left', flip true   (first square top right)
//   mined blocks     orientation 'top',  flip false  (first square bottom left)

const RESOLUTION = 86;
const BLOCK_VSIZE = 1000000;

class Row {
  constructor(width) { this.slots = [[0, width]]; }   // free [left, right) runs, left to right
  // take [x, x + w) out of the free runs
  insert(x, w) {
    const l = x, r = x + w, next = [];
    for (const [sl, sr] of this.slots) {
      if (r <= sl || l >= sr) { next.push([sl, sr]); continue; }
      if (l > sl) next.push([sl, l]);
      if (r < sr) next.push([r, sr]);
    }
    this.slots = next;
  }
}

class BlockLayout {
  constructor(width) { this.width = width; this.rows = [new Row(width)]; }

  // depth-first: is there a column `size` wide that is free from `row` up for `size` rows?
  findFit(left, right, row, start, size) {
    if ((row - start) >= size || row >= this.rows.length) return { x: left, y: start };
    for (const [sl, sr] of this.rows[row].slots) {
      const l = Math.max(left, sl), r = Math.min(right, sr);
      if (r - l >= size) {
        const fit = this.findFit(l, r, row + 1, start, size);
        if (fit) return fit;
      }
    }
    return null;
  }

  insert(size) {
    let fit = null;
    for (let y = 0; y < this.rows.length && !fit; y++) fit = this.findFit(0, this.width, y, y, size);
    if (!fit) fit = { x: 0, y: this.rows.length };   // a new row on top
    for (let y = fit.y; y < fit.y + size; y++) {
      if (y >= this.rows.length) this.rows.push(new Row(this.width));
      this.rows[y].insert(fit.x, size);
    }
    return { x: fit.x, y: fit.y, s: size };
  }
}

// A transaction's side in grid units, from its virtual size.
function unitsFor(vsize, resolution = RESOLUTION, blockLimit = BLOCK_VSIZE) {
  const vbytesPerUnit = blockLimit / Math.pow(resolution / 1.02, 2);
  return Math.min(resolution, Math.max(1, Math.round(Math.sqrt(1.1 * vsize / vbytesPerUnit))));
}

// Grid positions for `txs` ({ vsize }), in order: [{ x, y, s }] with y = 0 the first row.
function pack(txs, resolution = RESOLUTION, blockLimit = BLOCK_VSIZE) {
  const layout = new BlockLayout(resolution);
  return txs.map((tx) => layout.insert(unitsFor(tx.vsize, resolution, blockLimit)));
}

// A grid position as a square in a picture `size` pixels a side, origin top
// left: { left, top, side }. `gap` is the space kept clear along the square's
// right and bottom edges, so neighbours never touch.
function place(pos, size, orientation, flip, resolution = RESOLUTION, gap = 1) {
  const unit = size / resolution;
  const slot = pos.s * unit;
  // centre of the slot, y pointing up (the page's WebGL space)
  let x = unit * pos.x + slot / 2;
  let y = unit * pos.y + slot / 2;
  if (flip) x = size - x;
  if (orientation === 'left') { const t = x; x = size - y; y = t; }
  else if (orientation === 'right') { const t = x; x = y; y = t; }
  else if (orientation === 'bottom') y = size - y;
  return { left: Math.round(x - slot / 2), top: Math.round(size - y - slot / 2), side: Math.max(1, Math.round(slot) - gap) };
}

module.exports = { RESOLUTION, BLOCK_VSIZE, unitsFor, pack, place };
