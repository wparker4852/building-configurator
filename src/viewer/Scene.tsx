// The 3D canvas: lighting, ground, camera presets, the walk-in view, overlays
// and screenshot capture.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingConfig, Catalog, PlanItem } from '../core/types';
import type { BuildingGeometry } from '../core/geometry';
import { feetInches } from '../core/format';
import Building from './Building';
import Equipment from './Equipment';
import { checkFit, placedRect } from '../core/floorPlan';
import { apronMask, apronTexture, grassTuftTexture, groundMacroTexture, groundTexture } from './materials';
import type { HeadOffset } from './headTracking';
import { EffectComposer, N8AO, ToneMapping } from '@react-three/postprocessing';
import { ToneMappingMode, type EffectComposer as Composer } from 'postprocessing';
import { Backdrop, Driveway, HAZE, siteLayout, type Site } from './Backdrop';
import {
  COARSE, PHOTO_GLSL, SCENERIES, inverseAces, orient, photoUniforms, tintToward, usePhotoAssets, useSurface,
  type PhotoUniforms, type SceneryId,
} from './photoScenery';
import { ImpostorTrees, PhotoEnvironment, PhotoSky, treeSpots } from './PhotoBackdrop';

export type ViewPreset = 'iso' | 'front' | 'back' | 'side' | 'top';

/** Vertical field of view, shared by the camera and the framing math. */
const FOV = 38;
/** The walk-in view starts wide, the way a phone camera sees a room. */
const INSIDE_FOV = 80;

export interface CameraView {
  preset: ViewPreset;
  /** Bumped by the UI to re-trigger the fly-to even if the preset is unchanged. */
  nonce: number;
}

/** What the viewport overlays. */
export interface Layers {
  dimensions: boolean;
  /** FRONT / BACK / LEFT / RIGHT painted on the ground. */
  orientation: boolean;
  /** Sky and grass; off gives a plain studio backdrop for clean screenshots. */
  scenery: boolean;
  /** Vehicles and equipment from the floor plan. */
  equipment: boolean;
}

/** Unit direction the camera sits along for each preset. */
const DIRECTIONS: Record<ViewPreset, [number, number, number]> = {
  iso: [0.95, 0.34, 1.15],
  front: [0, 0.22, 1.6],
  back: [0, 0.22, -1.6],
  side: [1.6, 0.22, 0],
  top: [0.001, 2.0, 0.001],
};

function CameraRig({ view, radius, focusY }: { view: CameraView; radius: number; focusY: number }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as { target: THREE.Vector3; update: () => void } | null;
  const animateUntil = useRef(0);
  const goal = useRef(new THREE.Vector3());
  const focus = useRef(new THREE.Vector3());

  useEffect(() => {
    const dir = new THREE.Vector3(...DIRECTIONS[view.preset]).normalize();
    goal.current.copy(dir).multiplyScalar(radius).setY(dir.y * radius + focusY * 0.4);
    focus.current.set(0, focusY, 0);
    // Give the fly-to a fixed budget so manual orbiting is never fought over.
    animateUntil.current = performance.now() + 900;
  }, [view.preset, view.nonce, radius, focusY]);

  useFrame((_, dt) => {
    if (performance.now() > animateUntil.current) return;
    const t = 1 - Math.pow(0.0015, dt);
    camera.position.lerp(goal.current, t);
    if (controls) {
      controls.target.lerp(focus.current, t);
      controls.update();
    }
  });

  return null;
}

/**
 * Standing inside the building at eye height. Drag to look around, scroll to
 * widen or narrow the lens. Orbit controls are off while this is mounted.
 */
function InsideCamera({
  eye,
  stand,
  look,
}: {
  eye: number;
  /** Where on the floor to stand, in world x/z. */
  stand: { x: number; z: number };
  look: React.MutableRefObject<{ yaw: number; pitch: number }>;
}) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const gl = useThree((s) => s.gl);

  useEffect(() => {
    const prev = { fov: camera.fov, near: camera.near, pos: camera.position.clone(), quat: camera.quaternion.clone() };
    camera.fov = INSIDE_FOV;
    camera.near = 0.05;
    camera.updateProjectionMatrix();
    // Face across the building from where we stand; from the back that is
    // the front gable, where the big door usually is.
    look.current = { yaw: stand.z > 0.5 ? Math.PI : 0, pitch: -0.05 };

    const el = gl.domElement;
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      look.current.yaw += (e.clientX - drag.x) * 0.004;
      look.current.pitch = THREE.MathUtils.clamp(look.current.pitch - (e.clientY - drag.y) * 0.004, -1.45, 1.45);
      drag = { x: e.clientX, y: e.clientY };
    };
    const up = () => {
      drag = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.05, 45, 125);
      camera.updateProjectionMatrix();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('wheel', wheel);
      camera.fov = prev.fov;
      camera.near = prev.near;
      camera.position.copy(prev.pos);
      camera.quaternion.copy(prev.quat);
      camera.updateProjectionMatrix();
    };
    // Re-aim only when the standing spot moves to the other half.
  }, [camera, gl, look, stand.z > 0.5]);

  useFrame(() => {
    const { yaw, pitch } = look.current;
    camera.position.set(stand.x, eye, stand.z);
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(camera.position.clone().add(dir));
  });
  return null;
}

