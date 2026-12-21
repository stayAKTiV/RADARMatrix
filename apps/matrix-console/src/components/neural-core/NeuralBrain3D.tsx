import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  brainMeshVertices,
  brainMeshFaces,
  brainWireVertices,
  brainWireFaces,
} from './brainData.js';

type Point3 = [number, number, number];
type Face3 = [number, number, number];

type NeuralBrain3DProps = {
  brainScale?: number;
  backgroundColor?: string;
  particleColor?: string;
  meshColor?: string;
  pulseColor?: string;
  nodeBrightness?: number;
  nodeSize?: number;
  lineBrightness?: number;
  lineWidth?: number;
  meshOpacity?: number;
  edgeGlow?: number;
  connectionDensity?: number;
  dissolveAmount?: number;
  dissolveCenter?: number;
  dissolveWidth?: number;
  densifyAmount?: number;
  enterAnimEnabled?: boolean;
  enterAnimDuration?: number;
  autoRotation?: boolean;
  autoRotationSpeed?: number;
  pulseEnabled?: boolean;
  pulseSpeed?: number;
  pulseInterval?: number;
  pulseBrightness?: number;
  pointJitter?: number;
  hoverRadius?: number;
  hoverStrength?: number;
  dragSensitivity?: number;
  dragInertia?: number;
  snapBackEnabled?: boolean;
  backgroundParticleCount?: number;
  className?: string;
};

const DISSOLVE_DIR_X = 0.6;
const DISSOLVE_DIR_Y = 0.8;
const DISSOLVE_DIR_Z = 0;
const ENTER_ANIM_START_CENTER = -1.3;
const IMPULSE_TRAIL_MS = 260;
const IMPULSE_LEAD_MS = 110;
const IDLE_RESUME_DELAY_MS = 850;
const MAX_PITCH = (65 * Math.PI) / 180;
const SIZE_TIERS = [0.5, 0.7, 1, 1.35, 1.75, 2.2, 2.8];
const SIZE_WEIGHTS = [28, 24, 20, 13, 8, 5, 2];
const SIZE_WEIGHT_TOTAL = SIZE_WEIGHTS.reduce((a, b) => a + b, 0);

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Deterministic 0..1 hash, matching the original canvas seedHash. */
function hash01(n: number) {
  let x = n | 0;
  x = x ^ 61 ^ (x >>> 16);
  x = x + (x << 3);
  x = x ^ (x >>> 4);
  x = Math.imul(x, 668265261);
  x = x ^ (x >>> 15);
  return (x >>> 0) / 4294967295;
}

function pickSizeTier(r: number) {
  let target = r * SIZE_WEIGHT_TOTAL;
  for (let i = 0; i < SIZE_TIERS.length; i += 1) {
    target -= SIZE_WEIGHTS[i];
    if (target <= 0) return SIZE_TIERS[i];
  }
  return SIZE_TIERS[SIZE_TIERS.length - 1];
}

function toGeometry(vertices: Point3[], faces: Face3[]) {
  const positions = new Float32Array(vertices.length * 3);
  vertices.forEach((point, index) => positions.set(point, index * 3));
  const indices: number[] = [];
  faces.forEach((face) => indices.push(face[0], face[1], face[2]));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function hash3(x: number, y: number, z: number) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise3(x: number, y: number, z: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fy = y - iy;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);
  const nx00 = n000 + (n100 - n000) * fx;
  const nx10 = n010 + (n110 - n010) * fx;
  const nx01 = n001 + (n101 - n001) * fx;
  const nx11 = n011 + (n111 - n011) * fx;
  const nxy0 = nx00 + (nx10 - nx00) * fy;
  const nxy1 = nx01 + (nx11 - nx01) * fy;
  return nxy0 + (nxy1 - nxy0) * fz;
}

/**
 * Carves gyri/sulci into the surface by displacing vertices along their normals
 * with multi-octave noise. The neural network topology (wireVertices) is left
 * untouched; only the solid surface mesh is sculpted.
 */
