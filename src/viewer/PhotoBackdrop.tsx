// The photo setting: a real panorama as the backdrop, its HDR lighting and
// reflections, and baked tree impostors standing on the lawn.

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { PHOTO_GLSL, type PhotoAssets, type PhotoUniforms, type TreeImpostor } from './photoScenery';


/** Lighting and reflections from the panorama's HDR. */
export function PhotoEnvironment({ env, rotation, intensity }: { env: THREE.Texture; rotation: number; intensity: number }) {
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const prev = { env: scene.environment, rot: scene.environmentRotation.clone(), k: scene.environmentIntensity };
    scene.environment = env;
    scene.environmentRotation.set(0, rotation, 0);
    scene.environmentIntensity = intensity;
    return () => {
      scene.environment = prev.env;
      scene.environmentRotation.copy(prev.rot);
      scene.environmentIntensity = prev.k;
    };
  }, [scene, env, rotation, intensity]);
  return null;
}

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = /* glsl */ `
${PHOTO_GLSL}
varying vec3 vDir;
void main() {
  gl_FragColor = vec4(inverseACES(photoColor(normalize(vDir))), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * The panorama as an infinitely distant backdrop: a sphere that follows the
 * camera and shows the photo by direction. Below the horizon our lawn covers
 * it and hands over to it (see Ground in Scene.tsx). It used to be projected
 * onto a flat ground disc, which stretched everything just below the photo's
 * horizon into a smeared band. Drawn first and never depth-tested.
 */
export function PhotoSky({ uniforms }: { uniforms: PhotoUniforms }) {
  const ref = useRef<THREE.Mesh>(null);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      }),
    [uniforms],
  );
  useEffect(() => () => material.dispose(), [material]);
  useFrame(({ camera, gl }) => {
    ref.current?.position.copy(camera.position);
    uniforms.acesExposure.value = gl.toneMappingExposure;
  });
  return (
    <mesh ref={ref} material={material} renderOrder={-1000} frustumCulled={false}>
      <sphereGeometry args={[20000, 64, 32]} />
    </mesh>
  );
}

// ── Tree impostors ──────────────────────────────────────────────────────────

export interface TreeSpot {
  x: number;
  z: number;
  height: number;
  yaw: number;
  /** Brightness variation, ~1. */
  tint: number;
  kind: number;
}

const IMPOSTOR_VERT = /* glsl */ `
attribute vec3 offset;
attribute float height;
attribute float yaw;
attribute float tint;
uniform float frames;
uniform float aspect;
varying vec2 vUv;
varying float vTint;
void main() {
  // Turn to face the camera about the vertical only, and show the frame baked
  // from the nearest bearing (frame k: seen from bearing k / frames * 2pi).
  vec2 d = normalize(cameraPosition.xz - offset.xz);
  vec3 right = vec3(d.y, 0.0, -d.x);
  vec3 pos = offset + right * position.x * height * aspect + vec3(0.0, position.y * height, 0.0);
  float rel = atan(d.y, d.x) - yaw;
  float f = mod(floor(rel / 6.2831853 * frames + 0.5), frames);
  vUv = vec2((uv.x + f) / frames, uv.y);
  vTint = tint;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`;

const IMPOSTOR_FRAG = /* glsl */ `
uniform sampler2D map;
uniform float brightness;
varying vec2 vUv;
varying float vTint;
void main() {
  vec4 c = texture2D(map, vUv);
  if (c.a < 0.5) discard;
  gl_FragColor = vec4(c.rgb * brightness * vTint, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function ImpostorKind({ impostor, map, spots, brightness }: { impostor: TreeImpostor; map: THREE.Texture; spots: TreeSpot[]; brightness: number }) {
  const geometry = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index;
    g.setAttribute('position', plane.getAttribute('position'));
    g.setAttribute('uv', plane.getAttribute('uv'));
    g.setAttribute('offset', new THREE.InstancedBufferAttribute(new Float32Array(spots.flatMap((s) => [s.x, -0.6, s.z])), 3));
    g.setAttribute('height', new THREE.InstancedBufferAttribute(new Float32Array(spots.map((s) => s.height)), 1));
    g.setAttribute('yaw', new THREE.InstancedBufferAttribute(new Float32Array(spots.map((s) => s.yaw)), 1));
    g.setAttribute('tint', new THREE.InstancedBufferAttribute(new Float32Array(spots.map((s) => s.tint)), 1));
    g.instanceCount = spots.length;
    return g;
  }, [spots]);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: IMPOSTOR_VERT,
        fragmentShader: IMPOSTOR_FRAG,
        uniforms: {
          map: { value: map },
          frames: { value: impostor.frames },
          aspect: { value: impostor.aspect },
          brightness: { value: brightness },
        },
        side: THREE.DoubleSide,
      }),
    [map, impostor, brightness],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  if (!spots.length) return null;
  return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}

export function ImpostorTrees({ trees, spots, brightness }: { trees: PhotoAssets['trees']; spots: TreeSpot[]; brightness: number }) {
  return (
    <>
      {trees.map((t, i) => (
        <ImpostorKind key={t.impostor.id} impostor={t.impostor} map={t.map} brightness={brightness} spots={spots.filter((s) => s.kind === i)} />
      ))}
    </>
  );
}

/**
 * Where the trees stand: a few loose groups out past the camera's reach,
 * none behind the building where the panorama's view is, none on the drive.
 */
export function treeSpots(opts: {
  seed: number;
  radius: number;
  kinds: number;
  groups: number;
  perGroup: number;
  behind: number;
  blocked: (x: number, z: number, margin: number) => boolean;
}): TreeSpot[] {
  let a = opts.seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const angleTo = (x: number, y: number) => {
    const d = Math.abs((((x - y) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI);
    return d;
  };
  // Just past the furthest the camera can pull back (Scene: radius * 3).
  const near = opts.radius * 3.15;
  const out: TreeSpot[] = [];
  for (let g = 0, tries = 0; g < opts.groups && tries < 200; tries++) {
    const bearing = rnd() * Math.PI * 2;
    if (angleTo(bearing, opts.behind) < 0.7) continue;
    const d = near + 25 + rnd() * opts.radius * 1.3;
    const cx = Math.cos(bearing) * d;
    const cz = Math.sin(bearing) * d;
    if (opts.blocked(cx, cz, 30)) continue;
    g++;
    const n = Math.max(1, Math.round(opts.perGroup * (0.5 + rnd())));
    for (let i = 0; i < n; i++) {
      const x = cx + (rnd() - 0.5) * 70;
      const z = cz + (rnd() - 0.5) * 70;
      if (Math.hypot(x, z) < near || opts.blocked(x, z, 12)) continue;
      const kind = Math.floor(rnd() * opts.kinds);
      out.push({ x, z, kind, height: (kind === 0 ? 28 : 36) + rnd() * 14, yaw: rnd() * Math.PI * 2, tint: 0.82 + rnd() * 0.3 });
    }
  }
  return out;
}