/**
 * Applies the head-tracking offset for one frame only: nudge the camera,
 * render, put it back. Orbit controls never see the offset, so it cannot
 * accumulate into drift. Mounted only while tracking is on, because a
 * positive-priority frame callback takes over rendering.
 */
function HeadTrackRender({ offset, inside, focusY }: { offset: HeadOffset; inside: boolean; focusY: number }) {
  const controls = useThree((s) => s.controls) as { target: THREE.Vector3 } | null;
  useFrame(({ gl, scene, camera }) => {
    const pos = camera.position.clone();
    const quat = camera.quaternion.clone();
    if (inside) {
      camera.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), -offset.theta * 0.35);
      camera.rotateX(-offset.phi * 0.35);
    } else {
      const target = controls?.target ?? new THREE.Vector3(0, focusY, 0);
      const s = new THREE.Spherical().setFromVector3(pos.clone().sub(target));
      s.theta += offset.theta;
      s.phi = THREE.MathUtils.clamp(s.phi + offset.phi, 0.05, Math.PI / 2 - 0.03);
      s.radius = Math.max(6, s.radius + offset.zoom);
      camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(s));
      camera.lookAt(target);
    }
    gl.render(scene, camera);
    camera.position.copy(pos);
    camera.quaternion.copy(quat);
  }, 1);
  return null;
}

/**
 * Where to stand in the walk-in view: 3' in from the back wall on the
 * centerline, unless something from the floor plan is parked there; then the
 * first clear spot among a few sensible places.
 */
function standingSpot(items: PlanItem[], geo: BuildingGeometry): { x: number; z: number } {
  const cw = geo.metrics.clearWidth / 2;
  const cl = geo.metrics.clearLength / 2;
  const inset = Math.min(3, cl * 0.4);
  const candidates = [
    { x: 0, z: -cl + inset },
    { x: 0, z: cl - inset },
    { x: 0, z: 0 },
    { x: -cw + inset, z: -cl + inset },
    { x: cw - inset, z: -cl + inset },
    { x: -cw + inset, z: cl - inset },
    { x: cw - inset, z: cl - inset },
  ];
  const clear = (p: { x: number; z: number }) =>
    items.every((it) => {
      const r = placedRect(it);
      return p.x < r.x0 - 0.75 || p.x > r.x1 + 0.75 || p.z < r.y0 - 0.75 || p.z > r.y1 + 0.75;
    });
  return candidates.find(clear) ?? candidates[0];
}

/**
 * Desktop gets the effects pass (ambient occlusion) and bigger shadow maps;
 * phones and tablets, or ?fx=off for comparison, do not. Decided once.
 */
const HIGH_QUALITY = !COARSE && !(typeof window !== 'undefined' && /[?&]fx=off\b/.test(window.location.search));
/** Shared by the renderer and the inverse tone curve; change both or neither. */
const EXPOSURE = 1.05;
const DEBUG_SUN = typeof window !== 'undefined' && /[?&]debugSun\b/.test(window.location.search);

/** Feet of grass per ground-texture tile, and per field-scale variation tile. */
const GRASS_TILE = 6;
const MACRO_TILE = 120;

/**
 * Multiplies the grass by a field-scale variation map sampled in world space,
 * so the 6' grass tile never shows as a repeat across the lawn.
 */
function withFieldVariation(material: THREE.MeshStandardMaterial, macro: THREE.Texture, photo?: PhotoUniforms) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.macroMap = { value: macro };
    if (photo) Object.assign(shader.uniforms, photo);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFieldXZ;\nvarying vec3 vLawnWorld;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvLawnWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvFieldXZ = vLawnWorld.xz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform sampler2D macroMap;\nvarying vec2 vFieldXZ;\nvarying vec3 vLawnWorld;\n${photo ? PHOTO_GLSL : ''}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 field = texture2D(macroMap, vFieldXZ / ${MACRO_TILE.toFixed(1)}).rgb;
        vec3 field2 = texture2D(macroMap, vFieldXZ / ${(MACRO_TILE * 3.7).toFixed(1)} + 0.37).rgb;
        diffuseColor.rgb *= (field * 2.0) * mix(vec3(1.0), field2 * 2.0, 0.5);`,
      );
    if (photo) {
      // Toward the horizon the lawn becomes the photo itself: the backdrop's
      // own pixels for this direction, blended by how far below the horizon
      // we are looking. Nothing is projected, so nothing stretches.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <tonemapping_fragment>',
        `{
          vec3 lawnDir = normalize(vLawnWorld - cameraPosition);
          float toPhoto = smoothstep(${LAWN_TO_PHOTO[0].toFixed(4)}, ${LAWN_TO_PHOTO[1].toFixed(4)}, lawnDir.y);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, inverseACES(photoColor(lawnDir)), toPhoto);
        }
        #include <tonemapping_fragment>`,
      );
    }
  };
  material.customProgramCacheKey = () => (photo ? 'field-variation-photo' : 'field-variation');
}

