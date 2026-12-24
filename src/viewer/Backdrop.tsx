// Distant scenery: a sky dome with drifting clouds and horizon haze, ranges of
// hills and mountains, a treeline, a lake, a city skyline and a gravel drive.
// Everything is generated at runtime: no image assets, nothing copied.
//
// Distances are in feet from the building's centre. The near features (trees,
// lake) scale with the camera's framing radius so the camera can never orbit
// past them; the far ones only move out when they have to.

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { MeshReflectorMaterial } from '@react-three/drei';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DRIVE_TILE, drivewayTexture } from './materials';
import { INVERSE_ACES_GLSL, inverseAcesUniforms } from './photoScenery';

export type Setting = 'lake' | 'city' | 'both';

export const SETTINGS: { id: Setting; label: string }[] = [
  { id: 'lake', label: 'Lake & mountains' },
  { id: 'city', label: 'City skyline' },
  { id: 'both', label: 'Lake, mountains & city' },
];

/** The horizon haze. The fog, the sky's horizon band and the far ranges all fade to it. */
export const HAZE = '#d3dfe9';

/** Same direction as the key light in Scene's Lighting. */
const SUN = new THREE.Vector3(1.1, 1.45, 0.75).normalize();
/**
 * The ranges are shaded from low and to one side instead: with the real sun
 * behind the camera every face toward us would light the same and the
 * mountains would read as flat paper.
 */
const RELIEF = new THREE.Vector3(0.95, 0.55, -0.7).normalize();

/** Behind the building as the default 3D view sees it. */
const BEHIND = Math.atan2(-1.15, -0.95);

// ── Noise ───────────────────────────────────────────────────────────────────

