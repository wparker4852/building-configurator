// Photo scenery: real panoramas (HDR for light, JPEG for the view), scanned
// ground surfaces and baked tree impostors, all from Poly Haven (CC0) and
// prepared by scripts/scenery/. Everything loads after the first frame; until
// it arrives (or if it fails) the drawn scenery in Backdrop.tsx stands in.

import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type { Setting } from './Backdrop';

export type SceneryId = 'alps_field' | 'resting_place' | 'green_point_park' | 'lilienstein' | 'drawn';

/**
 * What the Layers menu offers, and which drawn scenery stands in while each
 * photo loads. Kept here so the menu works before the manifest arrives.
 */
export const SCENERIES: { id: SceneryId; label: string; fallback: Setting }[] = [
  { id: 'alps_field', label: 'Mountain valley', fallback: 'lake' },
  { id: 'resting_place', label: 'Lakeside', fallback: 'lake' },
  { id: 'green_point_park', label: 'City edge', fallback: 'city' },
  { id: 'lilienstein', label: 'Woodland', fallback: 'lake' },
  { id: 'drawn', label: 'Drawn landscape (fastest)', fallback: 'both' },
];

export interface PhotoSite {
  id: Exclude<SceneryId, 'drawn'>;
  label: string;
  /** 1: sun to the opening camera's left; -1: to its right. */
  sunSide: 1 | -1;
  fallback: Setting;
  /** Sun in the panorama: u across from the left, v down from the top, peak radiance. */
  sun: { u: number; v: number; peak: number };
  /** Average photo ground just below the horizon, sRGB hex. */
  ground: string;
  /** The horizon band at full resolution: file, and the elevations (degrees) it spans. */
  band?: { file: string; width: number; top: number; bottom: number };
}

export type SurfaceKind = 'grass' | 'gravel' | 'concrete' | 'asphalt' | 'dirt';

export interface TreeImpostor {
  id: string;
  file: string;
  frames: number;
  /** Width over height of one frame. */
  aspect: number;
}

interface Manifest {
  sites: PhotoSite[];
  surfaces: Record<SurfaceKind, { diff: string; nor: string; rough: string }>;
  trees: TreeImpostor[];
}

export const sceneryUrl = (file: string) => `${import.meta.env.BASE_URL}scenery/${file}`;

/** Phones and tablets: smaller panoramas, no effects pass. Decided once. */
export const COARSE = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

// ── Loading ─────────────────────────────────────────────────────────────────

let manifest: Promise<Manifest> | null = null;
function loadManifest() {
  manifest ??= fetch(sceneryUrl('manifest.json')).then((r) => {
    if (!r.ok) throw new Error(`manifest ${r.status}`);
    return r.json() as Promise<Manifest>;
  });
  return manifest;
}

/** Resolves a promise into state; null until ready, and stays null on failure. */
function useLoaded<T>(key: string | null, load: () => Promise<T>): T | null {
  const [state, setState] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    load().then(
      (value) => live && setState({ key, value }),
      (err) => console.warn('scenery:', key, err),
    );
    return () => {
      live = false;
    };
    // `load` is derived from `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state && state.key === key ? state.value : null;
}