/**
 * Where the lawn hands over to the photo, as the sine of the angle below the
 * horizon: all lawn steeper than ~4.5°, all photo flatter than ~1.2°. From
 * orbit height that puts the handover a few hundred feet out, past the
 * building, the drive and the trees.
 */
const LAWN_TO_PHOTO = [-Math.sin((4.5 * Math.PI) / 180), -Math.sin((1.2 * Math.PI) / 180)];

/**
 * The lawn is the bottom layer of the ground, so it is pushed back in depth:
 * the drive, apron and pad above it always win, even at grazing angles. (Never
 * pull those forward instead: that once drew the apron over the pad.)
 */
const LAWN_BEHIND = { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 };

/** Feet per tile of the scanned lawn. */
const SCAN_GRASS_TILE = 7;
/** The drawn landscape's lawn colour, which the scanned grass is tinted to. */
const DRAWN_LAWN = '#58693a';
/**
 * Lit photo ground to albedo, found by eye against the panoramas: the lawn's
 * base colour is darker than the photo by this much under a clear sky, less
 * under a hazy one.
 */
const LAWN_ALBEDO = 0.7;
const lawnAlbedo = (clarity: number) => LAWN_ALBEDO / Math.pow(clarity, 2);

/**
 * The lawn. Scanned grass once it loads (drawn grass until then), tinted to
 * the photo's own ground. With a photo backdrop it runs to the horizon and,
 * toward it, turns into the photo (withFieldVariation); otherwise it runs out
 * to the hills.
 */
function Ground({ radius, scenery, far, lawn }: {
  radius: number;
  scenery: boolean;
  far: number;
  /** Photo backdrop: the photo ground colour to match, and the panorama to hand over to. */
  lawn?: { ground: string; albedo: number; photo: PhotoUniforms } | null;
}) {
  const scan = useSurface(scenery ? 'grass' : null);
  // With a photo the plane reaches past the far plane; beyond that the sky
  // sphere shows the same pixels the lawn hands over to.
  const size = lawn ? 60000 : scenery ? Math.ceil(far * 2.2) : radius * 14;
  const grass = useMemo(() => {
    let m: THREE.MeshStandardMaterial;
    if (scan) {
      const rep = size / SCAN_GRASS_TILE;
      const tiled = (t: THREE.Texture) => {
        const c = t.clone();
        c.repeat.set(rep, rep);
        c.anisotropy = 16;
        c.needsUpdate = true;
        return c;
      };
      // Physical only to switch specular off: grass has no sheen, and a
      // specular lawn mirrored the bright sky at grazing angles.
      m = new THREE.MeshPhysicalMaterial({
        map: tiled(scan.map),
        normalMap: tiled(scan.normalMap),
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughness: 1,
        metalness: 0,
        specularIntensity: 0,
      });
      // The photo colour is what the lit lawn should look like; the albedo
      // that lights up to it is darker.
      m.color.copy(tintToward(scan.average, lawn?.ground ?? DRAWN_LAWN)).multiplyScalar(lawn ? lawn.albedo : 1);
    } else {
      const map = groundTexture().clone();
      map.needsUpdate = true;
      // Keeps the grass crisp at grazing angles instead of smearing to flat green.
      map.anisotropy = 16;
      map.repeat.set(size / GRASS_TILE, size / GRASS_TILE);
      m = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0 });
    }
    withFieldVariation(m, groundMacroTexture(), lawn?.photo);
    Object.assign(m, LAWN_BEHIND);
    return m;
  }, [size, scan, lawn?.ground, lawn?.albedo, lawn?.photo]);
  useEffect(() => () => grass.dispose(), [grass]);
  // Tiles of at most ~250': across a few huge triangles the depth buffer loses
  // so much precision that the lawn flickered in front of the drive and apron
  // lying a fraction of an inch above it whenever the camera moved.
  const segments = Math.min(240, Math.max(1, Math.ceil(size / 250)));
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
      <planeGeometry args={[size, size, segments, segments]} />
      {/* Keyed so the swap builds a fresh material rather than leaving the
          grass map on the old one. */}
      {scenery ? (
        <primitive key="grass" object={grass} attach="material" />
      ) : (
        <meshStandardMaterial key="plain" color="#c9cfd4" roughness={1} metalness={0} {...LAWN_BEHIND} />
      )}
    </mesh>
  );
}

/** Feet the worn apron runs past the building, and how wide its edge fades. */
const APRON_MARGIN = 7;
const APRON_FEATHER = 4;

/** The site's footprint (building, overhangs, lean-tos) as a half-extent rectangle. */
function siteExtent(geo: BuildingGeometry) {
  const b = geo.bounds;
  return { halfX: Math.max(-b.minX, b.maxX), halfZ: Math.max(-b.minZ, b.maxZ) };
}

/**
 * Worn earth around the building, fading into the grass along an irregular
 * edge, the way a real site looks after the crew has been and gone. Scenery
 * only; it is not a priced pad.
 */