function hash(x: number, y: number, seed: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed + 1, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, y: number, seed: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, seed);
  const b = hash(ix + 1, iy, seed);
  const c = hash(ix, iy + 1, seed);
  const d = hash(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, seed: number, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise(x * freq, y * freq, seed + i * 17);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/** Sharp crests: the look of eroded mountain ridges. */
function ridged(x: number, y: number, seed: number, octaves = 6) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const r = 1 - Math.abs(vnoise(x * freq, y * freq, seed + i * 31) * 2 - 1);
    sum += amp * r * r;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (a: number, b: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Smallest angle between two bearings, in radians. */
function angleTo(a: number, b: number) {
  const d = Math.abs(((a - b) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

/** 1 inside an arc of bearings, fading to 0 over `fade` radians past its edge. */
function arc(center: number, half: number, fade = 0.5) {
  return (a: number) => 1 - smooth(half, half + fade, angleTo(a, center));
}

// ── Site layout ─────────────────────────────────────────────────────────────

export interface Lake {
  cx: number;
  cz: number;
  /** Unit vectors along the shore (tangent) and away from the building (radial). */
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  /** Shore distance from the lake's centre at a local angle. */
  radius: (theta: number) => number;
  /** True if (x, z) is in the water or within `margin` feet of the shore. */
  contains: (x: number, z: number, margin: number) => boolean;
}

export interface Site {
  setting: Setting;
  /** Where the treeline starts. */
  inner: number;
  treesOuter: number;
  band: { near: number; depth: number };
  city: { near: number; depth: number; bearing: number } | null;
  hills: { near: number; depth: number };
  mountains: { near: number; depth: number; bearing: number; half: number } | null;
  lake: Lake | null;
  drive: { z0: number; length: number; width: number; x: (s: number) => number };
  /** Ground, fog and sky all reach this far. */
  far: number;
  /** For things on the lawn (grass tufts, trees) that must stay off water and gravel. */
  blocked: (x: number, z: number, margin: number) => boolean;
}

/**
 * Lays out the scenery for a building. `radius` is the camera's framing
 * distance; `halfX`/`halfZ` the site's half-extent, `apron` how far the worn
 * apron runs past it.
 */
export function siteLayout(setting: Setting, radius: number, halfX: number, halfZ: number, apron: number): Site {
  const inner = Math.max(320, radius * 4.3);
  const treesOuter = inner + 700;
  const band = { near: Math.max(1400, treesOuter + 250), depth: 220 };
  const cityNear = band.near + band.depth + 2200;
  const city =
    setting === 'lake' ? null : { near: cityNear, depth: 900, bearing: setting === 'both' ? BEHIND + 0.28 : BEHIND };
  const hillsNear = Math.max(2900, city ? cityNear + 1200 : band.near + 900);
  const hills = { near: hillsNear, depth: 900 };
  const mountains =
    setting === 'city'
      ? null
      : setting === 'both'
        ? { near: hillsNear + 700, depth: 1500, bearing: BEHIND - 1.45, half: 1.25 }
        : { near: hillsNear + 700, depth: 1500, bearing: BEHIND, half: 2.0 };
  const far = (mountains ? mountains.near + mountains.depth : hills.near + hills.depth) + 400;

  let lake: Lake | null = null;
  if (setting !== 'city') {
    const R = THREE.MathUtils.clamp(radius * 1.6, 100, 360);
    const ex = 1.6; // along the shore
    const ey = 0.8; // away from the building
    const nearEdge = Math.max(radius * 3.4, Math.hypot(halfX, halfZ) + apron + 60);
    const dist = nearEdge + R * ey;
    const bearing = BEHIND + (setting === 'both' ? -0.12 : 0);
    const rx = Math.cos(bearing);
    const rz = Math.sin(bearing);
    const tx = -rz;
    const tz = rx;
    const radiusAt = (theta: number) => {
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const ellipse = 1 / Math.sqrt((c / ex) ** 2 + (s / ey) ** 2);
      const wobble = 0.78 + 0.44 * fbm(c * 1.4 + 9, s * 1.4 + 9, 3, 4);
      return R * ellipse * wobble;
    };
    const cx = rx * dist;
    const cz = rz * dist;
    lake = {
      cx, cz, tx, tz, rx, rz,
      radius: radiusAt,
      contains: (x, z, margin) => {
        const dx = x - cx;
        const dz = z - cz;
        const u = dx * tx + dz * tz;
        const v = dx * rx + dz * rz;
        return Math.hypot(u, v) < radiusAt(Math.atan2(v, u)) + margin;
      },
    };
  }

  // The drive leaves the front of the apron (+Z, the FRONT side) and wanders
  // off through the treeline.
  const z0 = halfZ + apron - 3;
  const length = treesOuter + 200 - z0;
  const drive = {
    z0,
    length,
    width: 11,
    x: (s: number) => smooth(0, 70, s) * (16 * Math.sin(s / 95) + 9 * Math.sin(s / 41 + 1.2)),
  };
  const onDrive = (x: number, z: number, margin: number) => {
    const s = z - z0;
    return s > -margin && s < length && Math.abs(x - drive.x(Math.max(0, s))) < drive.width / 2 + margin;
  };

  return {
    setting,
    inner,
    treesOuter,
    band,
    city,
    hills,
    mountains,
    lake,
    drive,
    far,
    blocked: (x, z, margin) => onDrive(x, z, margin) || (lake ? lake.contains(x, z, margin) : false),
  };
}

// ── Sky ─────────────────────────────────────────────────────────────────────

/** sRGB hex as 0–1 components, untouched: the sky shader writes display colours directly. */
function srgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Worked out in display (sRGB) colour, then passed through the inverse of the
// tone curve, so on screen the horizon band is exactly HAZE, the colour the
// fog fades everything else to (Scene sets the fog to match either path).
const SKY_FRAG = /* glsl */ `
${INVERSE_ACES_GLSL}
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 haze;
uniform vec3 sunDir;
uniform float time;
varying vec3 vDir;

float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) { s += a * n2(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  float e = d.y;
  float up = max(e, 0.0);
  vec3 col = mix(horizon, zenith, pow(up, 0.55));
  float s = max(dot(d, sunDir), 0.0);
  col += vec3(1.0, 0.93, 0.8) * (pow(s, 5.0) * 0.12 + pow(s, 48.0) * 0.25) + vec3(1.0) * smoothstep(0.9993, 0.9997, s);

  // Fair-weather cumulus on a flat cloud deck, drifting slowly.
  if (e > 0.0) {
    vec2 uv = d.xz / (e + 0.1) * 1.3 + vec2(time * 0.0035, time * 0.0012);
    float c = fbm(uv);
    float cover = smoothstep(0.5, 0.74, c);
    float body = smoothstep(0.5, 0.9, fbm(uv * 1.7 + 3.1));
    vec3 lit = mix(vec3(0.97, 0.98, 1.0), vec3(1.0, 0.97, 0.92), pow(s, 3.0));
    vec3 cloud = mix(lit, vec3(0.74, 0.78, 0.84), body * 0.55);
    col = mix(col, cloud, cover * smoothstep(0.015, 0.22, e) * 0.92);
  }

  col = mix(col, haze, 1.0 - smoothstep(-0.01, 0.12, e));
  // col is a display colour. Decode it, then undo ACES, so the renderer's or
  // the effects pass's tone mapping lands back on exactly this colour.
  vec3 lin = mix(col / 12.92, pow((col + 0.055) / 1.055, vec3(2.4)), step(0.04045, col));
  gl_FragColor = vec4(inverseACES(lin), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Follows the camera so it is always infinitely far away. */
export function SkyDome({ radius }: { radius: number }) {
  const gl = useThree((s) => s.gl);
  const ref = useRef<THREE.Mesh>(null);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: {
          zenith: { value: srgb('#3f7cc4') },
          horizon: { value: srgb('#b7d0e6') },
          haze: { value: srgb(HAZE) },
          ...inverseAcesUniforms(),
          sunDir: { value: SUN.clone() },
          time: { value: 0 },
        },
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  useFrame(({ camera, clock }) => {
    ref.current?.position.copy(camera.position);
    material.uniforms.time.value = clock.elapsedTime;
    material.uniforms.acesExposure.value = gl.toneMappingExposure;
  });
  return (
    <mesh ref={ref} material={material} renderOrder={-1000} frustumCulled={false}>
      <sphereGeometry args={[radius, 48, 24]} />
    </mesh>
  );
}

// ── Hills and mountains ─────────────────────────────────────────────────────

interface RangeSpec {
  near: number;
  depth: number;
  height: number;
  /** Feet per noise feature. */
  scale: number;
  seed: number;
  ridged: boolean;
  low: string;
  high: string;
  /** Snow above this fraction of the height. */
  snow?: number;
  /** Aerial perspective: how far toward the haze at the foot and at the crest. */
  hazeFoot: number;
  hazeTop: number;
  /** 0–1 by bearing; `floor` is the height fraction where it is 0. */
  weight: (a: number) => number;
  floor: number;
  segments: number;
  rows: number;
}

/**
 * A band of terrain in polar coordinates, rising from its front edge. Colours
 * (rock, forest, snow, sun shading) are baked per vertex, and each vertex
 * carries its own haze amount, so distant ranges fade like real air does
 * instead of by the scene fog's straight line.
 */
function rangeGeometry(r: RangeSpec): THREE.BufferGeometry {
  const A = r.segments;
  const R = r.rows;
  const pos = new Float32Array(A * R * 3);
  const hz = new Float32Array(A * R);
  for (let i = 0; i < A; i++) {
    const a = (i / A) * Math.PI * 2;
    const w = r.floor + (1 - r.floor) * r.weight(a);
    for (let j = 0; j < R; j++) {
      const t = j / (R - 1);
      const d = r.near + t * r.depth;
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      const n = r.ridged ? ridged(x / r.scale, z / r.scale, r.seed) : fbm(x / r.scale, z / r.scale, r.seed);
      // Broad massifs carry the height; the detail noise only roughens them,
      // so peaks come out as mountains rather than needles.
      const massif = fbm(x / (r.scale * 2.6), z / (r.scale * 2.6), r.seed + 50, 4);
      const body = smooth(0.28, 0.78, massif) * 0.8 + massif * 0.2;
      const y = r.height * w * smooth(0, 0.7, t) * body * (0.5 + 0.5 * n);
      const k = (i * R + j) * 3;
      pos[k] = x;
      pos[k + 1] = y - 4; // the foot sinks a little into the ground
      pos[k + 2] = z;
      hz[i * R + j] = THREE.MathUtils.lerp(r.hazeFoot, r.hazeTop, smooth(0, r.height * 0.55, y)) + t * 0.05;
    }
  }
  const index: number[] = [];
  for (let i = 0; i < A; i++) {
    const i1 = (i + 1) % A;
    for (let j = 0; j < R - 1; j++) {
      const a = i * R + j;
      const b = i1 * R + j;
      // Wound to face the building.
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('haze', new THREE.BufferAttribute(hz, 1));
  g.setIndex(index);
  g.computeVertexNormals();

  const nrm = g.getAttribute('normal');
  const col = new Float32Array(A * R * 3);
  const low = new THREE.Color(r.low);
  const high = new THREE.Color(r.high);
  const snow = new THREE.Color('#f2f5f8');
  const c = new THREE.Color();
  const n = new THREE.Vector3();
  for (let v = 0; v < A * R; v++) {
    const y = pos[v * 3 + 1] + 4;
    const f = y / r.height;
    n.fromBufferAttribute(nrm, v);
    c.copy(low).lerp(high, smooth(0.05, 0.75, f));
    if (r.snow !== undefined) {
      const jitter = (fbm(pos[v * 3] / 90, pos[v * 3 + 2] / 90, r.seed + 7, 3) - 0.5) * 0.25;
      const s = smooth(r.snow, r.snow + 0.1, f + jitter) * smooth(0.35, 0.7, n.y);
      c.lerp(snow, s);
    }
    const lightness = 0.42 + 0.78 * Math.max(0, n.dot(RELIEF)) + 0.06 * n.y;
    col[v * 3] = c.r * lightness;
    col[v * 3 + 1] = c.g * lightness;
    col[v * 3 + 2] = c.b * lightness;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Unlit, untoned, hazed per vertex. */
function rangeMaterial() {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: true, side: THREE.DoubleSide });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float haze;\nvarying float vHaze;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHaze = haze;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHaze;')
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\ngl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(vHaze, 0.0, 1.0));\n#endif');
  };
  m.customProgramCacheKey = () => 'range-haze';
  return m;
}

function Range({ spec }: { spec: RangeSpec }) {
  const geometry = useMemo(() => rangeGeometry(spec), [spec]);
  const material = useMemo(() => rangeMaterial(), []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}

// ── Trees ───────────────────────────────────────────────────────────────────

/**
 * One piece of a tree: welded so it shades smoothly, roughened by a hash of
 * each vertex's position (shared corners move together), and coloured with
 * a baked occlusion that darkens the underside and the lower crown.
 */
function part(g: THREE.BufferGeometry, hex: string, rough = 0, seed = 0, occlusion = 0.55) {
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const w = mergeVertices(g);
  g.dispose();
  const p = w.getAttribute('position');
  if (rough > 0) {
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const kx = Math.round(x * 997);
      const ky = Math.round(y * 997);
      const kz = Math.round(z * 997);
      p.setXYZ(
        i,
        x + (hash(kx, ky + kz, seed) - 0.5) * rough,
        y + (hash(ky, kz + kx, seed + 1) - 0.5) * rough,
        z + (hash(kz, kx + ky, seed + 2) - 0.5) * rough,
      );
    }
  }
  w.computeVertexNormals();
  w.computeBoundingBox();
  const { min, max } = w.boundingBox!;
  const nrm = w.getAttribute('normal');
  const c = new THREE.Color(hex);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const up = (p.getY(i) - min.y) / Math.max(1e-6, max.y - min.y);
    const k = THREE.MathUtils.lerp(occlusion, 1, up) * (0.72 + 0.28 * (nrm.getY(i) * 0.5 + 0.5));
    col[i * 3] = c.r * k;
    col[i * 3 + 1] = c.g * k;
    col[i * 3 + 2] = c.b * k;
  }
  w.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return w;
}

/** A spruce one unit tall: a trunk and five drooping tiers. */
function coniferGeometry() {
  const parts = [part(new THREE.CylinderGeometry(0.02, 0.034, 0.3, 6).translate(0, 0.15, 0), '#4f3d2e', 0, 0, 0.8)];
  const greens = ['#33472f', '#384d33', '#3d5337', '#42593b', '#475e3f'];
  for (let k = 0; k < 5; k++) {
    const r = 0.27 * (1 - k * 0.16);
    const h = 0.3;
    parts.push(part(new THREE.ConeGeometry(r, h, 9, 2).translate(0, 0.18 + k * 0.135 + h / 2, 0), greens[k], r * 0.3, k + 1, 0.5));
  }
  return mergeGeometries(parts)!;
}

/** A broadleaf one unit tall: a trunk and a lumpy crown of five blobs. */
function broadleafGeometry() {
  const crown = (r: number, x: number, y: number, z: number, hex: string, seed: number) =>
    part(new THREE.IcosahedronGeometry(r, 2).scale(1, 0.82, 1).translate(x, y, z), hex, r * 0.4, seed, 0.5);
  const parts = [
    part(new THREE.CylinderGeometry(0.028, 0.05, 0.52, 6).translate(0, 0.26, 0), '#54432f', 0, 0, 0.8),
    crown(0.28, 0, 0.7, 0, '#5a6e40', 4),
    crown(0.22, 0.18, 0.55, 0.05, '#52663b', 5),
    crown(0.21, -0.16, 0.58, -0.08, '#617546', 6),
    crown(0.19, 0.02, 0.56, 0.2, '#566b3e', 7),
    crown(0.18, -0.04, 0.52, -0.2, '#5e7243', 8),
  ];
  return mergeGeometries(parts)!;
}

function Trees({ site, count }: { site: Site; count: number }) {
  const conRef = useRef<THREE.InstancedMesh>(null);
  const leafRef = useRef<THREE.InstancedMesh>(null);
  const conifer = useMemo(() => coniferGeometry(), []);
  const broadleaf = useMemo(() => broadleafGeometry(), []);
  const material = useMemo(
    () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
    [],
  );
  useEffect(() => () => { conifer.dispose(); broadleaf.dispose(); material.dispose(); }, [conifer, broadleaf, material]);
  // Evergreens by the lake and mountains, more broadleaf toward the city.
  const coniferShare = site.setting === 'city' ? 0.25 : site.setting === 'both' ? 0.5 : 0.65;

  useLayoutEffect(() => {
    const con = conRef.current;
    const leaf = leafRef.current;
    if (!con || !leaf) return;
    const rnd = mulberry(Math.round(site.inner * 13 + coniferShare * 1000));
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    let nc = 0;
    let nl = 0;
    const { inner, treesOuter } = site;
    const views: number[] = [];
    if (site.city) views.push(site.city.bearing);
    if (site.mountains) views.push(site.mountains.bearing);
    if (site.lake) views.push(Math.atan2(site.lake.cz, site.lake.cx));
    for (let tries = 0; nc + nl < count && tries < count * 10; tries++) {
      const ang = rnd() * Math.PI * 2;
      const d = inner + Math.pow(rnd(), 0.85) * (treesOuter - inner);
      const x = Math.cos(ang) * d;
      const z = Math.sin(ang) * d;
      // Woods and clearings, not an even sprinkle.
      if (fbm(x / 210, z / 210, 11, 4) < 0.48 + rnd() * 0.1) continue;
      if (site.blocked(x, z, 22)) continue;
      // Open sight lines toward the lake, skyline and peaks; a few trees stay.
      if (d < inner + 500 && views.some((b) => angleTo(ang, b) < 0.3) && rnd() < 0.75) continue;
      const isCon = rnd() < coniferShare;
      const h = isCon ? 30 + rnd() * 34 : 24 + rnd() * 22;
      const spread = 0.85 + rnd() * 0.35;
      p.set(x, -0.5, z);
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      s.set(h * spread, h, h * spread * (0.9 + rnd() * 0.2));
      m.compose(p, q, s);
      const v = 0.68 + rnd() * 0.42;
      const warm = rnd();
      c.setRGB(v * (0.86 + warm * 0.26), v, v * (0.82 + (1 - warm) * 0.24));
      if (isCon) {
        con.setMatrixAt(nc, m);
        con.setColorAt(nc++, c);
      } else {
        leaf.setMatrixAt(nl, m);
        leaf.setColorAt(nl++, c);
      }
    }
    for (const [mesh, n] of [[con, nc], [leaf, nl]] as const) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }, [site, count, coniferShare]);

  return (
    <>
      <instancedMesh ref={conRef} args={[conifer, material, count]} frustumCulled={false} />
      <instancedMesh ref={leafRef} args={[broadleaf, material, count]} frustumCulled={false} />
    </>
  );
}

// ── City ────────────────────────────────────────────────────────────────────

const FACADES = ['#9aa3ab', '#b9b3a7', '#7c8791', '#cbc8c1', '#606c77', '#a99f91', '#8f989f', '#d8d4cc'];

/**
 * Glass and spandrel bands drawn in the shader from world position, so a box
 * of any size gets floors 12' apart and bays 9' wide without a texture.
 */
function cityMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.15 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCityPos;\nvarying vec3 vCityNrm;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        mat4 cityM = modelMatrix;
        #ifdef USE_INSTANCING
          cityM = modelMatrix * instanceMatrix;
        #endif
        vCityPos = (cityM * vec4(transformed, 1.0)).xyz;
        vCityNrm = normalize(mat3(cityM) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCityPos;\nvarying vec3 vCityNrm;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        if (abs(vCityNrm.y) < 0.5) {
          vec3 tang = normalize(cross(vec3(0.0, 1.0, 0.0), vCityNrm));
          vec2 g = vec2(dot(vCityPos, tang) / 9.0, vCityPos.y / 12.0);
          vec2 f = fract(g);
          float win = step(0.14, f.x) * step(f.x, 0.88) * step(0.3, f.y) * step(f.y, 0.9);
          float r = fract(sin(dot(floor(g), vec2(12.9898, 78.233))) * 43758.5453);
          vec3 glass = mix(vec3(0.16, 0.22, 0.29), vec3(0.42, 0.52, 0.62), r * 0.55 + 0.25 * clamp(vCityPos.y / 500.0, 0.0, 1.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.55);
        }`,
      );
  };
  m.customProgramCacheKey = () => 'city-windows';
  return m;
}

function City({ city }: { city: NonNullable<Site['city']> }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), []);
  const material = useMemo(() => cityMaterial(), []);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const MAX = 700;

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const rnd = mulberry(Math.round(city.near * 7));
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    let n = 0;
    const add = (x: number, y: number, z: number, w: number, h: number, d: number, yaw: number, hex: string) => {
      if (n >= MAX) return;
      p.set(x, y, z);
      q.setFromAxisAngle(up, yaw);
      s.set(w, h, d);
      m.compose(p, q, s);
      mesh.setMatrixAt(n, m);
      mesh.setColorAt(n++, c.set(hex));
    };
    // Downtown: tall in the middle, falling away to each side.
    for (let i = 0; i < 90; i++) {
      const off = (rnd() + rnd() - 1) * 0.2;
      const ang = city.bearing + off;
      const d = city.near + 120 + rnd() * (city.depth - 120);
      const core = Math.exp(-((off / 0.08) ** 2));
      const h = 50 + (420 * core + 110 * (1 - core)) * Math.pow(rnd(), 1.4) + 160 * core * rnd();
      const w = 45 + rnd() * 75;
      const dd = 45 + rnd() * 75;
      const x = Math.cos(ang) * d;
      const z = Math.sin(ang) * d;
      const yaw = -ang + (rnd() < 0.3 ? 0.35 : 0);
      const hex = FACADES[Math.floor(rnd() * FACADES.length)];
      add(x, -2, z, w, h, dd, yaw, hex);
      if (h > 260 && rnd() < 0.65) {
        const h2 = h * (0.12 + rnd() * 0.12);
        add(x, h - 2, z, w * 0.68, h2, dd * 0.68, yaw, hex);
        if (rnd() < 0.3) add(x, h + h2 - 2, z, 3, 40 + rnd() * 60, 3, yaw, '#c9ccd0');
      }
    }
    // Mid-rise and warehouses spreading wider and nearer.
    for (let i = 0; i < 220; i++) {
      const ang = city.bearing + (rnd() - 0.5) * 0.9;
      const d = city.near - 150 + rnd() * (city.depth + 150);
      const h = 20 + Math.pow(rnd(), 2.2) * 80;
      add(Math.cos(ang) * d, -2, Math.sin(ang) * d, 50 + rnd() * 110, h, 40 + rnd() * 90, -ang + (rnd() - 0.5) * 0.4,
        FACADES[Math.floor(rnd() * FACADES.length)]);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [city]);

  return <instancedMesh ref={ref} args={[geometry, material, MAX]} frustumCulled={false} />;
}