const texLoader = new THREE.TextureLoader();
const cache = new Map<string, Promise<unknown>>();
function once<T>(key: string, make: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = make();
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export interface PhotoAssets {
  site: PhotoSite;
  /** Lighting and reflections. */
  env: THREE.Texture;
  /** The visible panorama: the whole sphere, at a modest size (the sky is smooth). */
  view: THREE.Texture;
  /** The horizon band at the source's full resolution, or null. */
  band: THREE.Texture | null;
  trees: { impostor: TreeImpostor; map: THREE.Texture }[];
}

/** Sampled by hand in PHOTO_GLSL: wrap across the seam, smooth with mipmaps. */
function panoramaTexture(t: THREE.Texture) {
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  return t;
}

/**
 * First stage, about 2 MB: the HDR and the small panorama. Enough to show the
 * real photo, so the visitor is not looking at a stand-in for long.
 */
function loadQuick(id: PhotoSite['id']): Promise<PhotoAssets> {
  return once(`quick:${id}`, async () => {
    const m = await loadManifest();
    const site = m.sites.find((s) => s.id === id);
    if (!site) throw new Error(`no site ${id}`);
    const [env, view] = await Promise.all([
      new HDRLoader().loadAsync(sceneryUrl(`${id}_1k.hdr`)).then((t) => {
        t.mapping = THREE.EquirectangularReflectionMapping;
        return t;
      }),
      texLoader.loadAsync(sceneryUrl(`${id}_2048.jpg`)).then(panoramaTexture),
    ]);
    return { site, env, view, band: null, trees: [] };
  });
}

/** Second stage: the sharp horizon band, the large panorama and the trees. */
function loadFull(id: PhotoSite['id']): Promise<PhotoAssets> {
  return once(`site:${id}`, async () => {
    const m = await loadManifest();
    const quick = await loadQuick(id);
    const { site } = quick;
    const [view, band, trees] = await Promise.all([
      COARSE ? quick.view : texLoader.loadAsync(sceneryUrl(`${id}_4096.jpg`)).then(panoramaTexture),
      // Phones get the band too: on a small screen the camera's narrow view
      // magnifies the panorama most.
      site.band ? texLoader.loadAsync(sceneryUrl(site.band.file)).then(panoramaTexture).catch(() => null) : Promise.resolve(null),
      Promise.all(m.trees.map((tr) => loadTree(tr).then((map) => ({ impostor: tr, map })))),
    ]);
    return { site, env: quick.env, view, band, trees };
  });
}

function loadTree(tr: TreeImpostor) {
  return once(`tree:${tr.id}`, () =>
    texLoader.loadAsync(sceneryUrl(tr.file)).then((t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    }),
  );
}

export interface PhotoState {
  /** What to show: the newest stage loaded, or the previous site's photo while
   *  a newly chosen one loads. Null for the drawn landscape. */
  assets: PhotoAssets | null;
  /** Still waiting for the first photo (nothing to show yet). */
  pending: boolean;
}

/**
 * The chosen site in two stages (quick, then full). On a switch, the photo
 * already on screen stays until the new one's quick stage arrives, rather than
 * flashing the drawn scenery in between.
 */
export function usePhotoAssets(id: SceneryId): PhotoState {
  const [shown, setShown] = useState<PhotoAssets | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (id === 'drawn') return;
    setFailed(null);
    let live = true;
    let full = false;
    const show = (a: PhotoAssets, isFull: boolean) => {
      if (!live || (full && !isFull)) return;
      full ||= isFull;
      setShown(a);
    };
    const fail = (err: unknown) => {
      console.warn('scenery:', id, err);
      if (live && !full) setFailed(id);
    };
    loadQuick(id).then((a) => show(a, false), fail);
    loadFull(id).then((a) => show(a, true), (err) => console.warn('scenery:', id, err));
    return () => {
      live = false;
    };
  }, [id]);
  if (id === 'drawn' || failed === id) return { assets: null, pending: false };
  return { assets: shown, pending: !shown };
}

export interface Surface {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  /** Average colour of `map`, sRGB 0–255, for tinting toward a target. */
  average: [number, number, number];
}

function averageColour(img: HTMLImageElement | ImageBitmap): [number, number, number] {
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img as CanvasImageSource, 0, 0, 8, 8);
  const d = ctx.getImageData(0, 0, 8, 8).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
  }
  return [r / 64, g / 64, b / 64];
}

function loadSurface(kind: SurfaceKind): Promise<Surface> {
  return once(`surface:${kind}`, async () => {
    const m = await loadManifest();
    const s = m.surfaces[kind];
    const [map, normalMap, roughnessMap] = await Promise.all(
      [s.diff, s.nor, s.rough].map((f) => texLoader.loadAsync(sceneryUrl(f))),
    );
    map.colorSpace = THREE.SRGBColorSpace;
    for (const t of [map, normalMap, roughnessMap]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
    }
    return { map, normalMap, roughnessMap, average: averageColour(map.image) };
  });
}