function Apron({ geo }: { geo: BuildingGeometry }) {
  const { halfX, halfZ } = siteExtent(geo);
  const w = Math.round((halfX + APRON_MARGIN) * 2);
  const l = Math.round((halfZ + APRON_MARGIN) * 2);
  const map = useMemo(() => apronTexture(w, l, APRON_FEATHER), [w, l]);
  const dirt = useSurface('dirt');
  const scanned = useMemo(() => {
    if (!dirt) return null;
    const tiled = (t: THREE.Texture) => {
      const c = t.clone();
      c.repeat.set(w / 6, l / 6);
      c.needsUpdate = true;
      return c;
    };
    return {
      map: tiled(dirt.map),
      normalMap: tiled(dirt.normalMap),
      alphaMap: apronMask(w, l, APRON_FEATHER),
      // Dry, trodden earth rather than the scan's dark wet soil.
      color: tintToward(dirt.average, '#6f6250'),
    };
  }, [dirt, w, l]);
  if (scanned) {
    return (
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.008, 0]} receiveShadow renderOrder={-1}>
        <planeGeometry args={[w, l]} />
        <meshPhysicalMaterial key="scan" {...scanned} transparent depthWrite={false} roughness={1} metalness={0} specularIntensity={0} />
      </mesh>
    );
  }
  return (
    // Sits just above the lawn (-0.02) and below the pad's top (+0.01). No
    // polygon offset: at low camera angles it pulled the apron over the pad.
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.008, 0]} receiveShadow renderOrder={-1}>
      <planeGeometry args={[w, l]} />
      <meshStandardMaterial map={map} transparent depthWrite={false} roughness={1} metalness={0} />
    </mesh>
  );
}

/** A tiny seeded generator so the tufts never reshuffle between renders. */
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

/**
 * Two crossed cards, base at the origin, each built front-and-back from two
 * single-sided planes. Normals point up so a clump lights like the lawn, not
 * like a sign. (A double-sided material flips the normal on the back face,
 * which lit half the clumps from below and drew them black.)
 */
function tuftGeometry(): THREE.BufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  const parts = [0, 0.5, 1, 1.5].map((turns) => base.clone().rotateY(turns * Math.PI));
  const g = mergeGeometries(parts)!;
  const n = g.getAttribute('normal');
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  base.dispose();
  parts.forEach((p) => p.dispose());
  return g;
}

/**
 * Clumps of taller grass scattered over the lawn: thick near the site,
 * thinning with distance, none on the worn apron. Instanced, so thousands
 * cost one draw call; fewer on phones.
 */
function GrassTufts({ geo, radius, site, ground, albedo = 1 }: { geo: BuildingGeometry; radius: number; site: Site; ground?: string; albedo?: number }) {
  const { halfX, halfZ } = siteExtent(geo);
  const ref = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => tuftGeometry(), []);
  const material = useMemo(
    () =>
      // Physical only to switch specular off; backlit, a specular tuft turned white.
      new THREE.MeshPhysicalMaterial({
        specularIntensity: 0,
        map: grassTuftTexture(),
        alphaTest: 0.45,
        side: THREE.FrontSide,
        roughness: 1,
        metalness: 0,
      }),
    [],
  );
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  useEffect(() => {
    // The tuft texture averages roughly this; pull it toward the photo's grass.
    material.color.copy(ground ? tintToward([104, 128, 62], ground).multiplyScalar(albedo * 1.1) : new THREE.Color(1, 1, 1));
  }, [material, ground, albedo]);
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  // Fewer against a photo, where flat cards stand out more.
  const count = Math.round((coarse ? 2000 : 6000) * (ground ? 0.4 : 1));

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const rnd = mulberry(Math.round(halfX * 31 + halfZ * 17));
    // Keep clear of the solid part of the apron; tufts may creep into its fade.
    const clearX = halfX + APRON_MARGIN - APRON_FEATHER * 0.6;
    const clearZ = halfZ + APRON_MARGIN - APRON_FEATHER * 0.6;
    const reach = Math.min(radius * 2.4, 260);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    let placed = 0;
    for (let tries = 0; placed < count && tries < count * 6; tries++) {
      // Squared falloff: most clumps land near the building where they are seen.
      const d = Math.max(clearX, clearZ) * 0.6 + Math.pow(rnd(), 1.6) * reach;
      const ang = rnd() * Math.PI * 2;
      const x = Math.cos(ang) * d;
      const z = Math.sin(ang) * d;
      if (Math.abs(x) < clearX && Math.abs(z) < clearZ) continue;
      if (site.blocked(x, z, 2)) continue;
      const h = 0.35 + rnd() * 0.5;
      pos.set(x, -0.02, z);
      q.setFromAxisAngle(up, rnd() * Math.PI);
      scl.set(h * (1 + rnd() * 0.5), h, h * (1 + rnd() * 0.5));
      m.compose(pos, q, scl);
      mesh.setMatrixAt(placed, m);
      const v = 0.7 + rnd() * 0.22;
      color.setRGB(v, v * (0.97 + rnd() * 0.06), v * 0.92);
      mesh.setColorAt(placed, color);
      placed++;
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [halfX, halfZ, radius, count, site]);

  return <instancedMesh ref={ref} args={[geometry, material, count]} receiveShadow frustumCulled={false} />;
}