// ── Lake ────────────────────────────────────────────────────────────────────

const SHORE_POINTS = 160;

function lakeOutline(lake: Lake, grow: number) {
  const pts: [number, number][] = [];
  for (let i = 0; i < SHORE_POINTS; i++) {
    const th = (i / SHORE_POINTS) * Math.PI * 2;
    const r = lake.radius(th) + grow;
    const u = Math.cos(th) * r;
    const v = Math.sin(th) * r;
    pts.push([lake.cx + lake.tx * u + lake.rx * v, lake.cz + lake.tz * u + lake.rz * v]);
  }
  return pts;
}

/** A muddy, sandy margin that feathers into the grass. */
function shoreGeometry(lake: Lake) {
  const rings = [
    { grow: -6, rgba: [0.42, 0.38, 0.3, 1] },
    { grow: 3, rgba: [0.55, 0.5, 0.39, 1] },
    { grow: 9, rgba: [0.42, 0.42, 0.28, 0.75] },
    { grow: 18, rgba: [0.33, 0.38, 0.22, 0] },
  ];
  const pos: number[] = [];
  const col: number[] = [];
  for (const ring of rings) {
    for (const [x, z] of lakeOutline(lake, ring.grow)) {
      pos.push(x, 0, z);
      col.push(...ring.rgba);
    }
  }
  const index: number[] = [];
  const N = SHORE_POINTS;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < N; i++) {
      const a = r * N + i;
      const b = r * N + ((i + 1) % N);
      const c = a + N;
      const d = b + N;
      index.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  // Whichever way the winding fell, the margin faces up.
  const n = g.getAttribute('normal');
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  return g;
}