function sculptSurface(vertices: Point3[], faces: Face3[]) {
  const geometry = toGeometry(vertices, faces);
  const position = geometry.attributes.position;
  const count = position.count;

  // Light Laplacian smoothing removes the hard low-poly facets before the fold
  // displacement is applied. Only the solid surface is smoothed; the neural
  // network topology in wireVertices is untouched.
  const neighbours: number[][] = Array.from({ length: count }, () => []);
  for (const face of faces) {
    for (let side = 0; side < 3; side += 1) {
      const a = face[side];
      const b = face[(side + 1) % 3];
      neighbours[a].push(b);
      neighbours[b].push(a);
    }
  }
  const smoothed = new Float32Array(count * 3);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const list = neighbours[i];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let n = 0; n < list.length; n += 1) {
        sx += position.getX(list[n]);
        sy += position.getY(list[n]);
        sz += position.getZ(list[n]);
      }
      const inv = list.length ? 1 / list.length : 0;
      smoothed[i * 3] = position.getX(i) * 0.45 + sx * inv * 0.55;
      smoothed[i * 3 + 1] = position.getY(i) * 0.45 + sy * inv * 0.55;
      smoothed[i * 3 + 2] = position.getZ(i) * 0.45 + sz * inv * 0.55;
    }
    for (let i = 0; i < count; i += 1) {
      position.setXYZ(i, smoothed[i * 3], smoothed[i * 3 + 1], smoothed[i * 3 + 2]);
    }
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  const normalAttr = geometry.attributes.normal;

  for (let i = 0; i < count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const n =
      valueNoise3(x * 5.5 + 11.3, y * 5.5 + 4.1, z * 5.5 + 7.7) * 0.7 +
      valueNoise3(x * 11.0 + 2.2, y * 11.0 + 9.4, z * 11.0 + 1.6) * 0.3;
    const ridge = Math.pow(Math.abs(n * 2 - 1), 0.7);
    const displacement = (ridge - 0.5) * 0.03;
    position.setXYZ(
      i,
      x + normalAttr.getX(i) * displacement,
      y + normalAttr.getY(i) * displacement,
      z + normalAttr.getZ(i) * displacement,
    );
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function uniqueEdges(faces: Face3[]) {
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  for (const face of faces) {
    for (let side = 0; side < 3; side += 1) {
      const a = face[side];
      const b = face[(side + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a < b ? [a, b] : [b, a]);
      }
    }
  }
  return edges;
}

const FIBRE_VERTEX = `
attribute vec3 aColor;
attribute float aAlpha;
attribute float aDissolve;
attribute vec3 aJitA;
attribute vec3 aJitB;
attribute vec2 aPhase;
attribute float aT;
uniform float uTime;
uniform float uJitter;
uniform float uSway;
uniform float uDissolveCenter;
uniform float uDissolveWidth;
uniform float uDissolveAmount;
uniform vec3 uHoverPoint;
uniform float uHoverRadius;
uniform float uHoverStrength;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 p = position;
  vec3 jA = aJitA * sin(uTime * 1.1 + aPhase.x);
  vec3 jB = aJitB * sin(uTime * 1.1 + aPhase.y);
  p += mix(jA, jB, aT) * uJitter;
  p += vec3(sin(uTime * 0.7 + aPhase.x * 3.0), cos(uTime * 0.6 + aPhase.y * 2.0), 0.0) * uSway * aT * (1.0 - aT) * 4.0;
  vec3 toHover = p - uHoverPoint;
  float hd = length(toHover);
  float hf = (1.0 - smoothstep(0.0, uHoverRadius, hd)) * uHoverStrength;
  p += normalize(toHover + vec3(1e-5)) * hf * 0.05;
  float dissolveT = smoothstep(uDissolveCenter - uDissolveWidth * 0.5, uDissolveCenter + uDissolveWidth * 0.5, aDissolve);
  vAlpha = aAlpha * (1.0 - dissolveT * uDissolveAmount);
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const FIBRE_FRAGMENT = `
uniform float uOpacity;
varying vec3 vColor;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(vColor, vAlpha * uOpacity);
}
`;

const NODE_VERTEX = `
attribute vec3 aColor;
attribute float aSize;
attribute float aDissolve;
attribute vec3 aJit;
attribute float aPhase;
uniform float uTime;
uniform float uJitter;
uniform float uPixelRatio;
uniform float uNodeSize;
uniform float uDissolveCenter;
uniform float uDissolveWidth;
uniform float uDissolveAmount;
uniform vec3 uHoverPoint;
uniform float uHoverRadius;
uniform float uHoverStrength;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 p = position + aJit * sin(uTime * 1.1 + aPhase) * uJitter;
  vec3 toHover = p - uHoverPoint;
  float hd = length(toHover);
  float hf = (1.0 - smoothstep(0.0, uHoverRadius, hd)) * uHoverStrength;
  p += normalize(toHover + vec3(1e-5)) * hf * 0.05;
  float dissolveT = smoothstep(uDissolveCenter - uDissolveWidth * 0.5, uDissolveCenter + uDissolveWidth * 0.5, aDissolve);
  vAlpha = 1.0 - dissolveT * uDissolveAmount;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = aSize * uNodeSize * uPixelRatio * (14.0 / max(0.2, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;

const NODE_FRAGMENT = `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(vColor, a * vAlpha);
}
`;

/** Shared RADARMatrix 3D brain: rose surface, woven neural fibres and live electrical discharges. */
export default function NeuralBrain3D({
  brainScale = 1.15,
  backgroundColor = '#000000',
  particleColor = '#D9DEE8',
  meshColor = '#D8A8B0',
  pulseColor = '#FFFFFF',
  nodeBrightness = 1.08,
  nodeSize = 0.55,
  lineBrightness = 0.55,
  lineWidth = 0.6,
  meshOpacity = 0.045,
  edgeGlow = 0.8,
  connectionDensity = 1,
  dissolveAmount = 0.6,
  dissolveCenter = 0.3,
  dissolveWidth = 0.6,
  densifyAmount = 0.5,
  enterAnimEnabled = true,
  enterAnimDuration = 2.6,
  autoRotation = true,
  autoRotationSpeed = 0.03,
  pulseEnabled = true,
  pulseSpeed = 1,
  pulseInterval = 4.4,
  pulseBrightness = 1,
  pointJitter = 0.32,
  hoverRadius = 110,
  hoverStrength = 0.75,
  dragSensitivity = 0.012,
  dragInertia = 0.87,
  snapBackEnabled = true,
  backgroundParticleCount = 44,
  className = '',
}: NeuralBrain3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: any;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      host.dataset.renderer = 'unavailable';
      return;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    camera.position.set(0, 0.02, 2.25);
    renderer.setClearColor(backgroundColor, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.16;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.domElement.className = 'radar-neural-webgl';
    renderer.domElement.setAttribute('aria-label', 'Interactive three-dimensional neural brain model');
    host.appendChild(renderer.domElement);

    const root = new THREE.Group();
    root.scale.setScalar(brainScale);
    scene.add(root);

    const wireVertices = brainWireVertices as unknown as Point3[];
    const wireFaces = brainWireFaces as unknown as Face3[];
    const meshVertices = brainMeshVertices as unknown as Point3[];
    const meshFaces = brainMeshFaces as unknown as Face3[];
    const nodeCount = wireVertices.length;
    // Fibres, nodes and discharges sit just inside the translucent surface so they
    // read as an internal neural fabric seen through the tissue.
    const FIBRE_INSET = 0.9;
    const insetPoint = (p: Point3): Point3 => [
      p[0] * FIBRE_INSET,
      p[1] * FIBRE_INSET,
      p[2] * FIBRE_INSET,
    ];

    // ---- Physical brain surface -------------------------------------------------
    // The once-subdivided network mesh (3,599 vertices / 7,200 faces) is used for
    // the solid surface so the folds read as real anatomy rather than a wire cage.
    const surfaceGeometry = sculptSurface(wireVertices, wireFaces);
    const surfaceMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(meshColor),
      metalness: 0.06,
      roughness: 0.5,
      clearcoat: 0.5,
      clearcoatRoughness: 0.3,
      sheen: 0.55,
      sheenColor: new THREE.Color('#f4d9df'),
      sheenRoughness: 0.6,
      transparent: true,
      opacity: 0.84,
      side: THREE.FrontSide,
      depthWrite: true,
    });
    surfaceMaterial.onBeforeCompile = (shader: any) => {
      shader.uniforms.uRimColor = { value: new THREE.Color('#e9d6dd') };
      shader.uniforms.uRimPower = { value: 3.2 };
      shader.uniforms.uRimStrength = { value: 0.3 };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vObjPos;
uniform vec3 uRimColor;
uniform float uRimPower;
uniform float uRimStrength;
// Cheap 3D value noise used to carve gyri/sulci shading into the low-poly surface.
float radarHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float radarNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = radarHash(i);
  float n100 = radarHash(i + vec3(1.0, 0.0, 0.0));
  float n010 = radarHash(i + vec3(0.0, 1.0, 0.0));
  float n110 = radarHash(i + vec3(1.0, 1.0, 0.0));
  float n001 = radarHash(i + vec3(0.0, 0.0, 1.0));
  float n101 = radarHash(i + vec3(1.0, 0.0, 1.0));
  float n011 = radarHash(i + vec3(0.0, 1.0, 1.0));
  float n111 = radarHash(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float radarFolds(vec3 p) {
  float n = radarNoise(p * 5.5) * 0.5 + radarNoise(p * 12.0) * 0.3 + radarNoise(p * 26.0) * 0.2;
  return n;
}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
// Fold shading: darken sulci, lift gyri, and bias the crown toward silver-white.
float fold = radarFolds(vObjPos * 1.0);
float foldShade = smoothstep(0.32, 0.72, fold);
diffuseColor.rgb *= mix(0.62, 1.12, foldShade);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.84, 0.86), smoothstep(0.55, 1.0, fold) * 0.22);
diffuseColor.rgb *= mix(0.8, 1.0, smoothstep(-0.5, 0.55, normalize(vNormal).y));`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
float rimF = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), uRimPower);
totalEmissiveRadiance += uRimColor * rimF * uRimStrength;
// Subtle subsurface-like warmth in the fold valleys.
totalEmissiveRadiance += vec3(0.42, 0.24, 0.28) * (1.0 - foldShade) * 0.16;`,
        );
    };
    const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
    root.add(surface);

    // Soft subsurface-like inner glow shell (back faces, additive).
    const glowGeometry = toGeometry(meshVertices, meshFaces);
    const glowMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(meshColor),
      transparent: true,
      opacity: 0.1,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowShell = new THREE.Mesh(glowGeometry, glowMaterial);
    glowShell.scale.setScalar(1.018);
    root.add(glowShell);

    // Original translucent haze layer, kept at the source meshOpacity value.
    const hazeGeometry = toGeometry(meshVertices, meshFaces);
    const hazeMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(meshColor),
      transparent: true,
      opacity: clamp(meshOpacity, 0, 1),
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haze = new THREE.Mesh(hazeGeometry, hazeMaterial);
    haze.scale.setScalar(1.004);
    root.add(haze);

    // ---- Neural graph -----------------------------------------------------------
    const allEdges = uniqueEdges(wireFaces);
    const adjacency: number[][] = Array.from({ length: nodeCount }, () => []);
    allEdges.forEach(([a, b]) => {
      adjacency[a].push(b);
      adjacency[b].push(a);
    });

    const density = clamp(connectionDensity, 0.02, 1);
    const selectedEdges = allEdges.filter((_, index) => hash01(20000 + index * 3) <= density);

    // Per-node dissolve coordinate, jitter direction and phase.
    const dissolveNorm = new Float32Array(nodeCount);
    let dissolveMin = Infinity;
    let dissolveMax = -Infinity;
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      const v = p[0] * DISSOLVE_DIR_X + p[1] * DISSOLVE_DIR_Y + p[2] * DISSOLVE_DIR_Z;
      dissolveNorm[i] = v;
      if (v < dissolveMin) dissolveMin = v;
      if (v > dissolveMax) dissolveMax = v;
    }
    const dissolveRange = Math.max(1e-4, dissolveMax - dissolveMin);
    for (let i = 0; i < nodeCount; i += 1) {
      dissolveNorm[i] = (dissolveNorm[i] - dissolveMin) / dissolveRange;
    }

    const jitterDir = new Float32Array(nodeCount * 3);
    const jitterPhase = new Float32Array(nodeCount);
    const nodeSizeMult = new Float32Array(nodeCount);
    for (let i = 0; i < nodeCount; i += 1) {
      jitterPhase[i] = hash01(7000 + i) * Math.PI * 2;
      jitterDir[i * 3] = hash01(8000 + i) * 2 - 1;
      jitterDir[i * 3 + 1] = hash01(9000 + i) * 2 - 1;
      jitterDir[i * 3 + 2] = hash01(10000 + i) * 2 - 1;
      nodeSizeMult[i] = pickSizeTier(hash01(6000 + i));
    }

    // ---- Woven neural fibres ----------------------------------------------------
    // Each connection is drawn as several fine strands along a quadratic curve,
    // with per-strand thickness/brightness variation. All strands share one
    // buffer; jitter, sway, dissolve and hover deformation run in the shader.
    const strandCount = 2 + Math.round(clamp(densifyAmount, 0, 1.5) * 2);
    const segmentsPerStrand = 3;
    const vertsPerStrand = (segmentsPerStrand + 1) * 2;
    const totalFibreVerts = selectedEdges.length * strandCount * vertsPerStrand;

    const fibrePositions = new Float32Array(totalFibreVerts * 3);
    const fibreColors = new Float32Array(totalFibreVerts * 3);
    const fibreAlpha = new Float32Array(totalFibreVerts);
    const fibreDissolve = new Float32Array(totalFibreVerts);
    const fibreJitA = new Float32Array(totalFibreVerts * 3);
    const fibreJitB = new Float32Array(totalFibreVerts * 3);
    const fibrePhase = new Float32Array(totalFibreVerts * 2);
    const fibreT = new Float32Array(totalFibreVerts);

    const baseColour = new THREE.Color(particleColor);
    const roseColour = new THREE.Color(meshColor);
    const tmpColour = new THREE.Color();
    let fibreCursor = 0;

    for (let e = 0; e < selectedEdges.length; e += 1) {
      const [a, b] = selectedEdges[e];
      const start = insetPoint(wireVertices[a]);
      const end = insetPoint(wireVertices[b]);
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const dz = end[2] - start[2];
      const length = Math.hypot(dx, dy, dz) || 1;
      // Perpendicular basis for the curve control point.
      const ax = Math.abs(dx) < 0.9 ? 1 : 0;
      const ay = Math.abs(dx) < 0.9 ? 0 : 1;
      let px = dy * 0 - dz * ay;
      let py = dz * ax - dx * 0;
      let pz = dx * ay - dy * ax;
      const pl = Math.hypot(px, py, pz) || 1;
      px /= pl;
      py /= pl;
      pz /= pl;

      for (let s = 0; s < strandCount; s += 1) {
        const strandOffset = (s - (strandCount - 1) / 2) * 0.12 + (hash01(30000 + e * 7 + s) - 0.5) * 0.1;
        const bend = length * strandOffset;
        const cx = (start[0] + end[0]) * 0.5 + px * bend;
        const cy = (start[1] + end[1]) * 0.5 + py * bend;
        const cz = (start[2] + end[2]) * 0.5 + pz * bend;

        const strandBright = 0.5 + hash01(40000 + e * 11 + s) * 0.5;
        const strandAlpha = (0.3 + hash01(50000 + e * 13 + s) * 0.7) * strandBright;
        tmpColour.copy(baseColour).lerp(roseColour, hash01(60000 + e * 17 + s) * 0.35);

        for (let seg = 0; seg < segmentsPerStrand; seg += 1) {
          for (let k = 0; k < 2; k += 1) {
            const t = (seg + k) / segmentsPerStrand;
            const it = 1 - t;
            const x = it * it * start[0] + 2 * it * t * cx + t * t * end[0];
            const y = it * it * start[1] + 2 * it * t * cy + t * t * end[1];
            const z = it * it * start[2] + 2 * it * t * cz + t * t * end[2];
            const v = fibreCursor;
            fibrePositions[v * 3] = x;
            fibrePositions[v * 3 + 1] = y;
            fibrePositions[v * 3 + 2] = z;
            fibreColors[v * 3] = tmpColour.r;
            fibreColors[v * 3 + 1] = tmpColour.g;
            fibreColors[v * 3 + 2] = tmpColour.b;
            fibreAlpha[v] = strandAlpha;
            fibreDissolve[v] = dissolveNorm[a] * (1 - t) + dissolveNorm[b] * t;
            fibreJitA[v * 3] = jitterDir[a * 3];
            fibreJitA[v * 3 + 1] = jitterDir[a * 3 + 1];
            fibreJitA[v * 3 + 2] = jitterDir[a * 3 + 2];
            fibreJitB[v * 3] = jitterDir[b * 3];
            fibreJitB[v * 3 + 1] = jitterDir[b * 3 + 1];
            fibreJitB[v * 3 + 2] = jitterDir[b * 3 + 2];
            fibrePhase[v * 2] = jitterPhase[a];
            fibrePhase[v * 2 + 1] = jitterPhase[b];
            fibreT[v] = t;
            fibreCursor += 1;
          }
        }
      }
    }

    const fibreGeometry = new THREE.BufferGeometry();
    fibreGeometry.setAttribute('position', new THREE.BufferAttribute(fibrePositions, 3));
    fibreGeometry.setAttribute('aColor', new THREE.BufferAttribute(fibreColors, 3));
    fibreGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(fibreAlpha, 1));
    fibreGeometry.setAttribute('aDissolve', new THREE.BufferAttribute(fibreDissolve, 1));
    fibreGeometry.setAttribute('aJitA', new THREE.BufferAttribute(fibreJitA, 3));
    fibreGeometry.setAttribute('aJitB', new THREE.BufferAttribute(fibreJitB, 3));
    fibreGeometry.setAttribute('aPhase', new THREE.BufferAttribute(fibrePhase, 2));
    fibreGeometry.setAttribute('aT', new THREE.BufferAttribute(fibreT, 1));
    fibreGeometry.computeBoundingSphere();

    const fibreUniforms = {
      uTime: { value: 0 },
      uJitter: { value: pointJitter * 0.015 },
      uSway: { value: 0.0012 },
      uOpacity: { value: 0.55 },
      uDissolveCenter: { value: dissolveCenter },
      uDissolveWidth: { value: dissolveWidth },
      uDissolveAmount: { value: dissolveAmount },
      uHoverPoint: { value: new THREE.Vector3(999, 999, 999) },
      uHoverRadius: { value: 0.12 },
      uHoverStrength: { value: 0 },
    };
    const fibreMaterial = new THREE.ShaderMaterial({
      uniforms: fibreUniforms,
      vertexShader: FIBRE_VERTEX,
      fragmentShader: FIBRE_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fibres = new THREE.LineSegments(fibreGeometry, fibreMaterial);
    root.add(fibres);

    // ---- Neural nodes -----------------------------------------------------------
    const nodePositions = new Float32Array(nodeCount * 3);
    const nodeColors = new Float32Array(nodeCount * 3);
    const nodeSizes = new Float32Array(nodeCount);
    const nodeDissolve = new Float32Array(nodeCount);
    const nodeJit = new Float32Array(nodeCount * 3);
    const nodePhase = new Float32Array(nodeCount);
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      nodePositions[i * 3] = p[0] * 0.9;
      nodePositions[i * 3 + 1] = p[1] * 0.9;
      nodePositions[i * 3 + 2] = p[2] * 0.9;
      nodeSizes[i] = nodeSizeMult[i];
      nodeDissolve[i] = dissolveNorm[i];
      nodeJit[i * 3] = jitterDir[i * 3];
      nodeJit[i * 3 + 1] = jitterDir[i * 3 + 1];
      nodeJit[i * 3 + 2] = jitterDir[i * 3 + 2];
      nodePhase[i] = jitterPhase[i];
    }
    const nodeGeometry = new THREE.BufferGeometry();
    nodeGeometry.setAttribute('position', new THREE.BufferAttribute(nodePositions, 3));
    nodeGeometry.setAttribute('aColor', new THREE.BufferAttribute(nodeColors, 3).setUsage(THREE.DynamicDrawUsage));
    nodeGeometry.setAttribute('aSize', new THREE.BufferAttribute(nodeSizes, 1));
    nodeGeometry.setAttribute('aDissolve', new THREE.BufferAttribute(nodeDissolve, 1));
    nodeGeometry.setAttribute('aJit', new THREE.BufferAttribute(nodeJit, 3));
    nodeGeometry.setAttribute('aPhase', new THREE.BufferAttribute(nodePhase, 1));
    nodeGeometry.computeBoundingSphere();

    const nodeUniforms = {
      uTime: { value: 0 },
      uJitter: { value: pointJitter * 0.015 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
      uNodeSize: { value: nodeSize },
      uDissolveCenter: { value: dissolveCenter },
      uDissolveWidth: { value: dissolveWidth },
      uDissolveAmount: { value: dissolveAmount },
      uHoverPoint: { value: new THREE.Vector3(999, 999, 999) },
      uHoverRadius: { value: 0.12 },
      uHoverStrength: { value: 0 },
    };
    const nodeMaterial = new THREE.ShaderMaterial({
      uniforms: nodeUniforms,
      vertexShader: NODE_VERTEX,
      fragmentShader: NODE_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const nodes = new THREE.Points(nodeGeometry, nodeMaterial);
    root.add(nodes);

    // ---- Lighting ---------------------------------------------------------------
    const ambient = new THREE.AmbientLight('#d4c8d2', 0.5);
    const hemisphere = new THREE.HemisphereLight('#f6e5eb', '#17131a', 0.95);
    const keyLight = new THREE.DirectionalLight('#f3cbd4', 1.5);
    keyLight.position.set(1.4, 1.2, 2.8);
    const rimLight = new THREE.DirectionalLight('#d9e4f5', 1.9);
    rimLight.position.set(-2.0, 0.8, -2.5);
    const backLight = new THREE.DirectionalLight('#c9d6ee', 0.9);
    backLight.position.set(0.4, -1.2, -2.2);
    const roseKey = new THREE.PointLight(meshColor, 2.4, 8);
    roseKey.position.set(1.3, 1.0, 2.1);
    const silverRim = new THREE.PointLight(particleColor, 2.2, 7);
    silverRim.position.set(-1.7, -0.8, -1.8);
    const lowerGlow = new THREE.PointLight('#d8a8b0', 1.2, 5);
    lowerGlow.position.set(0, -1.6, 1.4);
    scene.add(ambient, hemisphere, keyLight, rimLight, backLight, roseKey, silverRim, lowerGlow);

    // ---- Background particles ---------------------------------------------------
    const particleCount = Math.max(0, Math.min(120, Math.floor(backgroundParticleCount)));
    const starPositions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i += 1) {
      starPositions[i * 3] = (hash01(13000 + i * 13) - 0.5) * 3.8;
      starPositions[i * 3 + 1] = (hash01(14000 + i * 29) - 0.5) * 2.8;
      starPositions[i * 3 + 2] = -0.8 - hash01(15000 + i * 17) * 2.4;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({
        color: particleColor,
        size: 0.006,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      }),
    );
    scene.add(stars);

    // ---- Electrical network -----------------------------------------------------
    // Impulses propagate over graph adjacency (BFS), exactly as in the original
    // canvas. Active edges are drawn from a pooled buffer; lightning is a set of
    // branching walks along the same adjacency, never free-floating lines.
    const nodeDelay = new Float32Array(nodeCount);
    const nodePulse = new Float32Array(nodeCount);
    const queue = new Int32Array(nodeCount);
    let impulseStart = -Infinity;
    let lastImpulseLaunch = -Infinity;
    let impulseActive = false;

    const triggerImpulse = (startNode: number, now: number) => {
      nodeDelay.fill(Infinity);
      let head = 0;
      let tail = 0;
      let maxHop = 0;
      queue[tail++] = startNode;
      nodeDelay[startNode] = 0;
      while (head < tail) {
        const node = queue[head++];
        const nextDelay = nodeDelay[node] + 1;
        const neighbours = adjacency[node];
        for (let i = 0; i < neighbours.length; i += 1) {
          const neighbour = neighbours[i];
          if (nodeDelay[neighbour] === Infinity) {
            nodeDelay[neighbour] = nextDelay;
            if (nextDelay > maxHop) maxHop = nextDelay;
            queue[tail++] = neighbour;
          }
        }
      }
      const targetDuration = 1050 / Math.max(0.2, pulseSpeed);
      const hopMs = maxHop > 0 ? targetDuration / maxHop : targetDuration;
      for (let i = 0; i < nodeCount; i += 1) {
        if (nodeDelay[i] !== Infinity) nodeDelay[i] *= hopMs;
      }
      impulseStart = now;
      lastImpulseLaunch = now;
      impulseActive = true;
    };

    const PULSE_EDGE_POOL = 6000;
    const pulseEdgePositions = new Float32Array(PULSE_EDGE_POOL * 6);
    const pulseEdgeColors = new Float32Array(PULSE_EDGE_POOL * 6);
    const pulseEdgeGeometry = new THREE.BufferGeometry();
    pulseEdgeGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(pulseEdgePositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    pulseEdgeGeometry.setAttribute(
      'color',
      new THREE.BufferAttribute(pulseEdgeColors, 3).setUsage(THREE.DynamicDrawUsage),
    );
    const pulseEdgeMaterial = new THREE.LineBasicMaterial({
      color: '#ffffff',
      vertexColors: true,
      transparent: true,
      opacity: clamp(pulseBrightness, 0.2, 2.4),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    const pulseEdges = new THREE.LineSegments(pulseEdgeGeometry, pulseEdgeMaterial);
    pulseEdges.frustumCulled = false;
    pulseEdges.renderOrder = 12;
    root.add(pulseEdges);

    const pulsePositions = new Float32Array(nodeCount * 3);
    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(pulsePositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    const pulseMaterial = new THREE.PointsMaterial({
      color: pulseColor,
      size: 0.022,
      sizeAttenuation: true,
      transparent: true,
      opacity: clamp(pulseBrightness, 0.35, 2.4),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    const pulses = new THREE.Points(pulseGeometry, pulseMaterial);
    pulses.frustumCulled = false;
    pulses.renderOrder = 13;
    root.add(pulses);

    // Branching lightning, pooled into one buffer and rebuilt per pulse cycle.
    const BOLT_POOL = 2600;
    const boltPositions = new Float32Array(BOLT_POOL * 6);
    const boltGeometry = new THREE.BufferGeometry();
    boltGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(boltPositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    const boltMaterial = new THREE.LineBasicMaterial({
      color: pulseColor,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    const bolts = new THREE.LineSegments(boltGeometry, boltMaterial);
    bolts.frustumCulled = false;
    bolts.renderOrder = 14;
    root.add(bolts);

    let lastBoltCycle = -1;
    const rebuildLightning = (cycle: number) => {
      let cursor = 0;
      const boltCount = 7;
      for (let b = 0; b < boltCount; b += 1) {
        let current = Math.floor(hash01(9011 + cycle * 97 + b * 13) * nodeCount);
        let previous = -1;
        const visited = new Set<number>([current]);
        const steps = 12 + Math.floor(hash01(9100 + cycle * 31 + b * 7) * 15);
        for (let step = 0; step < steps && cursor < BOLT_POOL; step += 1) {
          const options = adjacency[current].filter(
            (candidate) => candidate !== previous && !visited.has(candidate),
          );
          if (!options.length) break;
          previous = current;
          current = options[Math.floor(hash01(9200 + cycle * 53 + b * 11 + step) * options.length)];
          visited.add(current);
          const a = wireVertices[previous];
          const c = wireVertices[current];
          boltPositions[cursor * 6] = a[0];
          boltPositions[cursor * 6 + 1] = a[1];
          boltPositions[cursor * 6 + 2] = a[2];
          boltPositions[cursor * 6 + 3] = c[0];
          boltPositions[cursor * 6 + 4] = c[1];
          boltPositions[cursor * 6 + 5] = c[2];
          cursor += 1;
          // Side branch rooted on the same path.
          if (step > 2 && step % 3 === 0 && cursor < BOLT_POOL) {
            const branches = adjacency[current].filter((candidate) => !visited.has(candidate));
            if (branches.length) {
              const branch = branches[Math.floor(hash01(9300 + cycle * 71 + b * 5 + step) * branches.length)];
              const d = wireVertices[branch];
              boltPositions[cursor * 6] = c[0];
              boltPositions[cursor * 6 + 1] = c[1];
              boltPositions[cursor * 6 + 2] = c[2];
              boltPositions[cursor * 6 + 3] = d[0];
              boltPositions[cursor * 6 + 4] = d[1];
              boltPositions[cursor * 6 + 5] = d[2];
              cursor += 1;
            }
          }
        }
      }
      boltGeometry.setDrawRange(0, cursor * 2);
      boltGeometry.attributes.position.needsUpdate = true;
    };

    // ---- Interaction ------------------------------------------------------------
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer = {
      down: false,
      moved: false,
      id: -1,
      yaw: 0,
      pitch: 0,
      velocityYaw: 0,
      velocityPitch: 0,
      lastX: 0,
      lastY: 0,
      lastT: 0,
      lastInteraction: 0,
      x: -9999,
      y: -9999,
    };
    const reset = { active: false, start: 0, fromYaw: 0, fromPitch: 0 };
    const raycaster = new THREE.Raycaster();
    raycaster.params.Points.threshold = 0.02;
    const hoverMouse = new THREE.Vector2(-10, -10);
    const hoverPoint = new THREE.Vector3(999, 999, 999);
    const hoverWorldRadius = 0.12 * (hoverRadius / 110);
    let hoveredNode = -1;
    const clock = new THREE.Clock();
    let frame = 0;
    let running = true;
    let visible = true;

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      // Frame the whole brain on narrow/portrait viewports: fit the bounding
      // sphere to whichever of the vertical/horizontal FOV is tighter.
      const aspect = width / height;
      const halfFov = (camera.fov * Math.PI) / 360;
      const fitRadius = 0.66 * brainScale;
      const verticalFit = fitRadius / Math.tan(halfFov);
      const horizontalFit = verticalFit / Math.max(0.3, aspect);
      camera.position.z = Math.max(2.25, Math.min(6.5, Math.max(verticalFit, horizontalFit) * 1.06));
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const onPointerDown = (event: PointerEvent) => {
      pointer.down = true;
      pointer.moved = false;
      pointer.id = event.pointerId;
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      pointer.lastT = performance.now();
      pointer.lastInteraction = pointer.lastT;
      pointer.velocityYaw = 0;
      pointer.velocityPitch = 0;
      reset.active = false;
      renderer.domElement.style.cursor = 'grabbing';
      renderer.domElement.setPointerCapture?.(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      hoverMouse.set((pointer.x / rect.width) * 2 - 1, -(pointer.y / rect.height) * 2 + 1);
      if (!pointer.down || pointer.id !== event.pointerId) return;
      const dx = event.clientX - pointer.lastX;
      const dy = event.clientY - pointer.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 1.2) pointer.moved = true;
      pointer.yaw += dx * dragSensitivity;
      pointer.pitch = clamp(pointer.pitch - dy * dragSensitivity, -MAX_PITCH, MAX_PITCH);
      const dt = Math.max(1, performance.now() - pointer.lastT);
      pointer.velocityYaw = (dx * dragSensitivity * 16.67) / dt;
      pointer.velocityPitch = (-dy * dragSensitivity * 16.67) / dt;
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      pointer.lastT = performance.now();
      pointer.lastInteraction = pointer.lastT;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!pointer.down || pointer.id !== event.pointerId) return;
      pointer.down = false;
      pointer.lastInteraction = performance.now();
      if (!pointer.moved && hoveredNode >= 0) {
        triggerImpulse(hoveredNode, performance.now());
      }
      if (pointer.moved && snapBackEnabled) {
        reset.active = true;
        reset.start = performance.now();
        reset.fromYaw = pointer.yaw;
        reset.fromPitch = pointer.pitch;
        pointer.velocityYaw = 0;
        pointer.velocityPitch = 0;
      }
      if (renderer.domElement.hasPointerCapture?.(event.pointerId)) {
        renderer.domElement.releasePointerCapture(event.pointerId);
      }
      renderer.domElement.style.cursor = 'grab';
    };
    const onPointerLeave = () => {
      pointer.x = -9999;
      pointer.y = -9999;
      hoverMouse.set(-10, -10);
    };
    const onDoubleClick = () => {
      reset.active = true;
      reset.start = performance.now();
      reset.fromYaw = pointer.yaw;
      reset.fromPitch = pointer.pitch;
    };
    renderer.domElement.style.cursor = 'grab';
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        visible = !!entries[0]?.isIntersecting;
      },
      { threshold: 0.02 },
    );
    intersectionObserver.observe(host);

    const onContextLost = (event: Event) => {
      event.preventDefault();
      running = false;
      cancelAnimationFrame(frame);
    };
    const onContextRestored = () => {
      running = true;
      clock.getDelta();
      frame = requestAnimationFrame(render);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    // ---- Frame loop -------------------------------------------------------------
    const pulseTint = new THREE.Color(pulseColor);
    const baseNodeColour = new THREE.Color(particleColor);
    const activeNodeColour = new THREE.Color(pulseColor);
    const tint = new THREE.Color();
    let enterStart = -1;
    let enterDone = !enterAnimEnabled;

    const render = () => {
      if (!running) return;
      frame = requestAnimationFrame(render);
      if (!visible) return;
      const delta = Math.min(0.05, clock.getDelta());
      const elapsed = clock.elapsedTime;
      const now = elapsed * 1000;

      // Entry reveal: dissolve centre sweeps in, matching the original canvas.
      let effectiveDissolveCenter = dissolveCenter;
      if (!enterDone) {
        if (enterStart < 0) enterStart = now;
        const duration = Math.max(200, enterAnimDuration * 1000);
        const t = clamp((now - enterStart) / duration, 0, 1);
        effectiveDissolveCenter =
          ENTER_ANIM_START_CENTER + (dissolveCenter - ENTER_ANIM_START_CENTER) * easeInOutCubic(t);
        if (t >= 1) enterDone = true;
      }

      // Rotation: inertia, snap-back, auto-rotation.
      if (reset.active) {
        const t = clamp((now - reset.start) / 520, 0, 1);
        const e = 1 - Math.pow(1 - t, 3);
        pointer.yaw = reset.fromYaw + (0 - reset.fromYaw) * e;
        pointer.pitch = reset.fromPitch + (0 - reset.fromPitch) * e;
        if (t >= 1) reset.active = false;
      }
      if (!pointer.down) {
        pointer.yaw += pointer.velocityYaw;
        pointer.pitch = clamp(pointer.pitch + pointer.velocityPitch, -MAX_PITCH, MAX_PITCH);
        pointer.velocityYaw *= dragInertia;
        pointer.velocityPitch *= dragInertia;
        if (Math.abs(pointer.velocityYaw) < 1e-6) pointer.velocityYaw = 0;
        if (Math.abs(pointer.velocityPitch) < 1e-6) pointer.velocityPitch = 0;
        const canAutoRotate =
          autoRotation &&
          !reducedMotion &&
          now - pointer.lastInteraction > IDLE_RESUME_DELAY_MS;
        if (canAutoRotate) pointer.yaw += autoRotationSpeed * 0.0018 * delta * 60;
      }
      root.rotation.y = pointer.yaw;
      root.rotation.x = pointer.pitch + Math.sin(elapsed * 0.16) * (reducedMotion ? 0 : 0.018);

      // Hover: raycast the real 3D point cloud, then deform locally in the shader.
      root.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      raycaster.setFromCamera(hoverMouse, camera);
      const hit = raycaster.intersectObject(nodes, false)[0];
      hoveredNode = hit?.index ?? -1;
      if (hoveredNode >= 0) {
        const p = insetPoint(wireVertices[hoveredNode]);
        hoverPoint.set(p[0], p[1], p[2]);
        fibreUniforms.uHoverPoint.value.copy(hoverPoint);
        nodeUniforms.uHoverPoint.value.copy(hoverPoint);
        fibreUniforms.uHoverStrength.value = hoverStrength;
        nodeUniforms.uHoverStrength.value = hoverStrength;
      } else {
        fibreUniforms.uHoverStrength.value = 0;
        nodeUniforms.uHoverStrength.value = 0;
      }
      fibreUniforms.uHoverRadius.value = hoverWorldRadius;
      nodeUniforms.uHoverRadius.value = hoverWorldRadius;

      // Shared shader uniforms.
      fibreUniforms.uTime.value = elapsed;
      nodeUniforms.uTime.value = elapsed;
      fibreUniforms.uDissolveCenter.value = effectiveDissolveCenter;
      nodeUniforms.uDissolveCenter.value = effectiveDissolveCenter;
      fibreUniforms.uJitter.value = reducedMotion ? 0 : pointJitter * 0.015;
      nodeUniforms.uJitter.value = reducedMotion ? 0 : pointJitter * 0.015;
      fibreUniforms.uSway.value = reducedMotion ? 0 : 0.0012;

      const breathing = Math.sin(elapsed * 0.72);
      fibreUniforms.uOpacity.value = clamp(
        lineBrightness * (0.4 + edgeGlow * 0.22) * (1.08 + breathing * 0.12),
        0.03,
        0.45,
      );
      hazeMaterial.opacity = clamp(meshOpacity * (1 + breathing * 0.12), 0, 1);
      glowMaterial.opacity = clamp(0.07 + edgeGlow * 0.04 + Math.max(0, breathing) * 0.02, 0, 0.3);

      // Electrical propagation.
      if (pulseEnabled && !reducedMotion) {
        if (!impulseActive && now - lastImpulseLaunch >= pulseInterval * 1000) {
          const regionX = hash01(Math.floor(now / 1000)) * 2 - 1;
          let pick = Math.floor(hash01(Math.floor(now / 117) + 991) * nodeCount);
          for (let i = 0; i < 8; i += 1) {
            const idx = (pick + i * 53) % nodeCount;
            if ((wireVertices[idx][0] >= 0) === (regionX >= 0)) {
              pick = idx;
              break;
            }
          }
          triggerImpulse(pick, now);
        }
        nodePulse.fill(0);
        let activeCount = 0;
        if (impulseActive) {
          for (let i = 0; i < nodeCount; i += 1) {
            const delay = nodeDelay[i];
            if (delay === Infinity) continue;
            const dt = now - impulseStart - delay;
            if (dt > -IMPULSE_LEAD_MS && dt < IMPULSE_TRAIL_MS) {
              activeCount += 1;
              const leader = Math.exp(-Math.abs(dt) / 80);
              const trail = dt > 0 ? Math.exp(-dt / 140) * 0.75 : 0;
              nodePulse[i] = clamp((leader + trail) * pulseBrightness, 0, 2.5);
            }
          }
          if (activeCount === 0) impulseActive = false;
        }
      } else {
        nodePulse.fill(0);
      }

      // Node colours: base silver, pulse/hover lifts toward the pulse colour.
      for (let i = 0; i < nodeCount; i += 1) {
        const intensity = Math.max(nodePulse[i], i === hoveredNode ? hoverStrength : 0);
        tint.copy(baseNodeColour).lerp(activeNodeColour, Math.min(1, intensity));
        const alpha = clamp(
          0.34 * nodeBrightness * (1 + edgeGlow * 0.18) + intensity * 0.4,
          0,
          1,
        );
        nodeColors[i * 3] = tint.r * alpha;
        nodeColors[i * 3 + 1] = tint.g * alpha;
        nodeColors[i * 3 + 2] = tint.b * alpha;
      }
      nodeGeometry.attributes.aColor.needsUpdate = true;

      // Active pulse edges from the pooled buffer.
      let activeEdges = 0;
      let visiblePulses = 0;
      if (pulseEnabled && !reducedMotion) {
        for (let i = 0; i < nodeCount; i += 1) {
          if (nodePulse[i] > 0.04) {
            const p = wireVertices[i];
            pulsePositions[visiblePulses * 3] = p[0];
            pulsePositions[visiblePulses * 3 + 1] = p[1];
            pulsePositions[visiblePulses * 3 + 2] = p[2];
            visiblePulses += 1;
          }
        }
        for (let e = 0; e < allEdges.length && activeEdges < PULSE_EDGE_POOL; e += 1) {
          const [a, b] = allEdges[e];
          const intensity = Math.max(nodePulse[a], nodePulse[b]);
          if (intensity < 0.045) continue;
          const pa = wireVertices[a];
          const pb = wireVertices[b];
          const offset = activeEdges * 6;
          pulseEdgePositions[offset] = pa[0];
          pulseEdgePositions[offset + 1] = pa[1];
          pulseEdgePositions[offset + 2] = pa[2];
          pulseEdgePositions[offset + 3] = pb[0];
          pulseEdgePositions[offset + 4] = pb[1];
          pulseEdgePositions[offset + 5] = pb[2];
          const c = Math.min(1, intensity * 0.72);
          pulseEdgeColors[offset] = pulseTint.r * c;
          pulseEdgeColors[offset + 1] = pulseTint.g * c;
          pulseEdgeColors[offset + 2] = pulseTint.b * c;
          pulseEdgeColors[offset + 3] = pulseTint.r * c;
          pulseEdgeColors[offset + 4] = pulseTint.g * c;
          pulseEdgeColors[offset + 5] = pulseTint.b * c;
          activeEdges += 1;
        }
        pulseGeometry.setDrawRange(0, visiblePulses);
        pulseGeometry.attributes.position.needsUpdate = true;
        pulseEdgeGeometry.setDrawRange(0, activeEdges * 2);
        pulseEdgeGeometry.attributes.position.needsUpdate = true;
        pulseEdgeGeometry.attributes.color.needsUpdate = true;

        const cycle = Math.floor(elapsed / Math.max(0.8, pulseInterval));
        if (cycle !== lastBoltCycle) {
          rebuildLightning(cycle);
          lastBoltCycle = cycle;
        }
        const flashPhase = (elapsed % Math.max(0.8, pulseInterval)) / Math.max(0.8, pulseInterval);
        const flash = Math.max(0, 1 - flashPhase * 3.2);
        boltMaterial.opacity = flash * (0.55 + pulseBrightness * 0.45);
      } else {
        pulseGeometry.setDrawRange(0, 0);
        pulseEdgeGeometry.setDrawRange(0, 0);
        boltMaterial.opacity = 0;
      }

      stars.rotation.y = elapsed * 0.008;
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(render);

    return () => {
      running = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      intersectionObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      [
        surfaceGeometry,
        glowGeometry,
        hazeGeometry,
        fibreGeometry,
        nodeGeometry,
        starGeometry,
        pulseGeometry,
        pulseEdgeGeometry,
        boltGeometry,
      ].forEach((geometry) => geometry.dispose());
      [
        surfaceMaterial,
        glowMaterial,
        hazeMaterial,
        fibreMaterial,
        nodeMaterial,
        stars.material,
        pulseMaterial,
        pulseEdgeMaterial,
        boltMaterial,
      ].forEach((material) => material.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [
    brainScale, backgroundColor, particleColor, meshColor, pulseColor, nodeBrightness,
    nodeSize, lineBrightness, lineWidth, meshOpacity, edgeGlow, connectionDensity,
    dissolveAmount, dissolveCenter, dissolveWidth, densifyAmount, enterAnimEnabled,
    enterAnimDuration, autoRotation, autoRotationSpeed, pulseEnabled, pulseSpeed,
    pulseInterval, pulseBrightness, pointJitter, hoverRadius, hoverStrength,
    dragSensitivity, dragInertia, snapBackEnabled, backgroundParticleCount,
  ]);

  return <div ref={hostRef} className={`radar-neural-3d ${className}`} data-radar-neural-renderer="threejs" />;
}