/**
 * The sun and fill. With a photo backdrop the sun comes from where it is in
 * the photo and the photo's HDR does the fill, so the drawn fill lights drop
 * to almost nothing.
 */
function Lighting({ radius, sun }: { radius: number; sun?: { dir: THREE.Vector3; intensity: number; shadow: number } | null }) {
  const ref = useRef<THREE.DirectionalLight>(null);
  const extent = radius * 1.4;
  const pos: [number, number, number] = sun
    ? [sun.dir.x * radius * 1.9, sun.dir.y * radius * 1.9, sun.dir.z * radius * 1.9]
    : [radius * 1.1, radius * 1.45, radius * 0.75];
  return (
    <>
      <hemisphereLight args={['#c4dcf5', '#6d7d58', sun ? 0.12 : 0.62]} />
      <ambientLight intensity={sun ? 0 : 0.22} />
      <directionalLight
        ref={ref}
        position={pos}
        intensity={sun ? sun.intensity : 2.1}
        castShadow
        shadow-intensity={sun ? sun.shadow : 1}
        shadow-mapSize={HIGH_QUALITY ? [4096, 4096] : [2048, 2048]}
        shadow-bias={-0.0008}
        shadow-normalBias={0.12}
        shadow-camera-near={1}
        shadow-camera-far={radius * 8}
        shadow-camera-left={-extent}
        shadow-camera-right={extent}
        shadow-camera-top={extent}
        shadow-camera-bottom={-extent}
      />
      {/* A dim fill from the opposite side keeps shaded walls readable. */}
      {!sun && <directionalLight position={[-radius, radius * 0.6, -radius * 0.8]} intensity={0.35} />}
    </>
  );
}

// ── Overlays ─────────────────────────────────────────────────────────────────

const labelStyle: React.CSSProperties = {
  background: 'rgba(17,20,24,0.82)',
  color: '#fff',
  padding: '2px 7px',
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 600,
  fontFamily: 'Questrial, ui-sans-serif, system-ui, sans-serif',
  whiteSpace: 'nowrap',
  pointerEvents: 'none',
  transform: 'translate(-50%, -50%)',
};

type Side = 'front' | 'back' | 'left' | 'right';

/**
 * Which walls face the camera, re-evaluated every frame but only committed to
 * state when it changes. Dimension lines go on the sides you can see.
 */
function useFacing(halfW: number, halfL: number): Record<Side, boolean> {
  const [facing, setFacing] = useState<Record<Side, boolean>>({ front: true, back: false, left: false, right: true });
  const last = useRef('');
  useFrame(({ camera }) => {
    const p = camera.position;
    const next = { front: p.z > halfL, back: p.z < -halfL, left: p.x < -halfW, right: p.x > halfW };
    const key = `${+next.front}${+next.back}${+next.left}${+next.right}`;
    if (key !== last.current) {
      last.current = key;
      setFacing(next);
    }
  });
  return facing;
}

