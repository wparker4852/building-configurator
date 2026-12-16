// Procedurally drawn panel textures.
//
// Everything is painted onto a canvas at runtime, so the configurator ships
// with no texture assets and any hex color in the catalog works immediately.

import * as THREE from 'three';
import type { PrintFinish, TextureKind } from '../core/types';

const cache = new Map<string, THREE.Texture>();

function shade(hex: string, amount: number): string {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, THREE.MathUtils.clamp(hsl.l + amount, 0, 1));
  return `#${c.getHexString()}`;
}

// ── AG panel profile ─────────────────────────────────────────────────────────
// Measured 29 ga agricultural panel, from the Walker Buildings configurator:
//   36" coverage, three major trapezoidal ribs 12" on center (at 1/6, 3/6, 5/6)
//   rib crown 1¼", each flank 7/8" wide, rib height ¾" (so a flank is ~23°)
//   one minor notch ½" wide midway between each pair of major ribs
//   a lap seam at the panel edge
// One texture tile is one 36" panel, which is why ribbed materials carry a
// tileHeight of 3.

const AG = {
  ribs: [1 / 6, 3 / 6, 5 / 6],
  crown: 1.25 / 36,
  flank: 0.875 / 36,
  notches: [2 / 6, 4 / 6],
  notch: 0.5 / 36,
  /** Surface tilt of a flank, as a normal-map channel offset. */
  tilt: Math.round(Math.sin(Math.atan2(0.75, 0.875)) * 127),
};

/**
 * Walk the panel profile across one tile, calling `paint` once per pixel
 * column (or row) with the colour lift to apply and the surface slope there
 * (-1 left flank, 0 flat, +1 right flank). Colour and normal maps share it so
 * the two can never drift apart.
 */
function walkProfile(size: number, paint: (p: number, lift: number, slope: number, depth: number) => void) {
  const px = (f: number) => Math.round(f * size);
  const crown = Math.max(2, px(AG.crown));
  const flank = Math.max(2, px(AG.flank));
  for (const c of AG.ribs) {
    const mid = px(c);
    for (let i = 0; i < flank; i++) {
      const t = Math.sin(((i + 0.5) / flank) * Math.PI);
      paint(mid - Math.round(crown / 2) - flank + i, -0.05 * t, -t, 0);
      paint(mid + Math.round(crown / 2) + i, -0.05 * t, t, 0);
    }
    for (let i = 0; i < crown; i++) paint(mid - Math.round(crown / 2) + i, 0.035, 0, 0);
  }
  for (const c of AG.notches) {
    const mid = px(c);
    const hw = Math.max(1, Math.round((AG.notch * size) / 2));
    for (let i = -hw; i <= hw; i++) {
      const t = 1 - Math.abs(i) / (hw + 1);
      paint(mid + i, -0.06 * t, i < 0 ? 0.35 * t : -0.35 * t, t);
    }
  }
  // Lap seam at the panel edge.
  paint(0, -0.16, 0, 0.5);
}

function drawRibs(ctx: CanvasRenderingContext2D, size: number, hex: string, horizontal: boolean) {
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, size, size);
  walkProfile(size, (p, lift) => {
    if (p < 0 || p >= size) return;
    ctx.fillStyle = shade(hex, lift);
    if (horizontal) ctx.fillRect(0, p, size, 1);
    else ctx.fillRect(p, 0, 1, size);
  });
}

/**
 * Tangent-space normal map of the AG profile. Paired with the colour texture,
 * PBR lighting picks out each rib flank on its own instead of the ribs being
 * painted on. For vertical ribs the tilt is across X (red); for ribs running
 * horizontally it is across Y (green).
 */