/**
 * A scanned ground surface, or null until it loads. The textures are shared:
 * clone before changing `repeat`.
 */
export function useSurface(kind: SurfaceKind | null | undefined): Surface | null {
  return useLoaded(kind ? `surface:${kind}` : null, () => loadSurface(kind!));
}

/**
 * A multiplier that turns `avg` (sRGB 0–255) into `targetHex`, in linear
 * light, so a tinted texture averages to the target colour.
 */
export function tintToward(avg: [number, number, number], targetHex: string): THREE.Color {
  const n = parseInt(targetHex.slice(1), 16);
  const t = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const lin = (v: number) => Math.pow(Math.max(v, 1) / 255, 2.2);
  const k = [0, 1, 2].map((i) => THREE.MathUtils.clamp(lin(t[i]) / lin(avg[i]), 0.35, 2.2));
  return new THREE.Color().setRGB(k[0], k[1], k[2]);
}

// ── Orientation ─────────────────────────────────────────────────────────────

/** Bearing of the opening camera from the building (Scene's DIRECTIONS.iso). */
const CAMERA_BEARING = Math.atan2(1.15, 0.95);
/** How far round from the camera the sun sits. */
const SUN_OFFSET = 1.25;

/**
 * The Y rotation that turns the panorama so its sun lights the opening view
 * from `sunSide`, and the sun's resulting world direction.
 *
 * three samples an equirect panorama at u = atan2(z, x) / 2π + 0.5, so a
 * panorama point at u has bearing (u - 0.5)·2π; rotating the panorama by θ
 * about Y moves that bearing to (u - 0.5)·2π - θ.
 */
export function orient(site: PhotoSite) {
  const sunBearing = (site.sun.u - 0.5) * Math.PI * 2;
  const target = CAMERA_BEARING + site.sunSide * SUN_OFFSET;
  const rotation = sunBearing - target;
  const elevation = (0.5 - site.sun.v) * Math.PI;
  const sun = new THREE.Vector3(
    Math.cos(elevation) * Math.cos(target),
    Math.sin(elevation),
    Math.cos(elevation) * Math.sin(target),
  );
  return { rotation, sun };
}

// ── Inverse tone mapping ────────────────────────────────────────────────────
//
// The panoramas and the drawn sky are already display colours. The renderer
// (or the effects pass) runs everything through ACES; feeding these through
// the exact inverse first means they come out of ACES as they went in.

// three's ACES matrices, as the GLSL mat3 columns.
const ACES_IN = [[0.59719, 0.076, 0.0284], [0.35458, 0.90834, 0.13383], [0.04823, 0.01566, 0.83777]];
const ACES_OUT = [[1.60475, -0.10208, -0.00327], [-0.53108, 1.10813, -0.07276], [-0.07367, -0.00605, 1.07602]];
const fromColumns = (c: number[][]) => new THREE.Matrix3().set(c[0][0], c[1][0], c[2][0], c[0][1], c[1][1], c[2][1], c[0][2], c[1][2], c[2][2]);
export const ACES_IN_INV = fromColumns(ACES_IN).invert();
export const ACES_OUT_INV = fromColumns(ACES_OUT).invert();

export const INVERSE_ACES_GLSL = /* glsl */ `
uniform mat3 acesInInv;
uniform mat3 acesOutInv;
uniform float acesExposure;
vec3 inverseACES(vec3 c) {
  c = acesOutInv * clamp(c, 0.0, 0.97);
  c = clamp(c, 0.0, 1.0);
  // RRTAndODTFit solved for its input: a quadratic per channel.
  vec3 a = 1.0 - 0.983729 * c;
  vec3 b = 0.0245786 - 0.4329510 * c;
  vec3 k = -0.000090537 - 0.238081 * c;
  vec3 x = (-b + sqrt(max(b * b - 4.0 * a * k, 0.0))) / (2.0 * a);
  return max(acesInInv * x, 0.0) * 0.6 / acesExposure;
}`;

export function inverseAcesUniforms() {
  return {
    acesInInv: { value: ACES_IN_INV },
    acesOutInv: { value: ACES_OUT_INV },
    acesExposure: { value: 1 },
  };
}