/** A dimension line: extension lines off two points, a measure line, ticks and a label. */
function DimLine({
  a,
  b,
  out,
  label,
  color = '#15181c',
}: {
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** Offset from the measured points to the measure line. */
  out: THREE.Vector3;
  label: string;
  color?: string;
}) {
  const a2 = a.clone().add(out);
  const b2 = b.clone().add(out);
  const over = out.clone().normalize().multiplyScalar(0.5);
  const along = b2.clone().sub(a2).normalize();
  const tick = over.clone().add(along).multiplyScalar(0.35);
  const mid = a2.clone().add(b2).multiplyScalar(0.5).add(over.clone().multiplyScalar(1.6));
  return (
    <group userData={OVERLAY}>
      <Line points={[a, a2.clone().add(over)]} color={color} lineWidth={1} dashed dashSize={0.35} gapSize={0.25} />
      <Line points={[b, b2.clone().add(over)]} color={color} lineWidth={1} dashed dashSize={0.35} gapSize={0.25} />
      <Line points={[a2, b2]} color={color} lineWidth={1.5} />
      <Line points={[a2.clone().sub(tick), a2.clone().add(tick)]} color={color} lineWidth={2} />
      <Line points={[b2.clone().sub(tick), b2.clone().add(tick)]} color={color} lineWidth={2} />
      <Html position={mid} style={labelStyle} zIndexRange={[10, 0]}>
        {label}
      </Html>
    </group>
  );
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Architectural dimensions on whichever sides face the camera. */
function Dimensions({ cfg, geo }: { cfg: BuildingConfig; geo: BuildingGeometry }) {
  const halfW = cfg.width / 2;
  const halfL = cfg.length / 2;
  const facing = useFacing(halfW, halfL);
  const off = 3 + Math.max(cfg.gableOverhang, cfg.eaveOverhang);
  const y = 0.06;

  const endZ = facing.back && !facing.front ? -halfL : halfL;
  const endDir = Math.sign(endZ);
  const sideX = facing.left && !facing.right ? -halfW : halfW;
  const sideDir = Math.sign(sideX);
  const eaveAt = sideDir < 0 ? geo.eaves.left : geo.eaves.right;

  return (
    <group>
      <DimLine a={v(-halfW, y, endZ)} b={v(halfW, y, endZ)} out={v(0, 0, endDir * off)} label={feetInches(cfg.width)} />
      <DimLine a={v(sideX, y, -halfL)} b={v(sideX, y, halfL)} out={v(sideDir * off, 0, 0)} label={feetInches(cfg.length)} />
      <DimLine
        a={v(sideX, 0, endZ)}
        b={v(sideX, eaveAt, endZ)}
        out={v(sideDir * 1.2, 0, endDir * 1.2)}
        label={`${feetInches(eaveAt)} eave`}
      />
      <DimLine
        a={v(0, 0, endZ + endDir * cfg.gableOverhang)}
        b={v(0, geo.metrics.peakHeight, endZ + endDir * cfg.gableOverhang)}
        out={v(0, 0, endDir * 1.5)}
        label={`${feetInches(geo.metrics.peakHeight)} peak`}
      />
    </group>
  );
}

/** Clear inside dimensions, drawn from where you stand in the walk-in view. */
function InsideDimensions({ geo }: { geo: BuildingGeometry }) {
  const m = geo.metrics;
  const cw = m.clearWidth / 2;
  const cl = m.clearLength / 2;
  const y = geo.tube;
  const color = '#aa8201';
  return (
    <group>
      <DimLine a={v(-cw, y, -cl)} b={v(cw, y, -cl)} out={v(0, 0.02, 0.6)} label={`${feetInches(m.clearWidth)} clear`} color={color} />
      <DimLine a={v(cw, y, -cl)} b={v(cw, y, cl)} out={v(-0.6, 0.02, 0)} label={`${feetInches(m.clearLength)} clear`} color={color} />
      <DimLine
        a={v(-cw, 0, cl)}
        b={v(-cw, m.sideClearHeight, cl)}
        out={v(0.5, 0, -0.5)}
        label={`${feetInches(m.sideClearHeight)} at wall`}
        color={color}
      />
      <Html position={[0, m.clearHeight - 0.4, cl * 0.4]} style={{ ...labelStyle, background: '#ffc301', color: '#000' }} zIndexRange={[10, 0]}>
        Clearance {feetInches(m.clearHeight)}
      </Html>
    </group>
  );
}

/**
 * A flat word painted on the ground. Drawn over everything, like the partner's
 * overlay labels, with the caller fading it out when its wall faces away.
 */
function GroundWord({
  text,
  width,
  materialRef,
}: {
  text: string;
  width: number;
  materialRef: (m: THREE.MeshBasicMaterial | null) => void;
}) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.font = 'bold 84px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(20,24,30,0.72)';
    ctx.fillText(text, 256, 68);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [text]);
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} renderOrder={10}>
      <planeGeometry args={[width, width / 4]} />
      <meshBasicMaterial ref={materialRef} map={tex} transparent depthWrite={false} depthTest={false} toneMapped={false} />
    </mesh>
  );
}

/**
 * FRONT / BACK / LEFT / RIGHT on the ground. Outside, each word sits past its
 * wall reading from outside; in the walk-in view it sits just inside the wall
 * reading from the middle of the floor.
 */
function OrientationLabels({ cfg, inside, xray }: { cfg: BuildingConfig; inside: boolean; xray: boolean }) {
  const halfW = cfg.width / 2;
  const halfL = cfg.length / 2;
  const size = THREE.MathUtils.clamp(Math.min(cfg.width, cfg.length) * 0.3, 3, 10);
  // Outside, the words sit beyond the dimension lines (3' plus the overhang out).
  const out = inside ? -0.6 - size / 8 : 5.2 + size / 8 + Math.max(cfg.gableOverhang, cfg.eaveOverhang);
  const sides: { text: string; yaw: number; dist: number }[] = [
    { text: 'FRONT', yaw: 0, dist: halfL },
    { text: 'RIGHT', yaw: Math.PI / 2, dist: halfW },
    { text: 'BACK', yaw: Math.PI, dist: halfL },
    { text: 'LEFT', yaw: -Math.PI / 2, dist: halfW },
  ];
  const mats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);

  // Outside, a word fades out as its wall turns away from the camera — it is
  // drawn over the building, so a word on the far side would otherwise float
  // on top of it. With the panels off (frame only) or from inside, all show.
  useFrame(({ camera }) => {
    sides.forEach((s, i) => {
      const m = mats.current[i];
      if (!m) return;
      if (inside || xray) {
        m.opacity = 1;
        return;
      }
      const n = new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw));
      const at = n.clone().multiplyScalar(s.dist + out);
      const facing = n.dot(camera.position.clone().sub(at).normalize());
      m.opacity = THREE.MathUtils.clamp((facing - 0.08) * 4, 0, 1);
    });
  });

  return (
    <group position={[0, 0.03, 0]} userData={OVERLAY}>
      {sides.map((s, i) => (
        <group key={s.text} rotation={[0, s.yaw, 0]}>
          {/* Flip the word in its own plane inside, so it reads from the center. */}
          <group position={[0, 0, s.dist + out]} rotation={[0, inside ? Math.PI : 0, 0]}>
            <GroundWord text={s.text} width={size} materialRef={(m) => (mats.current[i] = m)} />
          </group>
        </group>
      ))}
    </group>
  );
}

