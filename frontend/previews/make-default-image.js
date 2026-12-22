#!/usr/bin/env node
// Draws the site's default link-preview image, the one index.mempool.html
// names for every page without a card of its own. It is committed rather
// than rendered on request so the default card works even where resvg is not
// installed. Run after changing defaultSvg():  npm run default-image
const fs = require('fs');
const path = require('path');
const previews = require('./index.js');

const out = path.join(__dirname, '..', 'src', previews.DEFAULT_IMAGE);
previews.toPng(previews.defaultSvg()).then((png) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, png);
  console.log(`${out}: ${png.length} bytes`);
}, (e) => { console.error(e.message); process.exit(1); });