/** The same inverse on the CPU, for a linear colour (e.g. the fog). */
export function inverseAces(color: THREE.Color, exposure: number): THREE.Color {
  const v = new THREE.Vector3(color.r, color.g, color.b).clampScalar(0, 0.97).applyMatrix3(ACES_OUT_INV).clampScalar(0, 1);
  const solve = (c: number) => {
    const a = 1 - 0.983729 * c;
    const b = 0.0245786 - 0.432951 * c;
    const k = -0.000090537 - 0.238081 * c;
    return (-b + Math.sqrt(Math.max(b * b - 4 * a * k, 0))) / (2 * a);
  };
  const x = new THREE.Vector3(solve(v.x), solve(v.y), solve(v.z)).applyMatrix3(ACES_IN_INV).multiplyScalar(0.6 / exposure);
  return new THREE.Color(Math.max(0, x.x), Math.max(0, x.y), Math.max(0, x.z));
}

// ── Looking up the panorama ─────────────────────────────────────────────────
//
// The sky and the far lawn both show the photo by direction, through this one
// function, so where the lawn hands over to the photo the pixels are exactly
// the backdrop's: no projected ground to stretch, no seam.

export const PHOTO_GLSL = /* glsl */ `
${INVERSE_ACES_GLSL}
uniform sampler2D photoView;
uniform sampler2D photoBand;
uniform float photoHasBand;
/** Bottom and top of the band, as elevations in radians. */
uniform vec2 photoBandRange;
/** The panorama's turn about the vertical (radians), as orient() gives it. */
uniform float photoRotation;

/** The photo's colour in world direction d, linear, before any tone mapping. */
vec3 photoColor(vec3 d) {
  float c = cos(photoRotation), s = sin(photoRotation);
  vec3 l = normalize(vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c));
  // three's equirect convention: u = atan(z, x) / 2pi + 0.5; v up from the bottom.
  float u = atan(l.z, l.x) * 0.15915494 + 0.5;
  float el = asin(clamp(l.y, -1.0, 1.0));
  float v = el * 0.31830989 + 0.5;
  // Gradients for mip selection, taken from whichever of u or u + 0.5 is
  // continuous here, so the seam at u = 0/1 draws no line.
  float u2 = fract(u + 0.5);
  vec2 dx = vec2(dFdx(u), dFdx(v)), dy = vec2(dFdy(u), dFdy(v));
  vec2 dx2 = vec2(dFdx(u2), dx.y), dy2 = vec2(dFdy(u2), dy.y);
  if (abs(dx2.x) + abs(dy2.x) < abs(dx.x) + abs(dy.x)) { dx = dx2; dy = dy2; }
  vec3 col = textureGrad(photoView, vec2(u, v), dx, dy).rgb;
  if (photoHasBand > 0.5) {
    float span = photoBandRange.y - photoBandRange.x;
    float bv = (el - photoBandRange.x) / span;
    float k = 3.14159265 / span;
    vec3 bc = textureGrad(photoBand, vec2(u, bv), vec2(dx.x, dx.y * k), vec2(dy.x, dy.y * k)).rgb;
    // Feather the band's top and bottom into the full panorama.
    float w = smoothstep(0.0, 0.05, bv) * (1.0 - smoothstep(0.92, 1.0, bv));
    col = mix(col, bc, w);
  }
  return col;
}`;

export type PhotoUniforms = ReturnType<typeof photoUniforms>;

/** One set per site, shared by the sky and the lawn so both stay in step. */
export function photoUniforms(assets: PhotoAssets, rotation: number) {
  const b = assets.site.band;
  return {
    ...inverseAcesUniforms(),
    photoView: { value: assets.view },
    photoBand: { value: assets.band ?? assets.view },
    photoHasBand: { value: assets.band && b ? 1 : 0 },
    photoBandRange: { value: new THREE.Vector2(((b?.bottom ?? 0) * Math.PI) / 180, ((b?.top ?? 1) * Math.PI) / 180) },
    photoRotation: { value: rotation },
  };
}