export interface CaptureOptions {
  /** Longest side of the image in pixels; the render is scaled down to fit. */
  maxSize?: number;
  /** JPEG quality, 0..1. */
  quality?: number;
  /**
   * Hide dimension lines and orientation labels. Their text labels are page
   * overlays that never reach the canvas, so a photo would show bare lines.
   */
  clean?: boolean;
}
export type CaptureFn = (opts?: CaptureOptions) => string;

/** Marks a group as a viewport overlay that clean captures leave out. */
const OVERLAY = { overlay: true };

function Capture({ onReady, composer }: { onReady?: (fn: CaptureFn) => void; composer: React.RefObject<Composer | null> }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    if (!onReady) return;
    onReady(({ maxSize = 1600, quality = 0.88, clean = false } = {}) => {
      const hidden: THREE.Object3D[] = [];
      if (clean) {
        scene.traverse((o) => {
          if (o.userData.overlay && o.visible) {
            o.visible = false;
            hidden.push(o);
          }
        });
      }
      // Render on demand so the buffer is guaranteed fresh at capture time,
      // through the effects pass when it is on so the photo matches the screen.
      const draw = () => (composer.current ? composer.current.render(0) : gl.render(scene, camera));
      draw();
      const src = gl.domElement;
      const scale = Math.min(1, maxSize / Math.max(src.width, src.height));
      const out = document.createElement('canvas');
      out.width = Math.round(src.width * scale);
      out.height = Math.round(src.height * scale);
      out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height);
      for (const o of hidden) o.visible = true;
      if (hidden.length) draw();
      return out.toDataURL('image/jpeg', quality);
    });
  }, [gl, scene, camera, onReady, composer]);
  return null;
}

export interface SceneProps {
  cfg: BuildingConfig;
  catalog: Catalog;
  geo: BuildingGeometry;
  view: CameraView;
  /** Stand inside the building instead of orbiting it. */
  inside?: boolean;
  layers: Layers;
  frameOnly: boolean;
  /** Live head-tracking offset, or null when tracking is off. */
  headOffset?: HeadOffset | null;
  onCaptureReady?: (fn: CaptureFn) => void;
  /** What lies in the distance when scenery is on. */
  backdrop?: SceneryId;
}