function waterGeometry(lake: Lake) {
  const shape = new THREE.Shape(lakeOutline(lake, 0).map(([x, z]) => new THREE.Vector2(x, -z)));
  // Shape is drawn in x/y; lying it flat maps y to -z.
  return new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2);
}

function LakeMesh({ lake, reflect }: { lake: Lake; reflect: boolean }) {
  const shore = useMemo(() => shoreGeometry(lake), [lake]);
  const water = useMemo(() => waterGeometry(lake), [lake]);
  useEffect(() => () => { shore.dispose(); water.dispose(); }, [shore, water]);
  return (
    <>
      <mesh geometry={shore} position={[0, 0.06, 0]} renderOrder={-1} receiveShadow>
        <meshStandardMaterial vertexColors transparent depthWrite={false} roughness={1} metalness={0} side={THREE.DoubleSide} />
      </mesh>
      <mesh geometry={water} position={[0, 0.16, 0]}>
        {reflect ? (
          <MeshReflectorMaterial
            resolution={768}
            mirror={0.9}
            mixBlur={0.6}
            mixStrength={1.4}
            blur={[60, 20]}
            depthScale={0}
            color="#4a6878"
            roughness={0.85}
            metalness={0.1}
          />
        ) : (
          <meshStandardMaterial color="#5b7f94" roughness={0.18} metalness={0.25} />
        )}
      </mesh>
    </>
  );
}

