// Bakes tree impostors: run `npm run dev`, then
//   node scripts/scenery/bake-trees.mjs [http://localhost:5180]
// Needs playwright and sharp (npm install --no-save playwright sharp) and the
// models from fetch-trees.mjs. Writes public/scenery/tree_<id>.webp and adds
// the trees to manifest.json.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { TREES } from './fetch-trees.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'public/scenery');
const BASE = process.argv[2] || 'http://localhost:5180';
const FRAMES = 8;
const FRAME_W = 384;

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu'] });
const page = await browser.newPage();
page.on('console', (m) => m.type() === 'error' && console.log('page:', m.text()));
await page.goto(`${BASE}/scripts/scenery/bake-trees.html`);
await page.waitForFunction(() => window.ready);
const trees = [];
for (const id of TREES) {
  console.log(id);
  const r = await page.evaluate(([i, f, w]) => window.bake(i, f, w), [id, FRAMES, FRAME_W]);
  const png = Buffer.from(r.url.split(',')[1], 'base64');
  const file = `tree_${id}.webp`;
  await sharp(png).webp({ quality: 88, alphaQuality: 100, effort: 6 }).toFile(path.join(OUT, file));
  await fs.writeFile(path.join(ROOT, 'node_modules/.cache/scenery', `tree_${id}.png`), png);
  trees.push({ id, file, frames: FRAMES, aspect: +r.aspect.toFixed(4), modelHeight: +r.height.toFixed(2) });
  console.log(`  ${r.frameW}x${r.frameH} per frame, aspect ${r.aspect.toFixed(2)}`);
}
await browser.close();
const manifestFile = path.join(OUT, 'manifest.json');
const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
manifest.trees = trees;
await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