export function ribNormalMap(horizontal: boolean): THREE.Texture {
  const key = `normal:ribbed:${horizontal}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, size, size);
  walkProfile(size, (p, _lift, slope, depth) => {
    if (p < 0 || p >= size) return;
    const shift = Math.round(slope * AG.tilt);
    const b = Math.round(255 - depth * 55);
    ctx.fillStyle = horizontal ? `rgb(128,${128 - shift},${b})` : `rgb(${128 + shift},128,${b})`;
    if (horizontal) ctx.fillRect(0, p, size, 1);
    else ctx.fillRect(p, 0, 1, size);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/** A repeat-adjusted clone of the rib normal map, to pair with `tiled`. */
export function tiledNormal(horizontal: boolean, repeatX: number, repeatY: number): THREE.Texture {
  const tex = ribNormalMap(horizontal).clone();
  tex.needsUpdate = true;
  tex.repeat.set(Math.max(0.01, repeatX), Math.max(0.01, repeatY));
  return tex;
}

// ── Printed finishes ─────────────────────────────────────────────────────────
// Wood- and stone-look panels are a print on the same ribbed steel, so they
// take the rib normal map too. Patterns are seeded so they never reshuffle
// between renders.

function seeded(seed: number) {
  return (n: number) => {
    const v = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
}

/**
 * Hex to sRGB bytes for canvas painting. Parsed by hand: THREE.Color converts
 * to linear, which would paint every pattern far too dark.
 */
function rgb(hex: string) {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
const clamp255 = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
const css = (r: number, g: number, b: number, a = 1) => `rgba(${clamp255(r)},${clamp255(g)},${clamp255(b)},${a})`;

function drawWood(ctx: CanvasRenderingContext2D, w: number, h: number, hex: string, variant = 'pine') {
  const { r, g, b } = rgb(hex);
  const rng = seeded({ pine: 1, oak: 7, cherry: 13, weathered: 3 }[variant] ?? 1);
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, w, h);
  // Long, gently wavy grain running the length of the panel.
  const lines = Math.round(w / 6);
  for (let i = 0; i < lines; i++) {
    const x0 = rng(i * 3) * w;
    const dark = variant === 'weathered' ? (rng(i * 3 + 2) > 0.5 ? 25 : -10) : rng(i * 3 + 2) > 0.5 ? 22 : -8;
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.bezierCurveTo(
      x0 + (rng(i * 5) - 0.5) * 10, h * 0.3,
      x0 + (rng(i * 5 + 1) - 0.5) * 10, h * 0.7,
      x0 + (rng(i * 5 + 2) - 0.5) * 8, h,
    );
    ctx.lineWidth = 1 + rng(i * 3 + 1) * 4;
    ctx.strokeStyle = css(r - dark, g - dark, b - dark);
    ctx.stroke();
  }
  if (variant === 'oak' || variant === 'cherry') {
    for (let k = 0; k < 2; k++) {
      const kx = w * (0.3 + 0.4 * rng(90 + k));
      const ky = h * (0.25 + 0.5 * rng(95 + k));
      for (let ring = 4; ring >= 0; ring--) {
        ctx.beginPath();
        ctx.ellipse(kx, ky, 3 + ring * 3, 2 + ring * 2, 0.2, 0, Math.PI * 2);
        ctx.strokeStyle = css(r - ring * 8 - 20, g - ring * 8 - 20, b - ring * 8, 0.7);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }
  if (variant === 'weathered') {
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = `rgba(200,210,215,${0.05 + rng(i * 7 + 1) * 0.08})`;
      ctx.fillRect(0, rng(i * 7) * h, w, 1 + rng(i * 7 + 2) * 2);
    }
  }
}

function drawStone(ctx: CanvasRenderingContext2D, w: number, h: number, hex: string, variant = 'ash') {
  const { r, g, b } = rgb(hex);
  const rng = seeded({ ash: 1, shadow: 5, smoke: 9 }[variant] ?? 1);
  const mortarLift = variant === 'shadow' ? -25 : variant === 'smoke' ? -10 : -20;
  ctx.fillStyle = css(r + mortarLift, g + mortarLift, b + mortarLift);
  ctx.fillRect(0, 0, w, h);
  // Stacked stone: irregular courses, staggered, each stone shaded top-lit.
  const mortar = 2;
  let y = 0;
  for (let ci = 0; y < h; ci++) {
    const ch = Math.round(8 + rng(ci * 3) * 7);
    let x = ci % 2 === 1 ? -Math.round(rng(ci * 7) * 12) : 0;
    for (let si = 0; x < w + 20; si++) {
      const sw = Math.round(14 + rng(ci * 11 + si * 3) * 18);
      const sr = r + (rng(ci * 7 + si) - 0.5) * 30;
      const sg = g + (rng(ci * 7 + si + 1) - 0.5) * 20;
      const sb = b + (rng(ci * 7 + si + 2) - 0.5) * 20;
      const grad = ctx.createLinearGradient(x, y, x + sw, y + ch);
      grad.addColorStop(0, css(sr + 12, sg + 12, sb + 12));
      grad.addColorStop(0.4, css(sr, sg, sb));
      grad.addColorStop(1, css(sr - 18, sg - 18, sb - 18));
      ctx.fillStyle = grad;
      ctx.fillRect(x + 1, y + 1, sw - 2, ch - 1);
      ctx.fillStyle = css(sr + 25, sg + 25, sb + 25);
      ctx.fillRect(x + 1, y + 1, sw - 2, 1);
      x += sw + mortar;
    }
    y += ch + mortar;
  }
}

/**
 * Running-bond brick. A tile is 14 courses of 5 bricks, which at the usual 3'
 * panel tile is close to modular brick (8" × 2¼" with ⅜" joints). Bricks are
 * placed with wrap-around so the tile repeats without a seam.
 */
function drawBrick(ctx: CanvasRenderingContext2D, w: number, h: number, hex: string, variant = 'classic') {
  const { r, g, b } = rgb(hex);
  const rng = seeded(variant === 'antique' ? 21 : 17);
  const antique = variant === 'antique';
  ctx.fillStyle = antique ? css(196, 190, 178) : css(178, 172, 162);
  ctx.fillRect(0, 0, w, h);
  const courses = 14;
  const perRow = 5;
  const ch = h / courses;
  const bw = w / perRow;
  const joint = Math.max(1, ch * 0.14);
  for (let row = 0; row < courses; row++) {
    const shift = row % 2 ? bw / 2 : 0;
    for (let i = -1; i < perRow; i++) {
      const n = row * 11 + i + 1;
      const v = (rng(n) - 0.5) * (antique ? 70 : 40);
      const warm = (rng(n + 300) - 0.5) * 18;
      const x = i * bw + shift;
      const y = row * ch;
      const br = r + v + warm;
      const bg = g + v * 0.8;
      const bb = b + v * 0.7 - warm * 0.5;
      const grad = ctx.createLinearGradient(0, y, 0, y + ch);
      grad.addColorStop(0, css(br + 14, bg + 12, bb + 10));
      grad.addColorStop(0.5, css(br, bg, bb));
      grad.addColorStop(1, css(br - 22, bg - 20, bb - 18));
      ctx.fillStyle = grad;
      ctx.fillRect(x + joint / 2, y + joint / 2, bw - joint, ch - joint);
      // Antique brick: some faces carry old mortar wash or soot.
      if (antique && rng(n + 600) > 0.72) {
        ctx.fillStyle = rng(n + 700) > 0.5 ? 'rgba(235,228,214,0.28)' : 'rgba(40,30,25,0.22)';
        ctx.fillRect(x + joint / 2, y + joint / 2, (bw - joint) * (0.4 + rng(n + 800) * 0.6), ch - joint);
      }
    }
  }
  // Speckle so large walls do not look printed.
  for (let i = 0; i < w * h * 0.02; i++) {
    const v = rng(i + 5000) > 0.5 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.08)';
    ctx.fillStyle = v;
    ctx.fillRect(rng(i + 9000) * w, rng(i + 13000) * h, 1, 1);
  }
}

/** Draw `fn` at (x, y) and at every wrapped copy, so blobs cross tile edges seamlessly. */
function wrapped(w: number, h: number, x: number, y: number, fn: (x: number, y: number) => void) {
  for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) fn(x + dx, y + dy);
}

function blob(ctx: CanvasRenderingContext2D, rng: (n: number) => number, seed: number, x: number, y: number, size: number, stretch: number) {
  const pts = 9;
  ctx.beginPath();
  for (let k = 0; k <= pts; k++) {
    const a = (k / pts) * Math.PI * 2;
    const rad = size * (0.6 + rng(seed + k) * 0.6);
    const px = x + Math.cos(a) * rad * stretch;
    const py = y + Math.sin(a) * rad;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.quadraticCurveTo(x + Math.cos(a - 0.35) * rad * 1.2 * stretch, y + Math.sin(a - 0.35) * rad * 1.2, px, py);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Generic camouflage prints. Woodland is the classic four-colour blotch;
 * timber is bark and leaves. Neither copies a branded pattern.
 */
function drawCamo(ctx: CanvasRenderingContext2D, w: number, h: number, hex: string, variant = 'woodland') {
  const { r, g, b } = rgb(hex);
  const rng = seeded(variant === 'timber' ? 33 : 29);
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, w, h);
  if (variant === 'timber') {
    // Vertical bark: long streaks of light and dark.
    for (let i = 0; i < 70; i++) {
      const x = rng(i) * w;
      const v = (rng(i + 100) - 0.5) * 70;
      ctx.fillStyle = css(r + v, g + v * 0.9, b + v * 0.8, 0.55);
      ctx.fillRect(x, 0, 1 + rng(i + 200) * 4, h);
    }
    // Leaves and twigs in greens, browns and greys, wrapped at the edges.
    const leafColors = [css(r - 40, g - 30, b - 30), css(88, 92, 58), css(120, 108, 80), css(60, 54, 44), css(150, 140, 118)];
    for (let i = 0; i < 160; i++) {
      const x = rng(i + 400) * w;
      const y = rng(i + 500) * h;
      const len = w * (0.03 + rng(i + 600) * 0.05);
      const rot = rng(i + 700) * Math.PI;
      ctx.fillStyle = leafColors[i % leafColors.length];
      wrapped(w, h, x, y, (px, py) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, len, len * 0.38, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }
    return;
  }
  const layers = [
    { c: css(r - 35, g - 25, b - 30), n: 14, s: 0.11 },
    { c: css(r + 30, g + 10, b - 15), n: 12, s: 0.09 },
    { c: css(48, 40, 30), n: 12, s: 0.07 },
    { c: css(26, 26, 22), n: 10, s: 0.05 },
  ];
  layers.forEach((L, li) => {
    ctx.fillStyle = L.c;
    for (let i = 0; i < L.n; i++) {
      const seed = li * 1000 + i * 20;
      const x = rng(seed) * w;
      const y = rng(seed + 1) * h;
      const size = w * L.s * (0.7 + rng(seed + 2) * 0.6);
      const stretch = 1.2 + rng(seed + 3) * 0.8;
      wrapped(w, h, x, y, (px, py) => blob(ctx, rng, seed + 5, px, py, size, stretch));
    }
  });
}

function drawPrint(ctx: CanvasRenderingContext2D, w: number, h: number, finish: string, hex: string, variant?: string) {
  if (finish === 'wood') drawWood(ctx, w, h, hex, variant);
  else if (finish === 'stone') drawStone(ctx, w, h, hex, variant);
  else if (finish === 'brick') drawBrick(ctx, w, h, hex, variant);
  else drawCamo(ctx, w, h, hex, variant);
}

/** A cached, repeating texture for a printed finish (wood, stone, brick, camo). */
export function finishTexture(finish: PrintFinish, hex: string, variant: string | undefined, repeatX: number, repeatY: number): THREE.Texture {
  const key = `finish:${finish}:${variant}:${hex}`;
  let base = cache.get(key);
  if (!base) {
    const size = finish === 'brick' ? 512 : 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    drawPrint(ctx, size, size, finish, hex, variant);
    base = new THREE.CanvasTexture(canvas);
    base.wrapS = THREE.RepeatWrapping;
    base.wrapT = THREE.RepeatWrapping;
    base.colorSpace = THREE.SRGBColorSpace;
    base.anisotropy = 8;
    cache.set(key, base);
  }
  const tex = base.clone();
  tex.needsUpdate = true;
  tex.repeat.set(Math.max(0.01, repeatX), Math.max(0.01, repeatY));
  return tex;
}

/** A small preview of a color as the panel actually looks, for swatches. */
export function swatchDataUrl(hex: string, finish?: string, variant?: string): string {
  const key = `swatch:${finish}:${variant}:${hex}`;
  const hit = swatchCache.get(key);
  if (hit) return hit;
  const w = 96;
  const h = 72;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (finish && finish !== 'metal') drawPrint(ctx, w, h, finish, hex, variant);
  else {
    // Three ribs lit from the upper left, the way the partner's chart shows them.
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, w, h);
    for (let p = 0; p < 3; p++) {
      const cx = (w * (1 + p * 2)) / 6;
      const crown = w * 0.035;
      const flank = w * 0.025;
      ctx.fillStyle = shade(hex, -0.1);
      ctx.fillRect(cx - crown / 2 - flank, 0, flank, h);
      ctx.fillStyle = shade(hex, 0.14);
      ctx.fillRect(cx - crown / 2, 0, crown, h);
      ctx.fillStyle = shade(hex, -0.04);
      ctx.fillRect(cx + crown / 2, 0, flank, h);
    }
  }
  const url = canvas.toDataURL();
  swatchCache.set(key, url);
  return url;
}
const swatchCache = new Map<string, string>();

// ── Board & batten and lap profiles ──────────────────────────────────────────
// Like the AG profile, each is walked once and shared by the colour and
// normal maps. Board & batten: three battens per 4' tile (16" OC), each a
// raised strip with two short flanks. Lap: four courses per tile; each board
// is wedge-shaped, so its face tips slightly down, and its butt edge casts a
// shadow line on the course below.

const BATTENS = 3;
const LAP_COURSES = 4;

/** Per column: colour lift and slope (-1 left flank … +1 right flank). */
function walkBattens(size: number, paint: (p: number, lift: number, slope: number) => void) {
  const step = size / BATTENS;
  const crown = Math.max(4, Math.round(step * 0.07));
  const flank = Math.max(2, Math.round(step * 0.025));
  for (let i = 0; i < BATTENS; i++) {
    const mid = Math.round(i * step + step / 2);
    for (let k = 0; k < flank; k++) {
      paint(mid - crown / 2 - flank + k, -0.06, -1);
      paint(mid + crown / 2 + k, -0.1, 1);
    }
    for (let k = 0; k < crown; k++) paint(mid - crown / 2 + k, 0.05, 0);
  }
}

/** Per row (0 = top of the tile): colour lift and how far the surface faces down (0..1). */
function walkLap(size: number, paint: (row: number, lift: number, down: number) => void) {
  const step = size / LAP_COURSES;
  const butt = Math.max(2, Math.round(step * 0.06));
  for (let c = 0; c < LAP_COURSES; c++) {
    const top = Math.round(c * step);
    for (let k = 0; k < step; k++) {
      const row = top + k;
      const t = k / step;
      if (k >= step - butt) paint(row, -0.2, 1);
      else paint(row, t < 0.12 ? -0.14 * (1 - t / 0.12) : 0.02 - t * 0.04, 0.18);
    }
  }
}

function drawBoardBatten(ctx: CanvasRenderingContext2D, size: number, hex: string) {
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, size, size);
  walkBattens(size, (p, lift) => {
    ctx.fillStyle = shade(hex, lift);
    ctx.fillRect(Math.round(p), 0, 1, size);
  });
}

function drawLap(ctx: CanvasRenderingContext2D, size: number, hex: string) {
  walkLap(size, (row, lift) => {
    ctx.fillStyle = shade(hex, lift);
    ctx.fillRect(0, row, size, 1);
  });
}

/** Tangent-space normal map for lap or board & batten siding. */
function profileNormalMap(kind: 'lap' | 'board-batten'): THREE.Texture {
  const key = `normal:${kind}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, size, size);
  if (kind === 'board-batten') {
    walkBattens(size, (p, _lift, slope) => {
      ctx.fillStyle = `rgb(${128 + slope * 95},128,${255 - Math.abs(slope) * 70})`;
      ctx.fillRect(Math.round(p), 0, 1, size);
    });
  } else {
    // Canvas rows run top-down; facing down is a negative green (V points up).
    walkLap(size, (row, _lift, down) => {
      ctx.fillStyle = `rgb(128,${128 - down * 100},${255 - down * 80})`;
      ctx.fillRect(0, row, size, 1);
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/**
 * The relief for a siding or roofing profile, repeat-adjusted; null for
 * profiles drawn flat (smooth panel, shingle).
 */
export function profileNormal(kind: TextureKind, horizontal: boolean, repeatX: number, repeatY: number): THREE.Texture | null {
  if (kind === 'ribbed') return tiledNormal(horizontal, repeatX, repeatY);
  if (kind !== 'lap' && kind !== 'board-batten') return null;
  const tex = profileNormalMap(kind).clone();
  tex.needsUpdate = true;
  tex.repeat.set(Math.max(0.01, repeatX), Math.max(0.01, repeatY));
  return tex;
}

function drawShingle(ctx: CanvasRenderingContext2D, size: number, hex: string) {
  ctx.fillStyle = shade(hex, -0.12);
  ctx.fillRect(0, 0, size, size);
  const rows = 5;
  const cols = 4;
  const h = size / rows;
  const w = size / cols;
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 0 ? 0 : w / 2;
    for (let c = -1; c <= cols; c++) {
      const x = c * w + offset;
      const y = r * h;
      ctx.fillStyle = shade(hex, (r * 7 + c * 5) % 3 === 0 ? 0.05 : -0.01);
      ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
    }
  }
}

function drawSmooth(ctx: CanvasRenderingContext2D, size: number, hex: string) {
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, size, size);
  // A faint grid of panel joints keeps large walls from looking like plastic.
  ctx.fillStyle = shade(hex, -0.07);
  ctx.fillRect(0, 0, size, 2);
  ctx.fillRect(0, 0, 2, size);
}

/** A cached, repeating texture for one material kind and color. */
export function panelTexture(kind: TextureKind, hex: string, horizontal = false): THREE.Texture {
  const key = `${kind}:${hex}:${horizontal}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  switch (kind) {
    case 'ribbed':
      drawRibs(ctx, size, hex, horizontal);
      break;
    case 'board-batten':
      drawBoardBatten(ctx, size, hex);
      break;
    case 'lap':
      drawLap(ctx, size, hex);
      break;
    case 'shingle':
      drawShingle(ctx, size, hex);
      break;
    default:
      drawSmooth(ctx, size, hex);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/**
 * A repeat-adjusted clone. Clones share the source image, so this is cheap,
 * but each clone owns its repeat settings.
 */
export function tiled(kind: TextureKind, hex: string, repeatX: number, repeatY: number, horizontal = false): THREE.Texture {
  const tex = panelTexture(kind, hex, horizontal).clone();
  tex.needsUpdate = true;
  tex.repeat.set(Math.max(0.01, repeatX), Math.max(0.01, repeatY));
  return tex;
}

/**
 * Ground texture: field grass seen from standing height. Thousands of short
 * blade strokes in mixed greens with a little dry straw, over a darker base so
 * gaps read as depth. One tile is about 6'; `groundMacroTexture` breaks up the
 * repeat at field scale.
 */
export function groundTexture(): THREE.Texture {
  const key = 'ground';
  const hit = cache.get(key);
  if (hit) return hit;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(42);
  ctx.fillStyle = '#4f6236';
  ctx.fillRect(0, 0, size, size);
  const greens = [
    [96, 122, 62], [110, 138, 70], [84, 108, 54], [122, 146, 78], [72, 94, 46], [138, 150, 88],
  ];
  for (let i = 0; i < 26000; i++) {
    const straw = rng(i + 77000) > 0.94;
    const [r0, g0, b0] = straw ? [168, 158, 104] : greens[Math.floor(rng(i) * greens.length)];
    const v = (rng(i + 1) - 0.5) * 22;
    const x = rng(i + 2) * size;
    const y = rng(i + 3) * size;
    const len = 3 + rng(i + 4) * 7;
    const ang = -Math.PI / 2 + (rng(i + 5) - 0.5) * 1.4;
    ctx.strokeStyle = css(r0 + v, g0 + v, b0 + v * 0.6, 0.9);
    ctx.lineWidth = 0.8 + rng(i + 6) * 0.9;
    wrapped(size, size, x, y, (px, py) => {
      if (px < -12 || px > size + 12 || py < -12 || py > size + 12) return;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
      ctx.stroke();
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/**
 * Low-frequency light/dark and green/dry patches, sampled at field scale (one
 * tile ≈ 120') and multiplied over the grass so its repeat never shows.
 * Neutral grey (128) means "no change".
 */
export function groundMacroTexture(): THREE.Texture {
  const key = 'ground-macro';
  const hit = cache.get(key);
  if (hit) return hit;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(8);
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 70; i++) {
    const x = rng(i) * size;
    const y = rng(i + 100) * size;
    const rad = 14 + rng(i + 200) * 46;
    const dry = rng(i + 300) > 0.7;
    const v = (rng(i + 400) - 0.5) * 50;
    const color = dry ? `rgba(${150 + v},${140 + v},${105 + v},0.32)` : `rgba(${128 + v},${128 + v},${128 + v},0.4)`;
    wrapped(size, size, x, y, (px, py) => {
      const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(128,128,128,0)');
      ctx.fillStyle = g;
      ctx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  cache.set(key, tex);
  return tex;
}

/** A clump of grass blades on a transparent card, for the instanced tufts. */
export function grassTuftTexture(): THREE.Texture {
  const key = 'grass-tuft';
  const hit = cache.get(key);
  if (hit) return hit;
  const w = 128;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(5);
  for (let i = 0; i < 34; i++) {
    const x0 = w / 2 + (rng(i) - 0.5) * w * 0.55;
    const tall = h * (0.45 + rng(i + 50) * 0.5);
    const lean = (rng(i + 100) - 0.5) * w * 0.6;
    const v = (rng(i + 150) - 0.5) * 40;
    const straw = rng(i + 200) > 0.85;
    const base = straw ? [150, 142, 92] : [78, 104, 48];
    const tip = straw ? [190, 178, 120] : [130, 156, 82];
    const grad = ctx.createLinearGradient(0, h, 0, h - tall);
    grad.addColorStop(0, css(base[0] + v * 0.5, base[1] + v * 0.5, base[2]));
    grad.addColorStop(1, css(tip[0] + v, tip[1] + v, tip[2] + v * 0.5));
    ctx.fillStyle = grad;
    const bw = 1.6 + rng(i + 250) * 2;
    ctx.beginPath();
    ctx.moveTo(x0 - bw, h);
    ctx.quadraticCurveTo(x0 + lean * 0.3, h - tall * 0.6, x0 + lean, h - tall);
    ctx.quadraticCurveTo(x0 + lean * 0.3 + bw * 0.5, h - tall * 0.6, x0 + bw, h);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

/**
 * The worn patch of earth around a building site: compacted dirt with
 * scattered stones, fading into the grass along an irregular edge. One
 * non-repeating texture covering `w` × `l` feet; the inner `w - 2·feather` ×
 * `l - 2·feather` is solid.
 */
export function apronTexture(w: number, l: number, feather: number): THREE.Texture {
  const key = `apron:${w.toFixed(1)}:${l.toFixed(1)}:${feather}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const pxPerFt = Math.min(10, 1400 / Math.max(w, l));
  const cw = Math.max(64, Math.round(w * pxPerFt));
  const ch = Math.max(64, Math.round(l * pxPerFt));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(Math.round(w * 7 + l * 13));
  ctx.fillStyle = '#8a7a62';
  ctx.fillRect(0, 0, cw, ch);
  // Mottled earth, then tyre-worn darker patches, then stones.
  for (let i = 0; i < (cw * ch) / 900; i++) {
    const v = (rng(i) - 0.5) * 36;
    const rad = pxPerFt * (0.8 + rng(i + 1) * 3);
    ctx.fillStyle = css(138 + v, 122 + v, 98 + v * 0.8, 0.3);
    ctx.beginPath();
    ctx.arc(rng(i + 2) * cw, rng(i + 3) * ch, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < (cw * ch) / 40; i++) {
    const v = 80 + rng(i + 9000) * 110;
    ctx.fillStyle = css(v, v * 0.95, v * 0.86, 0.8);
    const s = 0.6 + rng(i + 9100) * 1.6;
    ctx.fillRect(rng(i + 9200) * cw, rng(i + 9300) * ch, s, s);
  }
  // Irregular feathered edge: distance inside the rectangle, wobbled by a few
  // octaves of sine noise, mapped through a smoothstep across the feather band.
  const img = ctx.getImageData(0, 0, cw, ch);
  const phase = [rng(1) * 6.28, rng(2) * 6.28, rng(3) * 6.28, rng(4) * 6.28];
  for (let y = 0; y < ch; y++) {
    const fy = y / pxPerFt;
    for (let x = 0; x < cw; x++) {
      const fx = x / pxPerFt;
      const inside = Math.min(fx, w - fx, fy, l - fy);
      const s = fx + fy * 1.31;
      const wobble =
        Math.sin(s * 0.21 + phase[0]) * 0.9 + Math.sin(s * 0.53 + phase[1]) * 0.5 +
        Math.sin((fx - fy) * 0.9 + phase[2]) * 0.3 + Math.sin(fx * 1.7 + fy * 2.3 + phase[3]) * 0.18;
      const t = THREE.MathUtils.clamp((inside + wobble * feather * 0.35) / feather, 0, 1);
      const a = t * t * (3 - 2 * t);
      img.data[(y * cw + x) * 4 + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cache.set(key, tex);
  return tex;
}

/**
 * The apron's ragged edge alone, as a greyscale mask (alphaMap reads green),
 * for laying a scanned dirt texture inside the same outline.
 */
export function apronMask(w: number, l: number, feather: number): THREE.Texture {
  const key = `apron-mask:${w.toFixed(1)}:${l.toFixed(1)}:${feather}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const src = apronTexture(w, l, feather).image as HTMLCanvasElement;
  const canvas = document.createElement('canvas');
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3];
    img.data[i] = img.data[i + 1] = img.data[i + 2] = a;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  cache.set(key, tex);
  return tex;
}

/**
 * A gravel drive one tile long (DRIVE_TILE feet), across its full width: two
 * packed wheel tracks, a grassy crown between them and edges that feather
 * into the lawn. Tiles seamlessly along its length.
 */
export const DRIVE_TILE = 24;
export function drivewayTexture(): THREE.Texture {
  const hit = cache.get('driveway');
  if (hit) return hit;
  const cw = 160;
  const ch = 320;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(4242);
  ctx.fillStyle = '#958670';
  ctx.fillRect(0, 0, cw, ch);
  // Loose gravel, wrapped top to bottom so the tile repeats cleanly.
  for (let i = 0; i < 2600; i++) {
    const v = (rng(i) - 0.5) * 40;
    const r = 2 + rng(i + 1) * 6;
    ctx.fillStyle = css(150 + v, 136 + v, 112 + v * 0.8, 0.28);
    wrapped(cw, ch, rng(i + 2) * cw, rng(i + 3) * ch, (x, y) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // Wheel tracks: packed and darker.
  for (const cx of [0.27, 0.73]) {
    const grad = ctx.createLinearGradient((cx - 0.12) * cw, 0, (cx + 0.12) * cw, 0);
    grad.addColorStop(0, 'rgba(92,80,62,0)');
    grad.addColorStop(0.5, 'rgba(92,80,62,0.45)');
    grad.addColorStop(1, 'rgba(92,80,62,0)');
    ctx.fillStyle = grad;
    ctx.fillRect((cx - 0.12) * cw, 0, 0.24 * cw, ch);
  }
  // Grass crown down the middle, patchy.
  for (let i = 0; i < 900; i++) {
    const x = cw * (0.5 + (rng(i + 500) - 0.5) * 0.22 * (0.4 + rng(i + 501)));
    const y = rng(i + 502) * ch;
    const g = 90 + rng(i + 503) * 50;
    ctx.strokeStyle = css(g * 0.62, g, g * 0.38, 0.55);
    ctx.lineWidth = 1.2;
    wrapped(cw, ch, x, y, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (rng(i + 504) - 0.5) * 4, py - 3 - rng(i + 505) * 5);
      ctx.stroke();
    });
  }
  for (let i = 0; i < 5000; i++) {
    const v = 80 + rng(i + 9000) * 120;
    ctx.fillStyle = css(v, v * 0.95, v * 0.86, 0.8);
    const s = 0.8 + rng(i + 9100) * 1.6;
    ctx.fillRect(rng(i + 9200) * cw, rng(i + 9300) * ch, s, s);
  }
  // Feathered, wobbling edges. The wobble uses whole periods along the tile.
  const img = ctx.getImageData(0, 0, cw, ch);
  const TAU = Math.PI * 2;
  for (let y = 0; y < ch; y++) {
    const p = y / ch;
    const wobL = Math.sin(TAU * p + 1.3) * 0.03 + Math.sin(TAU * 3 * p + 0.4) * 0.018 + Math.sin(TAU * 7 * p) * 0.008;
    const wobR = Math.sin(TAU * 2 * p + 2.1) * 0.028 + Math.sin(TAU * 5 * p + 1.7) * 0.014;
    for (let x = 0; x < cw; x++) {
      const u = x / cw;
      const edge = Math.min(u - 0.05 - wobL, 0.95 + wobR - u);
      const t = THREE.MathUtils.clamp(edge / 0.13, 0, 1);
      img.data[(y * cw + x) * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  cache.set('driveway', tex);
  return tex;
}

/**
 * Slab surfaces: concrete with control joints, asphalt, gravel, compacted
 * dirt, treated decking. One tile is 8' for poured surfaces and 4' for loose
 * ones; the caller sets the repeat.
 */
export function floorTexture(kind: 'concrete' | 'asphalt' | 'gravel' | 'dirt' | 'wood', hex: string): THREE.Texture {
  const key = `floor:${kind}:${hex}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = seeded(kind.length * 17);
  const { r, g, b } = rgb(hex);
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, size, size);

  if (kind === 'concrete') {
    for (let i = 0; i < 900; i++) {
      const v = (rng(i) - 0.5) * 40;
      ctx.fillStyle = css(r + v, g + v, b + v - 3);
      ctx.beginPath();
      ctx.arc(rng(i + 1000) * size, rng(i + 2000) * size, 1 + rng(i + 3000) * 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // Trowel streaks and a few hairline cracks.
    for (let i = 0; i < 20; i++) {
      ctx.strokeStyle = css(r + 6, g + 6, b + 6, 0.3);
      ctx.lineWidth = 0.8;
      const y = rng(i + 4000) * size;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
    for (let i = 0; i < 5; i++) {
      ctx.strokeStyle = css(r - 70, g - 70, b - 70, 0.3);
      ctx.lineWidth = 0.6;
      let cx = rng(i + 5000) * size;
      let cy = rng(i + 6000) * size;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let j = 0; j < 8; j++) {
        cx += (rng(i * 10 + j + 7000) - 0.5) * 40;
        cy += (rng(i * 10 + j + 8000) - 0.5) * 40;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    // Saw-cut control joints at the tile edge.
    ctx.strokeStyle = css(r - 60, g - 60, b - 60, 0.55);
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, size - 2, size - 2);
  } else if (kind === 'asphalt') {
    for (let i = 0; i < 1400; i++) {
      const v = 30 + rng(i) * 80;
      ctx.fillStyle = css(v, v, v);
      ctx.beginPath();
      ctx.arc(rng(i + 1000) * size, rng(i + 2000) * size, 0.5 + rng(i + 3000) * 2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'gravel') {
    for (let i = 0; i < 1100; i++) {
      const v = (rng(i) - 0.5) * 80;
      ctx.save();
      ctx.translate(rng(i + 1000) * size, rng(i + 2000) * size);
      ctx.rotate(rng(i + 3000) * Math.PI);
      const rx = 3 + rng(i + 4000) * 7;
      const ry = 2 + rng(i + 5000) * 5;
      ctx.fillStyle = css(r + v, g + v * 0.95, b + v * 0.88);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    }
  } else if (kind === 'dirt') {
    for (let i = 0; i < 60; i++) {
      const v = (rng(i) - 0.5) * 40;
      ctx.fillStyle = css(r + v, g + v, b + v, 0.35);
      ctx.beginPath();
      ctx.arc(rng(i + 1000) * size, rng(i + 2000) * size, 10 + rng(i + 3000) * 50, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 300; i++) {
      const v = (rng(i + 9000) - 0.5) * 50;
      ctx.fillStyle = css(r + v, g + v * 0.85, b + v * 0.7);
      ctx.fillRect(rng(i + 4000) * size, rng(i + 5000) * size, 1 + rng(i + 6000) * 3, 1 + rng(i + 7000) * 3);
    }
  } else {
    // Decking boards, 6" wide, with staggered butt joints.
    const board = size / 16;
    for (let i = 0; i < 16; i++) {
      const v = (rng(i) - 0.5) * 24;
      ctx.fillStyle = css(r + v, g + v, b + v);
      ctx.fillRect(0, i * board, size, board - 2);
      ctx.fillStyle = css(r - 50, g - 50, b - 50, 0.6);
      ctx.fillRect(rng(i + 100) * size, i * board, 2, board - 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/** Bare galvalume — the unpainted underside of every panel, seen from inside. */
export function galvalumeTexture(): THREE.Texture {
  const key = 'galvalume';
  const hit = cache.get(key);
  if (hit) return hit;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#c8cdd2';
  ctx.fillRect(0, 0, size, size);
  // Spangle: faint blotches of lighter and darker zinc-aluminium crystal.
  const rng = seeded(4);
  for (let i = 0; i < 160; i++) {
    ctx.beginPath();
    ctx.arc(rng(i) * size, rng(i + 100) * size, 5 + rng(i + 200) * 9, 0, Math.PI * 2);
    const a = 0.015 + rng(i + 300) * 0.025;
    ctx.fillStyle = rng(i + 400) > 0.5 ? `rgba(255,255,255,${a})` : `rgba(100,110,120,${a})`;
    ctx.fill();
  }
  walkProfile(size, (p, lift) => {
    ctx.fillStyle = shade('#c8cdd2', lift * 0.8);
    ctx.globalAlpha = 0.6;
    ctx.fillRect(p, 0, 1, size);
    ctx.globalAlpha = 1;
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

/** Roughness that matches how glossy a finish looks. */
export function roughnessFor(metallic = 0.3): number {
  return THREE.MathUtils.clamp(0.85 - metallic * 0.45, 0.25, 0.95);
}