// ── Drive ───────────────────────────────────────────────────────────────────

/**
 * The gravel drive. `maxLength` cuts it short (fading out over its last
 * stretch) where the lawn gives way to a photo backdrop.
 */
export function Driveway({ drive, maxLength }: { drive: Site['drive']; maxLength?: number }) {
  const length = Math.max(10, Math.min(drive.length, maxLength ?? Infinity));
  const geometry = useMemo(() => {
    const STEP = 4;
    const n = Math.ceil(length / STEP) + 1;
    const col: number[] = [];
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    let along = 0;
    let prev: [number, number] | null = null;
    for (let i = 0; i < n; i++) {
      const s = Math.min(i * STEP, length);
      const x = drive.x(s);
      const z = drive.z0 + s;
      const dx = drive.x(s + 0.5) - drive.x(s - 0.5);
      const len = Math.hypot(dx, 1);
      // Perpendicular to the path, in the ground plane.
      const nx = 1 / len;
      const nz = -dx / len;
      if (prev) along += Math.hypot(x - prev[0], z - prev[1]);
      prev = [x, z];
      const hw = drive.width / 2;
      pos.push(x - nx * hw, 0, z - nz * hw, x + nx * hw, 0, z + nz * hw);
      uv.push(0, along / DRIVE_TILE, 1, along / DRIVE_TILE);
      const fade = maxLength === undefined ? 1 : 1 - smooth(length * 0.65, length, s);
      col.push(1, 1, 1, fade, 1, 1, 1, fade);
      if (i > 0) {
        const a = (i - 1) * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    g.setIndex(index);
    const normals = new Float32Array(pos.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    return g;
  }, [drive, length, maxLength]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const map = useMemo(() => drivewayTexture(), []);
  return (
    // Between the lawn (-0.02) and the apron (-0.008).
    <mesh geometry={geometry} position={[0, -0.014, 0]} renderOrder={-2} receiveShadow>
      <meshStandardMaterial map={map} vertexColors transparent depthWrite={false} roughness={1} metalness={0} side={THREE.DoubleSide} />
    </mesh>
  );
}

// ── Everything together ─────────────────────────────────────────────────────

/** `skyOnly`: just the sky and haze, while a photo backdrop loads. */
export function Backdrop({ site, skyOnly = false }: { site: Site; skyOnly?: boolean }) {
  const gl = useThree((s) => s.gl);
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const lowEnd = coarse || gl.capabilities.maxTextureSize < 8192;

  const ranges = useMemo(() => {
    const out: RangeSpec[] = [];
    const towardMountains = site.mountains ? arc(site.mountains.bearing, site.mountains.half, 0.8) : () => 0;
    // A far wall of forest closing the view all round.
    out.push({
      near: site.band.near, depth: site.band.depth, height: 70, scale: 60, seed: 21, ridged: false,
      low: '#34472f', high: '#3d5535', hazeFoot: 0.55, hazeTop: 0.42,
      weight: () => 1, floor: 0.75, segments: 1100, rows: 4,
    });
    // Rolling hills, rising into foothills toward the mountains.
    out.push({
      near: site.hills.near, depth: site.hills.depth, height: site.mountains ? 420 : 260, scale: 520, seed: 33,
      ridged: false, low: '#4c6146', high: '#5d7052', hazeFoot: 0.78, hazeTop: 0.55,
      weight: (a) => 0.45 + 0.55 * towardMountains(a), floor: 0.35, segments: 720, rows: 8,
    });
    if (site.mountains) {
      out.push({
        near: site.mountains.near, depth: site.mountains.depth, height: 1150, scale: 650, seed: 47, ridged: true,
        low: '#475848', high: '#7d878c', snow: 0.7, hazeFoot: 0.85, hazeTop: 0.42,
        weight: towardMountains, floor: 0.05, segments: 1000, rows: 12,
      });
    }
    return out;
  }, [site]);

  return (
    <>
      <SkyDome radius={site.far * 1.6} />
      {!skyOnly && ranges.map((spec, i) => (
        <Range key={i} spec={spec} />
      ))}
      {!skyOnly && site.city && <City city={site.city} />}
      {!skyOnly && <Trees site={site} count={lowEnd ? 700 : 1600} />}
      {!skyOnly && site.lake && <LakeMesh lake={site.lake} reflect={!lowEnd} />}
      <Driveway drive={site.drive} />
    </>
  );
}