export default function Scene({
  cfg, catalog, geo, view, inside = false, layers, frameOnly, headOffset, onCaptureReady, backdrop = 'alps_field',
}: SceneProps) {
  // Pull back far enough that the building's bounding sphere fits the vertical
  // field of view, with a margin so nothing clips at the edges.
  const b = geo.bounds;
  const radius = useMemo(() => {
    // Lean-tos widen the footprint; frame the farther edge each way.
    const spanX = 2 * Math.max(-b.minX, b.maxX);
    const spanZ = 2 * Math.max(-b.minZ, b.maxZ);
    const bounding = 0.5 * Math.hypot(spanX, spanZ, geo.metrics.peakHeight);
    return Math.max(24, (bounding / Math.sin((FOV * Math.PI) / 360)) * 1.28);
  }, [b.minX, b.maxX, b.minZ, b.maxZ, geo.metrics.peakHeight]);
  const focusY = geo.metrics.peakHeight * 0.4;
  const eye = Math.min(cfg.eaveHeight * 0.55, 6);
  const stand = useMemo(() => standingSpot(cfg.planItems ?? [], geo), [cfg.planItems, geo]);
  const look = useRef({ yaw: 0, pitch: 0 });
  const items = cfg.planItems ?? [];
  const fits = useMemo(() => checkFit(items, geo), [items, geo]);
  const ext = siteExtent(geo);
  // The photo, once loaded. While the first one loads only the drawn sky shows
  // (a whole drawn landscape swapping for the photo read as a glitch); the full
  // drawn scenery is for the Drawn landscape choice, or if the photo fails.
  const { assets: photo, pending: photoPending } = usePhotoAssets(layers.scenery ? backdrop : 'drawn');
  const fallback = SCENERIES.find((s) => s.id === backdrop)?.fallback ?? 'lake';
  const site = useMemo(
    // With a photo there is no drawn lake to keep the grass off.
    () => siteLayout(photo ? 'city' : fallback, radius, ext.halfX, ext.halfZ, APRON_MARGIN),
    [photo, fallback, radius, ext.halfX, ext.halfZ],
  );
  const lit = useMemo(() => {
    if (!photo) return null;
    const { rotation, sun } = orient(photo.site);
    // Brighter suns read as clearer skies: stronger light, harder shadows.
    const clarity = THREE.MathUtils.clamp(Math.log10(photo.site.sun.peak) / 5, 0.55, 1);
    // The HDR already carries the sun's light in its fill, so both stay modest.
    return { rotation, sun: { dir: sun, intensity: 1.9 * clarity, shadow: 0.55 + 0.45 * clarity }, clarity };
  }, [photo]);
  // The panorama lookup, shared by the sky and the far lawn.
  const pano = useMemo(() => (photo && lit ? photoUniforms(photo, lit.rotation) : null), [photo, lit]);
  const spots = useMemo(() => {
    if (!photo) return [];
    const woods = photo.site.id === 'lilienstein';
    return treeSpots({
      seed: photo.site.id.length * 977 + Math.round(radius),
      radius,
      kinds: photo.trees.length,
      groups: woods ? 6 : photo.site.id === 'green_point_park' ? 2 : 4,
      perGroup: woods ? 5 : 3,
      behind: Math.atan2(-1.15, -0.95),
      blocked: site.blocked,
    });
  }, [photo, radius, site]);
  const effects = HIGH_QUALITY && !headOffset;
  const composer = useRef<Composer | null>(null);
  // The drawn sky and fog meet at HAZE on screen. Without the effects pass the
  // fog is added after tone mapping; with it, before, so it needs the inverse.
  const fogColor = useMemo(
    () => (effects ? inverseAces(new THREE.Color(HAZE), EXPOSURE) : new THREE.Color(HAZE)),
    [effects],
  );

  return (
    <Canvas
      shadows="soft"
      dpr={[1, 2]}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      camera={{ fov: FOV, near: 0.5, far: 30000, position: [radius * 0.6, radius * 0.4, radius * 0.72] }}
      onCreated={({ gl, scene, get }) => {
        if (import.meta.env.DEV) (window as unknown as { __three: unknown }).__three = { gl, scene, get };
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = EXPOSURE;
      }}
    >
      {layers.scenery && photo && lit && pano ? (
        <>
          <PhotoSky uniforms={pano} />
          <PhotoEnvironment env={photo.env} rotation={lit.rotation} intensity={0.32 + 0.18 * lit.clarity} />
          {DEBUG_SUN && (
            <mesh position={lit.sun.dir.clone().multiplyScalar(3000)}>
              <sphereGeometry args={[90, 16, 8]} />
              <meshBasicMaterial color="red" />
            </mesh>
          )}
          <ImpostorTrees trees={photo.trees} spots={spots} brightness={0.6 + 0.25 * lit.clarity} />
          {/* Short: past this the lawn is handing over to the photo's own ground. */}
          <Driveway drive={site.drive} maxLength={Math.max(60, radius * 3.2) - site.drive.z0} />
        </>
      ) : layers.scenery ? (
        <>
          <color attach="background" args={[HAZE]} />
          {/* Linear haze: nothing near the building, full at the far hills. */}
          <fog attach="fog" args={[fogColor, radius * 2.5, site.far]} />
          <Backdrop site={site} skyOnly={photoPending} />
        </>
      ) : (
        <color attach="background" args={['#e4e9ee']} />
      )}
      <Lighting radius={radius} sun={layers.scenery ? lit?.sun : null} />
      <Ground
        radius={radius}
        scenery={layers.scenery}
        far={site.far}
        lawn={layers.scenery && photo && lit && pano ? { ground: photo.site.ground, albedo: lawnAlbedo(lit.clarity), photo: pano } : null}
      />
      {layers.scenery && <Apron geo={geo} />}
      {layers.scenery && (
        <GrassTufts geo={geo} radius={radius} site={site} ground={photo?.site.ground} albedo={lit ? lawnAlbedo(lit.clarity) : 1} />
      )}
      <Building cfg={cfg} catalog={catalog} geo={geo} frameOnly={frameOnly} />
      {layers.equipment && items.length > 0 && <Equipment items={items} fits={fits} />}
      {layers.dimensions && !inside && <Dimensions cfg={cfg} geo={geo} />}
      {layers.dimensions && inside && <InsideDimensions geo={geo} />}
      {layers.orientation && <OrientationLabels cfg={cfg} inside={inside} xray={frameOnly} />}
      <OrbitControls
        makeDefault
        enabled={!inside}
        enableDamping
        dampingFactor={0.08}
        minDistance={8}
        // Photo scenery keeps the camera inside the ring of trees.
        maxDistance={radius * (photo && layers.scenery ? 3 : 4)}
        maxPolarAngle={Math.PI / 2 - 0.03}
        target={[0, focusY, 0]}
      />
      {inside ? <InsideCamera eye={eye} stand={stand} look={look} /> : <CameraRig view={view} radius={radius} focusY={focusY} />}
      {headOffset && <HeadTrackRender offset={headOffset} inside={inside} focusY={focusY} />}
      {effects && (
        <EffectComposer ref={composer} multisampling={4}>
          {/* Ambient occlusion: the soft shading where surfaces meet, under
              eaves, in corners, where legs meet the pad. Radius in feet. */}
          <N8AO
            ref={(pass) => {
              // N8AO converts to sRGB itself unless told not to, and the
              // composer converts again at the end: a double conversion that
              // washes everything out. The wrapper does not pass this through.
              if (pass) (pass as unknown as { configuration: { gammaCorrection: boolean } }).configuration.gammaCorrection = false;
            }}
            aoRadius={3}
            distanceFalloff={1.2}
            intensity={2.4}
            quality="medium"
          />
          {/* The composer renders off-screen, which skips the renderer's own
              tone mapping; this puts it back. */}
          <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        </EffectComposer>
      )}
      <Capture onReady={onCaptureReady} composer={composer} />
    </Canvas>
  );
}
