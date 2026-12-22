// Downloads the photo scenery from Poly Haven (all CC0) and writes web-ready
// copies into public/scenery/. The output is committed, so the site never
// depends on Poly Haven at runtime; rerun this only to change the assets.
//
//   npm install --no-save sharp
//   node scripts/scenery/fetch.mjs
//
// Per site: a 1k .hdr for lighting and reflections, the tonemapped panorama
// as 4096 and 2048 JPEGs for the visible backdrop, and in manifest.json the
// sun's position and the photo's ground colour (to tint our lawn to match).
// Per ground surface: 1k colour, normal and roughness maps.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'public/scenery');
const CACHE = path.join(ROOT, 'node_modules/.cache/scenery');
const UA = { 'User-Agent': 'building-configurator-asset-fetch' };

/**
 * Panoramas. The app turns each so the sun lights the opening view from one
 * side (`sunSide` 1 = the camera's left, -1 = its right): whichever side puts
 * the photo's best view behind the building. `fallback` is the drawn scenery
 * shown while the photo loads.
 */
const SITES = [
  { id: 'alps_field', label: 'Mountain valley', sunSide: -1, fallback: 'lake' },
  { id: 'resting_place', label: 'Lakeside', sunSide: 1, fallback: 'lake' },
  // Its near field is in shade; match the sunlit grass under the skyline instead.
  { id: 'green_point_park', label: 'City edge', sunSide: -1, fallback: 'city', ground: '#6b7a3a' },
  { id: 'lilienstein', label: 'Woodland', sunSide: 1, fallback: 'lake' },
];

/** Elevations (degrees) of the full-resolution horizon band. */
const BAND = { top: 30, bottom: -8 };

/** Ground surfaces: the key is what the app calls it. */
const SURFACES = {
  grass: 'leafy_grass',
  gravel: 'gravel_floor_02',
  concrete: 'concrete_floor_worn_001',
  asphalt: 'asphalt_02',
  dirt: 'dirt',
};

async function get(url) {
  const file = path.join(CACHE, decodeURIComponent(url.split('/').pop()));
  try {
    return await fs.readFile(file);
  } catch {
    /* not cached yet */
  }
  process.stdout.write(`  downloading ${url.split('/').pop()} … `);
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.mkdir(CACHE, { recursive: true });
  await fs.writeFile(file, buf);
  console.log(`${(buf.length / 1e6).toFixed(1)} MB`);
  return buf;
}

const files = async (id) => (await fetch(`https://api.polyhaven.com/files/${id}`, { headers: UA })).json();

/** Luminance-weighted centre of the brightest pixels: the sun. */
function findSun(hdr) {
  const { width: w, height: h, data } = hdr;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  const sorted = Float32Array.from(lum).sort();
  const cut = sorted[Math.floor(sorted.length * 0.9995)];
  // Average on the circle so a sun straddling the seam still lands right.
  let sx = 0, sy = 0, sv = 0, sw = 0, peak = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = lum[y * w + x];
      if (l < cut) continue;
      const a = (x / w) * Math.PI * 2;
      sx += Math.cos(a) * l;
      sy += Math.sin(a) * l;
      sv += (y / h) * l;
      sw += l;
      peak = Math.max(peak, l);
    }
  }
  let u = Math.atan2(sy, sx) / (Math.PI * 2);
  if (u < 0) u += 1;
  // The images are stored top row first; v here is 0 at the top.
  return { u: +u.toFixed(4), v: +(sv / sw).toFixed(4), peak: +peak.toFixed(1) };
}

/** Average sRGB colour of a band of the panorama (v measured from the top). */
async function bandColour(jpg, v0, v1) {
  const img = sharp(jpg).resize(512, 256, { fit: 'fill' });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.floor(v0 * info.height); y < Math.floor(v1 * info.height); y++) {
    for (let x = 0; x < info.width; x++) {
      const k = (y * info.width + x) * info.channels;
      r += data[k];
      g += data[k + 1];
      b += data[k + 2];
      n++;
    }
  }
  const hex = (c) => Math.round(c / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

async function site(s) {
  console.log(s.id);
  const f = await files(s.id);
  const hdrBuf = await get(f.hdri['1k'].hdr.url);
  await fs.writeFile(path.join(OUT, `${s.id}_1k.hdr`), hdrBuf);
  const hdr = new HDRLoader().setDataType(THREE.FloatType).parse(hdrBuf.buffer.slice(hdrBuf.byteOffset, hdrBuf.byteOffset + hdrBuf.length));
  const sun = findSun(hdr);
  const jpg = await get(f.tonemapped.url);
  for (const [w, q] of [[4096, 84], [2048, 82]]) {
    await sharp(jpg, { limitInputPixels: false })
      .resize(w, w / 2, { fit: 'fill', kernel: 'lanczos3' })
      .jpeg({ quality: q, mozjpeg: true, progressive: true })
      .toFile(path.join(OUT, `${s.id}_${w}.jpg`));
  }
  // The horizon band at the source's full resolution: where all the detail
  // the eye lands on is (trees, buildings, hills). The full panorama above
  // stays at 4096 for the sky, which is smooth.
  const meta = await sharp(jpg, { limitInputPixels: false }).metadata();
  const top = Math.round(((90 - BAND.top) / 180) * meta.height);
  const height = Math.round(((BAND.top - BAND.bottom) / 180) * meta.height);
  const bandFile = `${s.id}_band.jpg`;
  await sharp(jpg, { limitInputPixels: false })
    .extract({ left: 0, top, width: meta.width, height })
    .jpeg({ quality: 88, mozjpeg: true, progressive: true })
    .toFile(path.join(OUT, bandFile));
  const band = {
    file: bandFile,
    width: meta.width,
    // The exact elevations (degrees) the rows cover, after rounding to pixels.
    top: +(90 - (top / meta.height) * 180).toFixed(4),
    bottom: +(90 - ((top + height) / meta.height) * 180).toFixed(4),
  };
  // Just below the horizon is what our lawn meets; further down is what lies
  // under the camera and is never shown.
  const ground = await bandColour(jpg, 0.505, 0.535);
  return { ...s, sun, ground: s.ground ?? ground, band };
}

async function surface(key, id) {
  console.log(`${key}: ${id}`);
  const f = await files(id);
  const out = {};
  for (const [map, name] of [['Diffuse', 'diff'], ['nor_gl', 'nor'], ['Rough', 'rough']]) {
    const entry = f[map]?.['1k']?.jpg ?? f[map]?.['1k']?.png;
    if (!entry) throw new Error(`${id} has no 1k ${map}`);
    const buf = await get(entry.url);
    const file = `${key}_${name}.jpg`;
    await sharp(buf).resize(1024, 1024).jpeg({ quality: name === 'diff' ? 86 : 90, mozjpeg: true }).toFile(path.join(OUT, file));
    out[name] = file;
  }
  return { id, ...out };
}

await fs.mkdir(OUT, { recursive: true });
const sites = [];
for (const s of SITES) sites.push(await site(s));
const surfaces = {};
for (const [k, id] of Object.entries(SURFACES)) surfaces[k] = await surface(k, id);
// Keep the trees bake-trees.mjs added.
const manifestFile = path.join(OUT, 'manifest.json');
let trees = [];
try {
  trees = JSON.parse(await fs.readFile(manifestFile, 'utf8')).trees ?? [];
} catch {
  /* first run */
}
await fs.writeFile(manifestFile, JSON.stringify({ source: 'Poly Haven (polyhaven.com), CC0', sites, surfaces, trees }, null, 2) + '\n');
console.log('done');
