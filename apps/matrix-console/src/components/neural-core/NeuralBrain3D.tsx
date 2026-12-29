import { useEffect, useId, useRef } from 'react';
import * as THREE from 'three';
import {
  brainMeshVertices,
  brainMeshFaces,
  brainWireVertices,
  brainWireFaces,
} from './brainData.js';

type Point3 = [number, number, number];
type Face3 = [number, number, number];

type NeuralModuleNode = { id: string; label: string; description?: string; anchor?: { x: number; y: number } };

type NeuralBrain3DProps = {
  moduleNodes?: NeuralModuleNode[];
  activeModuleId?: string | null;
  onModuleSelect?: (id: string) => void;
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
  /** Lecture-style focus zoom toward a module anchor (percent of viewport). */
  zoomTarget?: { x: number; y: number } | null;
  zoomActive?: boolean;
  onZoomComplete?: () => void;
  onBackgroundClick?: () => void;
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
const EDGE_GLOW_BUCKETS = 40;
const EDGE_GLOW_PERCENTILE = 0.94;
const ZOOM_FACTOR = 0.42;
const ZOOM_DURATION_MS = 900;
const PULSE_EDGE_POOL = 6000;
const EMPTY_MODULE_NODES: NeuralModuleNode[] = [];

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

/** Map semantic module coordinates to unique, real camera-facing wire vertices. */
function chooseModuleAnchorIndices(vertices: Point3[], extent: number, nodes: NeuralModuleNode[]) {
  const all = vertices.map((point, index) => ({ index, x: point[0], y: point[1], z: point[2] }));
  const front = all.filter((point) => point.z >= extent * 0.04);
  const candidates = front.length >= nodes.length ? front : all;
  if (!candidates.length) return [] as number[];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  candidates.forEach((point) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  });
  const chosen = new Set<number>();
  return nodes.map((node, nodeIndex) => {
    if (node.anchor) {
      const targetX = minX + (clamp(node.anchor.x, 0, 100) / 100) * (maxX - minX);
      const targetY = maxY - (clamp(node.anchor.y, 0, 100) / 100) * (maxY - minY);
      let best = -1;
      let bestDistance = Infinity;
      candidates.forEach((candidate) => {
        if (chosen.has(candidate.index)) return;
        const distance = Math.pow(candidate.x - targetX, 2) + Math.pow(candidate.y - targetY, 2);
        if (distance < bestDistance) { bestDistance = distance; best = candidate.index; }
      });
      if (best >= 0) { chosen.add(best); return best; }
    }

    // Fallback remains deterministic if the registry omits a coordinate.
    let best = candidates.find((candidate) => !chosen.has(candidate.index)) || candidates[0];
    let bestDistance = -1;
    candidates.forEach((candidate) => {
      if (chosen.has(candidate.index)) return;
      let nearest = Infinity;
      chosen.forEach((selectedIndex) => {
        const selected = vertices[selectedIndex];
        nearest = Math.min(nearest, Math.hypot(candidate.x - selected[0], candidate.y - selected[1]));
      });
      const score = chosen.size ? nearest : candidate.y;
      if (score > bestDistance) { bestDistance = score; best = candidate; }
    });
    chosen.add(best.index);
    return best.index;
  });
}

/** Parse a hex colour into raw sRGB 0..1 components (shader output is not colour-managed). */
function parseHex(color: string): [number, number, number] {
  const c = color.trim();
  if (/^#([0-9a-f]{3})$/i.test(c)) {
    return [
      parseInt(c[1] + c[1], 16) / 255,
      parseInt(c[2] + c[2], 16) / 255,
      parseInt(c[3] + c[3], 16) / 255,
    ];
  }
  if (/^#([0-9a-f]{6})$/i.test(c)) {
    return [
      parseInt(c.slice(1, 3), 16) / 255,
      parseInt(c.slice(3, 5), 16) / 255,
      parseInt(c.slice(5, 7), 16) / 255,
    ];
  }
  return [0.85, 0.87, 0.91];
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

/**
 * Shared vertex motion: the original canvas point jitter, dissolve scatter and
 * hover displacement, applied identically to fibres and nodes so they stay
 * physically connected while the network breathes.
 */
const MOTION_CHUNK = `
attribute vec3 aJitterDir;
attribute vec2 aScatterDir;
attribute float aScatterMag;
attribute float aPhase;
attribute float aDissolveNorm;
uniform float uTime;
uniform float uDissolveCenter;
uniform float uDissolveWidth;
uniform float uDissolveAmount;
uniform float uPointJitter;
uniform float uExtent;
uniform vec3 uHoverPoint;
uniform float uHoverRadius;
uniform float uHoverStrength;
vec3 neuralMotion(vec3 position) {
  float j = uPointJitter * 0.015 * uExtent * sin(uTime * 1.1 + aPhase);
  float dissolveT = smoothstep(
    uDissolveCenter - uDissolveWidth * 0.5,
    uDissolveCenter + uDissolveWidth * 0.5,
    aDissolveNorm
  );
  float scatterAmt = dissolveT * uDissolveAmount * aScatterMag * uExtent * 0.35;
  vec3 p = position + aJitterDir * j + vec3(aScatterDir.x, aScatterDir.y, 0.0) * scatterAmt;
  vec3 toHover = p - uHoverPoint;
  float hd = length(toHover);
  float hf = (1.0 - smoothstep(0.0, uHoverRadius, hd)) * uHoverStrength;
  p += normalize(toHover + vec3(1e-5)) * hf;
  return p;
}
`;

const EDGE_VERTEX = `
attribute vec3 aColor;
attribute float aAlpha;
${MOTION_CHUNK}
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 p = neuralMotion(position);
  vColor = aColor;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const EDGE_FRAGMENT = `
varying vec3 vColor;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(vColor, vAlpha);
}
`;

const NODE_VERTEX = `
attribute vec3 aColor;
attribute float aAlpha;
attribute float aSize;
uniform float uPixelRatio;
${MOTION_CHUNK}
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 p = neuralMotion(position);
  vColor = aColor;
  vAlpha = aAlpha;
  gl_PointSize = aSize * uPixelRatio;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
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

/** Screen-space drifting background particles, matching the original canvas. */
const PARTICLE_VERTEX = `
attribute float aSize;
attribute float aAlpha;
uniform float uPixelRatio;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  gl_PointSize = aSize * uPixelRatio;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const PARTICLE_FRAGMENT = `
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(1.0, 1.0, 1.0, a * vAlpha);
}
`;

/**
 * RADARMatrix 3D neural brain.
 *
 * A faithful Three.js port of the original RADARSite NeuralBrainCore.js canvas
 * view: the same wireframe topology, node size tiers, depth/rim alpha model,
 * dissolve sweep, graph-propagated impulses, translucent mesh haze and drifting
 * background particles. The canvas is rendered in 3D so the same view can be
 * orbited, and a click eases the camera into the network for navigation.
 */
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
  moduleNodes = EMPTY_MODULE_NODES,
  activeModuleId = null,
  onModuleSelect,
  zoomTarget = null,
  zoomActive = false,
  onZoomComplete,
  onBackgroundClick,
}: NeuralBrain3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const labelCurveRef = useRef<SVGPathElement>(null);
  const curveId = useId().replace(/:/g, '');
  const labelTitleRef = useRef<SVGTextPathElement>(null);
  const labelDescriptionRef = useRef<HTMLParagraphElement>(null);
  const zoomActiveRef = useRef(false);
  const zoomTargetRef = useRef<{ x: number; y: number } | null>(null);
  const onZoomCompleteRef = useRef<(() => void) | undefined>(undefined);
  const onBackgroundClickRef = useRef<(() => void) | undefined>(undefined);
  const onModuleSelectRef = useRef<((id: string) => void) | undefined>(undefined);
  const activeModuleIdRef = useRef<string | null>(null);

  useEffect(() => {
    zoomActiveRef.current = zoomActive;
    zoomTargetRef.current = zoomTarget;
    onZoomCompleteRef.current = onZoomComplete;
    onBackgroundClickRef.current = onBackgroundClick;
    onModuleSelectRef.current = onModuleSelect;
    activeModuleIdRef.current = activeModuleId;
  }, [zoomActive, zoomTarget, onZoomComplete, onBackgroundClick, onModuleSelect, activeModuleId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: any;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: false,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      host.dataset.renderer = 'unavailable';
      return;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
    renderer.setClearColor(new THREE.Color(backgroundColor), 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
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
    const edges = uniqueEdges(wireFaces);
    const edgeCount = edges.length;

    let extent = 0;
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      extent = Math.max(extent, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    }
    extent = Math.max(1e-4, extent);

    const moduleMarkerGroup = new THREE.Group();
    moduleMarkerGroup.name = 'RADARMatrix brain-molecule navigation';
    root.add(moduleMarkerGroup);
    const moduleAnchorIndices = chooseModuleAnchorIndices(wireVertices, extent, moduleNodes);
    const markerHitGeometry = new THREE.SphereGeometry(extent * 0.09, 10, 8);
    const markerHaloGeometry = new THREE.SphereGeometry(extent * 0.038, 12, 10);
    const markerCoreGeometry = new THREE.SphereGeometry(extent * 0.012, 14, 12);
    const markerRingGeometry = new THREE.TorusGeometry(extent * 0.026, extent * 0.0035, 7, 28);
    const markerHitMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
    const moduleMarkerHitTargets: any[] = [];
    const moduleMarkerEntries: { id: string; label: string; description: string; vertexIndex: number; group: any; ring: any; ringMaterial: any; haloMaterial: any; coreMaterial: any; phase: number; hitTarget: any }[] = [];
    moduleNodes.slice(0, moduleAnchorIndices.length).forEach((item, index) => {
      const vertexIndex = moduleAnchorIndices[index];
      const point = wireVertices[vertexIndex];
      const group = new THREE.Group();
      group.name = `RADARMatrix module node: ${item.label}`;
      group.position.set(point[0], point[1], point[2]);
      const hitTarget = new THREE.Mesh(markerHitGeometry, markerHitMaterial);
      hitTarget.userData.moduleId = item.id;
      hitTarget.userData.moduleLabel = item.label;
      group.add(hitTarget);
      const haloMaterial = new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const ringMaterial = new THREE.MeshBasicMaterial({ color: 0xe8f4ff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const coreMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false, toneMapped: false });
      const halo = new THREE.Mesh(markerHaloGeometry, haloMaterial);
      const ring = new THREE.Mesh(markerRingGeometry, ringMaterial);
      const core = new THREE.Mesh(markerCoreGeometry, coreMaterial);
      hitTarget.renderOrder = 7; halo.renderOrder = 8; ring.renderOrder = 9; core.renderOrder = 10;
      group.add(halo, ring, core);
      moduleMarkerGroup.add(group);
      moduleMarkerHitTargets.push(hitTarget);
      moduleMarkerEntries.push({ id: item.id, label: item.label, description: item.description || 'Open this RADARMatrix module.', vertexIndex, group, ring, ringMaterial, haloMaterial, coreMaterial, phase: index * 0.83, hitTarget });
    });

    const adjacency: number[][] = Array.from({ length: nodeCount }, () => []);
    for (let e = 0; e < edgeCount; e += 1) {
      const [a, b] = edges[e];
      adjacency[a].push(b);
      adjacency[b].push(a);
    }

    // ---- Per-node static data (identical to the original canvas) ----------------
    const dissolveRaw = new Float32Array(nodeCount);
    let dissolveMin = Infinity;
    let dissolveMax = -Infinity;
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      const v = p[0] * DISSOLVE_DIR_X + p[1] * DISSOLVE_DIR_Y + p[2] * DISSOLVE_DIR_Z;
      dissolveRaw[i] = v;
      if (v < dissolveMin) dissolveMin = v;
      if (v > dissolveMax) dissolveMax = v;
    }
    const dissolveNorm = new Float32Array(nodeCount);
    const dissolveRange = Math.max(1e-4, dissolveMax - dissolveMin);
    for (let i = 0; i < nodeCount; i += 1) {
      dissolveNorm[i] = (dissolveRaw[i] - dissolveMin) / dissolveRange;
    }

    const jitterPhase = new Float32Array(nodeCount);
    const jitterDir = new Float32Array(nodeCount * 3);
    const scatterDir = new Float32Array(nodeCount * 2);
    const scatterMag = new Float32Array(nodeCount);
    const nodeSizeMult = new Float32Array(nodeCount);
    for (let i = 0; i < nodeCount; i += 1) {
      jitterPhase[i] = hash01(7000 + i) * Math.PI * 2;
      jitterDir[i * 3] = hash01(8000 + i) * 2 - 1;
      jitterDir[i * 3 + 1] = hash01(9000 + i) * 2 - 1;
      jitterDir[i * 3 + 2] = hash01(10000 + i) * 2 - 1;
      const ang = hash01(40000 + i * 7) * Math.PI * 2;
      scatterDir[i * 2] = Math.cos(ang);
      scatterDir[i * 2 + 1] = Math.sin(ang);
      scatterMag[i] = hash01(41000 + i * 11);
      nodeSizeMult[i] = pickSizeTier(hash01(6000 + i));
    }

    // ---- Translucent mesh haze (the "transparent interface in between") ---------
    const hazeGeometry = toGeometry(meshVertices, meshFaces);
    const hazeMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(meshColor),
      transparent: true,
      opacity: clamp(meshOpacity, 0, 1),
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const haze = new THREE.Mesh(hazeGeometry, hazeMaterial);
    haze.renderOrder = 0;
    root.add(haze);

    // ---- Shared motion uniforms -------------------------------------------------
    const motionUniforms = {
      uTime: { value: 0 },
      uDissolveCenter: { value: dissolveCenter },
      uDissolveWidth: { value: dissolveWidth },
      uDissolveAmount: { value: dissolveAmount },
      uPointJitter: { value: pointJitter },
      uExtent: { value: extent },
      uHoverPoint: { value: new THREE.Vector3(999, 999, 999) },
      uHoverRadius: { value: 0.18 },
      uHoverStrength: { value: 0 },
    };

    // ---- Neural fibres: the original wireframe edges ----------------------------
    const edgePositions = new Float32Array(edgeCount * 6);
    const edgeColors = new Float32Array(edgeCount * 6);
    const edgeAlphas = new Float32Array(edgeCount * 2);
    const edgeJitterDir = new Float32Array(edgeCount * 6);
    const edgeScatterDir = new Float32Array(edgeCount * 4);
    const edgeScatterMag = new Float32Array(edgeCount * 2);
    const edgePhase = new Float32Array(edgeCount * 2);
    const edgeDissolveNorm = new Float32Array(edgeCount * 2);
    for (let e = 0; e < edgeCount; e += 1) {
      const [a, b] = edges[e];
      const pa = wireVertices[a];
      const pb = wireVertices[b];
      edgePositions[e * 6] = pa[0];
      edgePositions[e * 6 + 1] = pa[1];
      edgePositions[e * 6 + 2] = pa[2];
      edgePositions[e * 6 + 3] = pb[0];
      edgePositions[e * 6 + 4] = pb[1];
      edgePositions[e * 6 + 5] = pb[2];
      for (let s = 0; s < 2; s += 1) {
        const node = s === 0 ? a : b;
        const vi = e * 2 + s;
        edgeJitterDir[vi * 3] = jitterDir[node * 3];
        edgeJitterDir[vi * 3 + 1] = jitterDir[node * 3 + 1];
        edgeJitterDir[vi * 3 + 2] = jitterDir[node * 3 + 2];
        edgeScatterDir[vi * 2] = scatterDir[node * 2];
        edgeScatterDir[vi * 2 + 1] = scatterDir[node * 2 + 1];
        edgeScatterMag[vi] = scatterMag[node];
        edgePhase[vi] = jitterPhase[node];
        edgeDissolveNorm[vi] = dissolveNorm[node];
      }
    }
    const edgeGeometry = new THREE.BufferGeometry();
    edgeGeometry.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3));
    edgeGeometry.setAttribute('aColor', new THREE.BufferAttribute(edgeColors, 3).setUsage(THREE.DynamicDrawUsage));
    edgeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(edgeAlphas, 1).setUsage(THREE.DynamicDrawUsage));
    edgeGeometry.setAttribute('aJitterDir', new THREE.BufferAttribute(edgeJitterDir, 3));
    edgeGeometry.setAttribute('aScatterDir', new THREE.BufferAttribute(edgeScatterDir, 2));
    edgeGeometry.setAttribute('aScatterMag', new THREE.BufferAttribute(edgeScatterMag, 1));
    edgeGeometry.setAttribute('aPhase', new THREE.BufferAttribute(edgePhase, 1));
    edgeGeometry.setAttribute('aDissolveNorm', new THREE.BufferAttribute(edgeDissolveNorm, 1));
    edgeGeometry.computeBoundingSphere();

    const edgeMaterial = new THREE.ShaderMaterial({
      uniforms: motionUniforms,
      vertexShader: EDGE_VERTEX,
      fragmentShader: EDGE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const fibres = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    fibres.frustumCulled = false;
    fibres.renderOrder = 1;
    root.add(fibres);

    // ---- Neural nodes -----------------------------------------------------------
    const nodePositions = new Float32Array(nodeCount * 3);
    const nodeColors = new Float32Array(nodeCount * 3);
    const nodeAlphas = new Float32Array(nodeCount);
    const nodeSizes = new Float32Array(nodeCount);
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      nodePositions[i * 3] = p[0];
      nodePositions[i * 3 + 1] = p[1];
      nodePositions[i * 3 + 2] = p[2];
      nodeSizes[i] = nodeSizeMult[i];
    }
    const nodeGeometry = new THREE.BufferGeometry();
    nodeGeometry.setAttribute('position', new THREE.BufferAttribute(nodePositions, 3));
    nodeGeometry.setAttribute('aColor', new THREE.BufferAttribute(nodeColors, 3).setUsage(THREE.DynamicDrawUsage));
    nodeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(nodeAlphas, 1).setUsage(THREE.DynamicDrawUsage));
    nodeGeometry.setAttribute('aSize', new THREE.BufferAttribute(nodeSizes, 1).setUsage(THREE.DynamicDrawUsage));
    nodeGeometry.setAttribute('aJitterDir', new THREE.BufferAttribute(jitterDir, 3));
    nodeGeometry.setAttribute('aScatterDir', new THREE.BufferAttribute(scatterDir, 2));
    nodeGeometry.setAttribute('aScatterMag', new THREE.BufferAttribute(scatterMag, 1));
    nodeGeometry.setAttribute('aPhase', new THREE.BufferAttribute(jitterPhase, 1));
    nodeGeometry.setAttribute('aDissolveNorm', new THREE.BufferAttribute(dissolveNorm, 1));
    nodeGeometry.computeBoundingSphere();

    const nodeUniforms = {
      ...motionUniforms,
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
    };
    const nodeMaterial = new THREE.ShaderMaterial({
      uniforms: nodeUniforms,
      vertexShader: NODE_VERTEX,
      fragmentShader: NODE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const nodes = new THREE.Points(nodeGeometry, nodeMaterial);
    nodes.frustumCulled = false;
    nodes.renderOrder = 2;
    root.add(nodes);

    // ---- Electrical network: graph-propagated impulses --------------------------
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

    const pulseEdgePositions = new Float32Array(PULSE_EDGE_POOL * 6);
    const pulseEdgeColors = new Float32Array(PULSE_EDGE_POOL * 6);
    const pulseEdgeAlphas = new Float32Array(PULSE_EDGE_POOL * 2);
    const pulseEdgeJitterDir = new Float32Array(PULSE_EDGE_POOL * 6);
    const pulseEdgeScatterDir = new Float32Array(PULSE_EDGE_POOL * 4);
    const pulseEdgeScatterMag = new Float32Array(PULSE_EDGE_POOL * 2);
    const pulseEdgePhase = new Float32Array(PULSE_EDGE_POOL * 2);
    const pulseEdgeDissolveNorm = new Float32Array(PULSE_EDGE_POOL * 2);
    const pulseEdgeGeometry = new THREE.BufferGeometry();
    pulseEdgeGeometry.setAttribute('position', new THREE.BufferAttribute(pulseEdgePositions, 3).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aColor', new THREE.BufferAttribute(pulseEdgeColors, 3).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(pulseEdgeAlphas, 1).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aJitterDir', new THREE.BufferAttribute(pulseEdgeJitterDir, 3).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aScatterDir', new THREE.BufferAttribute(pulseEdgeScatterDir, 2).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aScatterMag', new THREE.BufferAttribute(pulseEdgeScatterMag, 1).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aPhase', new THREE.BufferAttribute(pulseEdgePhase, 1).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('aDissolveNorm', new THREE.BufferAttribute(pulseEdgeDissolveNorm, 1).setUsage(THREE.DynamicDrawUsage));
    const pulseEdgeMaterial = new THREE.ShaderMaterial({
      uniforms: motionUniforms,
      vertexShader: EDGE_VERTEX,
      fragmentShader: EDGE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pulseEdges = new THREE.LineSegments(pulseEdgeGeometry, pulseEdgeMaterial);
    pulseEdges.frustumCulled = false;
    pulseEdges.renderOrder = 3;
    root.add(pulseEdges);

    const pulsePositions = new Float32Array(nodeCount * 3);
    const pulseColors = new Float32Array(nodeCount * 3);
    const pulseAlphas = new Float32Array(nodeCount);
    const pulseSizes = new Float32Array(nodeCount);
    const pulseJitterDir = new Float32Array(nodeCount * 3);
    const pulseScatterDir = new Float32Array(nodeCount * 2);
    const pulseScatterMag = new Float32Array(nodeCount);
    const pulsePhase = new Float32Array(nodeCount);
    const pulseDissolveNorm = new Float32Array(nodeCount);
    for (let i = 0; i < nodeCount; i += 1) {
      const p = wireVertices[i];
      pulsePositions[i * 3] = p[0];
      pulsePositions[i * 3 + 1] = p[1];
      pulsePositions[i * 3 + 2] = p[2];
      pulseJitterDir[i * 3] = jitterDir[i * 3];
      pulseJitterDir[i * 3 + 1] = jitterDir[i * 3 + 1];
      pulseJitterDir[i * 3 + 2] = jitterDir[i * 3 + 2];
      pulseScatterDir[i * 2] = scatterDir[i * 2];
      pulseScatterDir[i * 2 + 1] = scatterDir[i * 2 + 1];
      pulseScatterMag[i] = scatterMag[i];
      pulsePhase[i] = jitterPhase[i];
      pulseDissolveNorm[i] = dissolveNorm[i];
    }
    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute('position', new THREE.BufferAttribute(pulsePositions, 3).setUsage(THREE.DynamicDrawUsage));
    pulseGeometry.setAttribute('aColor', new THREE.BufferAttribute(pulseColors, 3).setUsage(THREE.DynamicDrawUsage));
    pulseGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(pulseAlphas, 1).setUsage(THREE.DynamicDrawUsage));
    pulseGeometry.setAttribute('aSize', new THREE.BufferAttribute(pulseSizes, 1).setUsage(THREE.DynamicDrawUsage));
    pulseGeometry.setAttribute('aJitterDir', new THREE.BufferAttribute(pulseJitterDir, 3));
    pulseGeometry.setAttribute('aScatterDir', new THREE.BufferAttribute(pulseScatterDir, 2));
    pulseGeometry.setAttribute('aScatterMag', new THREE.BufferAttribute(pulseScatterMag, 1));
    pulseGeometry.setAttribute('aPhase', new THREE.BufferAttribute(pulsePhase, 1));
    pulseGeometry.setAttribute('aDissolveNorm', new THREE.BufferAttribute(pulseDissolveNorm, 1));
    const pulseNodeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        ...motionUniforms,
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
      },
      vertexShader: NODE_VERTEX,
      fragmentShader: NODE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pulseNodes = new THREE.Points(pulseGeometry, pulseNodeMaterial);
    pulseNodes.frustumCulled = false;
    pulseNodes.renderOrder = 4;
    root.add(pulseNodes);

    // ---- Flowing background particles (screen-space, as in the canvas) ---------
    const particleCount = Math.max(0, Math.min(120, Math.floor(backgroundParticleCount)));
    const starPositions = new Float32Array(particleCount * 3);
    const starSizes = new Float32Array(particleCount);
    const starAlphas = new Float32Array(particleCount);
    const starSeed = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i += 1) {
      starSeed[i * 3] = hash01(13000 + i * 13);
      starSeed[i * 3 + 1] = hash01(14000 + i * 29);
      starSeed[i * 3 + 2] = 0.02 + hash01(17000 + i * 19) * 0.06;
      const size = 0.5 + hash01(16000 + i * 7) * 1.6;
      starSizes[i] = size * 2;
      starAlphas[i] = 0.12 + hash01(15000 + i * 17) * 0.16;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3).setUsage(THREE.DynamicDrawUsage));
    starGeometry.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
    starGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(starAlphas, 1));
    const starMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
      },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const stars = new THREE.Points(starGeometry, starMaterial);
    stars.frustumCulled = false;
    stars.renderOrder = -1;
    scene.add(stars);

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
    raycaster.params.Points.threshold = 0.03;
    const hoverMouse = new THREE.Vector2(-10, -10);
    const hoverPoint = new THREE.Vector3(999, 999, 999);
    let hoveredNode = -1;
    const clock = new THREE.Clock();
    let frame = 0;
    let running = true;
    let visible = true;

    // Click-to-zoom: the same view, eased closer, then navigable by dragging.
    let zoomed = false;
    let zoomT = 0;
    let zoomFrom = 0;
    let zoomTo = 0;
    let zoomStart = 0;
    let zoomFocusPrev = false;
    let zoomFocusDone = false;
    let baseDistance = 7;
    let worldScale = 1;
    let camDistance = 1;
    let viewWidth = 1;
    let viewHeight = 1;
    // Focus pan: the camera keeps its position on the z-axis and glides its
    // look-at target toward the active module marker, so the selected region
    // sits centre-stage before the full zoom engages. Lerping the target (not
    // the position) keeps the framing exact at any aspect ratio.
    const focusLookAt = new THREE.Vector3();
    const focusLookTarget = new THREE.Vector3();
    const probeVec = new THREE.Vector3();

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      viewWidth = width;
      viewHeight = height;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      const aspect = width / height;
      const halfFov = (camera.fov * Math.PI) / 360;
      // Match the original canvas framing: the brain spans ~69% of the short edge.
      const halfHeight = brainScale * 0.73 * Math.max(1, 1 / Math.max(0.3, aspect));
      baseDistance = halfHeight / Math.tan(halfFov);
      camera.position.z = baseDistance * (1 - (1 - ZOOM_FACTOR) * zoomT);
      camera.updateProjectionMatrix();
      worldScale = (Math.min(width, height) * 0.6 * brainScale) / (2 * extent);
      camDistance = 3.5 * worldScale;
      motionUniforms.uHoverRadius.value = hoverRadius / worldScale;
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
      const rect = renderer.domElement.getBoundingClientRect();
      hoverMouse.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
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
      if (!pointer.moved) {
        // Module dots are 3D objects anchored to real brain-wire vertices.
        raycaster.setFromCamera(hoverMouse, camera);
        const markerHit = raycaster.intersectObjects(moduleMarkerHitTargets, false)[0];
        const selectedMarker = markerHit ? moduleMarkerEntries.find((entry) => entry.hitTarget === markerHit.object) : undefined;
        if (selectedMarker) {
          onModuleSelectRef.current?.(selectedMarker.id);
          triggerImpulse(selectedMarker.vertexIndex, performance.now());
        } else {
          zoomed = !zoomed;
          zoomFrom = zoomT;
          zoomTo = zoomed ? 1 : 0;
          zoomStart = performance.now();
          host.dataset.zoomed = zoomed ? 'true' : 'false';
          if (hoveredNode >= 0) triggerImpulse(hoveredNode, performance.now());
          else onBackgroundClickRef.current?.();
        }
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
      zoomed = false;
      zoomFrom = zoomT;
      zoomTo = 0;
      zoomStart = performance.now();
      host.dataset.zoomed = 'false';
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
    const baseColour = parseHex(particleColor);
    const pulseColour = parseHex(pulseColor);
    const rotX = new Float32Array(nodeCount);
    const rotY = new Float32Array(nodeCount);
    const rotZ = new Float32Array(nodeCount);
    const depthNorm = new Float32Array(nodeCount);
    const edgeFactor = new Float32Array(nodeCount);
    const dissolveFade = new Float32Array(nodeCount);
    const densifyBoost = new Float32Array(nodeCount);
    const pointDist = new Float32Array(nodeCount);
    const pointBucket = new Int32Array(nodeCount);
    const bucketDists: number[][] = Array.from({ length: EDGE_GLOW_BUCKETS }, () => []);
    const bucketMax = new Float32Array(EDGE_GLOW_BUCKETS);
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
      motionUniforms.uDissolveCenter.value = effectiveDissolveCenter;
      motionUniforms.uTime.value = elapsed;

      // Lecture-style focus zoom: a second click eases the camera into the
      // selected region, then hands control to the portal.
      const focusActive = zoomActiveRef.current;
      if (focusActive && !zoomFocusPrev) {
        zoomFocusDone = false;
        zoomFrom = zoomT;
        zoomTo = 1;
        zoomStart = now;
        host.dataset.zoomed = 'true';
      }
      if (!focusActive && zoomFocusPrev) {
        zoomFrom = zoomT;
        zoomTo = zoomed ? 1 : 0;
        zoomStart = now;
      }
      zoomFocusPrev = focusActive;

      // Zoom easing.
      if (zoomT !== zoomTo) {
        const t = clamp((now - zoomStart) / ZOOM_DURATION_MS, 0, 1);
        zoomT = zoomFrom + (zoomTo - zoomFrom) * easeInOutCubic(t);
        if (t >= 1) zoomT = zoomTo;
      }
      camera.position.z = Math.max(baseDistance * 0.32, baseDistance * (1 - (1 - ZOOM_FACTOR) * zoomT));
      const zoomScale = baseDistance / camera.position.z;

      // Focus pan: glide the look-at target toward the active module marker so
      // the selected region sits centre-stage. With no active marker the target
      // returns to the brain centre. lookAt centring is exact at any aspect
      // ratio, so the camera never overshoots the pressed electrode.
      const activeEntry = moduleMarkerEntries.find((m) => m.id === activeModuleIdRef.current);
      if (activeEntry) {
        activeEntry.group.getWorldPosition(focusLookTarget);
      } else {
        focusLookTarget.set(0, 0, 0);
      }
      focusLookAt.lerp(focusLookTarget, 1 - Math.pow(0.002, delta));
      camera.position.x = 0;
      camera.position.y = 0;
      camera.lookAt(focusLookAt);
      camera.updateMatrixWorld(true);

      // HTML label beside the active electrode, matching the reference design.
      const labelEl = labelRef.current;
      if (labelEl) {
        if (activeEntry) {
          activeEntry.group.getWorldPosition(probeVec);
          probeVec.project(camera);
          const sx = (probeVec.x * 0.5 + 0.5) * viewWidth;
          const sy = (-probeVec.y * 0.5 + 0.5) * viewHeight;
          const titleEl = labelTitleRef.current;
          const descriptionEl = labelDescriptionRef.current;
          // Align the title curve with the selected vertex's local fibre tangent.
          const neighbours = adjacency[activeEntry.vertexIndex] || [];
          if (neighbours.length >= 2 && labelCurveRef.current) {
            const projected = neighbours.map((index) => {
              const point = wireVertices[index];
              const world = root.localToWorld(new THREE.Vector3(point[0], point[1], point[2]));
              world.project(camera);
              return { x: (world.x * 0.5 + 0.5) * viewWidth, y: (-world.y * 0.5 + 0.5) * viewHeight };
            });
            projected.sort((left, right) => left.x - right.x);
            const left = projected[0];
            const right = projected[projected.length - 1];
            const dx = Math.max(1, right.x - left.x);
            const slope = clamp((right.y - left.y) / dx, -0.32, 0.32);
            const y1 = clamp(22 - slope * 102, 5, 39);
            const y2 = clamp(22 + slope * 102, 5, 39);
            const controlY = clamp(44 - (y1 + y2) * 0.5, 3, 41);
            labelCurveRef.current.setAttribute('d', 'M 8 ' + y1.toFixed(1) + ' Q 110 ' + controlY.toFixed(1) + ' 212 ' + y2.toFixed(1));
          }
          if (titleEl && titleEl.textContent !== activeEntry.label.toUpperCase()) titleEl.textContent = activeEntry.label.toUpperCase();
          if (descriptionEl && descriptionEl.textContent !== activeEntry.description) descriptionEl.textContent = activeEntry.description;
          labelEl.style.display = 'block';
          labelEl.style.transform = `translate(${sx}px, ${sy}px) translate(16px, -50%)`;
        } else if (labelEl.style.display !== 'none') {
          labelEl.style.display = 'none';
        }
      }
      if (focusActive && !zoomFocusDone && zoomT === zoomTo) {
        zoomFocusDone = true;
        onZoomCompleteRef.current?.();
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
      for (const marker of moduleMarkerEntries) {
        const vertexIndex = marker.vertexIndex;
        const source = wireVertices[vertexIndex];
        // Match the exact point-jitter and dissolve motion used by the fibres
        // and molecule cloud so the marker remains physically planted on it.
        const jitter = pointJitter * 0.015 * extent * Math.sin(elapsed * 1.1 + jitterPhase[vertexIndex]);
        const dissolveT = smoothstep(
          effectiveDissolveCenter - dissolveWidth * 0.5,
          effectiveDissolveCenter + dissolveWidth * 0.5,
          dissolveNorm[vertexIndex],
        );
        const scatter = dissolveT * dissolveAmount * scatterMag[vertexIndex] * extent * 0.35;
        let markerX = source[0] + jitterDir[vertexIndex * 3] * jitter + scatterDir[vertexIndex * 2] * scatter;
        let markerY = source[1] + jitterDir[vertexIndex * 3 + 1] * jitter + scatterDir[vertexIndex * 2 + 1] * scatter;
        let markerZ = source[2] + jitterDir[vertexIndex * 3 + 2] * jitter;
        const hoverToX = markerX - motionUniforms.uHoverPoint.value.x;
        const hoverToY = markerY - motionUniforms.uHoverPoint.value.y;
        const hoverToZ = markerZ - motionUniforms.uHoverPoint.value.z;
        const hoverDistance = Math.hypot(hoverToX, hoverToY, hoverToZ);
        const hoverPush = (1 - smoothstep(0, motionUniforms.uHoverRadius.value, hoverDistance)) * motionUniforms.uHoverStrength.value;
        if (hoverDistance > 1e-5 && hoverPush > 0) {
          markerX += (hoverToX / hoverDistance) * hoverPush;
          markerY += (hoverToY / hoverDistance) * hoverPush;
          markerZ += (hoverToZ / hoverDistance) * hoverPush;
        }
        marker.group.position.set(markerX, markerY, markerZ);
        const active = marker.id === activeModuleIdRef.current;
        // Electrode blink: the core pulses like current firing through a
        // synapse while the ring emits a radar ping that expands and fades.
        const electrode = reducedMotion ? 0.5 : Math.sin(elapsed * 3.6 + marker.phase) * 0.5 + 0.5;
        const breathe = reducedMotion ? 1 : 1 + electrode * 0.28;
        marker.group.scale.setScalar(breathe * (active ? 1.35 : 1));
        const ping = reducedMotion ? 0 : (elapsed * 0.8 + marker.phase * 0.3) % 1;
        marker.ring.scale.setScalar(1 + ping * 0.9);
        marker.ringMaterial.opacity = (1 - ping) * (active ? 0.95 : 0.6);
        marker.haloMaterial.opacity = (active ? 0.5 : 0.16) + electrode * 0.22;
        marker.coreMaterial.color.set(active ? '#FFFFFF' : '#EAF6FF');
      }

      // Hover: raycast the real 3D point cloud, then deform locally in the shader.
      root.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      raycaster.setFromCamera(hoverMouse, camera);
      const moduleHit = raycaster.intersectObjects(moduleMarkerHitTargets, false)[0];
      if (!pointer.down) renderer.domElement.style.cursor = moduleHit ? 'pointer' : 'grab';
      renderer.domElement.title = moduleHit
        ? `Open ${moduleHit.object.userData.moduleLabel}`
        : 'Drag to rotate the neural brain';
      const hit = raycaster.intersectObject(nodes, false)[0];
      hoveredNode = hit?.index ?? -1;
      if (hoveredNode >= 0) {
        const p = wireVertices[hoveredNode];
        hoverPoint.set(p[0], p[1], p[2]);
        motionUniforms.uHoverPoint.value.copy(hoverPoint);
        motionUniforms.uHoverStrength.value = (hoverStrength * 8) / worldScale;
      } else {
        motionUniforms.uHoverStrength.value = 0;
      }

      // Rotate node positions on the CPU for depth/rim alpha (same model as canvas).
      const sx = Math.sin(pointer.yaw);
      const cx = Math.cos(pointer.yaw);
      const sp = Math.sin(pointer.pitch);
      const cp = Math.cos(pointer.pitch);
      let minDepth = Infinity;
      let maxDepth = -Infinity;
      for (let i = 0; i < nodeCount; i += 1) {
        const p = wireVertices[i];
        const x1 = p[0] * cx - p[2] * sx;
        const z1 = p[0] * sx + p[2] * cx;
        const y2 = p[1] * cp - z1 * sp;
        const z2 = p[1] * sp + z1 * cp;
        rotX[i] = x1;
        rotY[i] = y2;
        rotZ[i] = z2;
        if (z2 < minDepth) minDepth = z2;
        if (z2 > maxDepth) maxDepth = z2;
      }
      const depthRange = Math.max(1e-4, maxDepth - minDepth);
      for (let i = 0; i < nodeCount; i += 1) {
        depthNorm[i] = 1 - (rotZ[i] - minDepth) / depthRange;
      }

      // Rim glow: angular percentile buckets, identical to the original canvas.
      for (let b = 0; b < EDGE_GLOW_BUCKETS; b += 1) bucketDists[b].length = 0;
      const edgeBucketSize = (2 * Math.PI) / EDGE_GLOW_BUCKETS;
      for (let i = 0; i < nodeCount; i += 1) {
        const dx = rotX[i];
        const dy = rotY[i];
        const ang = Math.atan2(dy, dx);
        const dist = Math.sqrt(dx * dx + dy * dy);
        let b = Math.floor((ang + Math.PI) / edgeBucketSize);
        if (b >= EDGE_GLOW_BUCKETS) b = EDGE_GLOW_BUCKETS - 1;
        if (b < 0) b = 0;
        pointDist[i] = dist;
        pointBucket[i] = b;
        bucketDists[b].push(dist);
      }
      for (let b = 0; b < EDGE_GLOW_BUCKETS; b += 1) {
        const list = bucketDists[b];
        if (list.length === 0) {
          bucketMax[b] = 1;
          continue;
        }
        list.sort((a, c) => a - c);
        const idx = Math.min(list.length - 1, Math.floor(list.length * EDGE_GLOW_PERCENTILE));
        bucketMax[b] = Math.max(1e-4, list[idx]);
      }
      for (let i = 0; i < nodeCount; i += 1) {
        edgeFactor[i] = clamp(pointDist[i] / bucketMax[pointBucket[i]], 0, 1);
      }

      // Dissolve + densify (identical formulas to the original canvas).
      const denseEdge1 = effectiveDissolveCenter - dissolveWidth * 0.5;
      const denseEdge0 = denseEdge1 - dissolveWidth;
      for (let i = 0; i < nodeCount; i += 1) {
        const dissolveT = smoothstep(
          effectiveDissolveCenter - dissolveWidth * 0.5,
          effectiveDissolveCenter + dissolveWidth * 0.5,
          dissolveNorm[i],
        );
        dissolveFade[i] = dissolveT * dissolveAmount;
        const denseT = 1 - smoothstep(denseEdge0, denseEdge1, dissolveNorm[i]);
        densifyBoost[i] = 1 + densifyAmount * denseT;
      }

      // Electrical propagation over graph adjacency.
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

      // Node colours + sizes (original alpha/radius model, in CSS pixels).
      for (let i = 0; i < nodeCount; i += 1) {
        const d = depthNorm[i];
        const pulse = nodePulse[i];
        const fade = 1 - dissolveFade[i];
        const boost = densifyBoost[i];
        const alpha = clamp(
          (0.22 + d * 0.7) * nodeBrightness * (1 + edgeGlow * edgeFactor[i]) * fade * boost + pulse * 0.35,
          0,
          1,
        );
        const perspective = camDistance / (camDistance + rotZ[i] * worldScale * 0.3);
        const radius =
          nodeSize * nodeSizeMult[i] * (0.8 + d * 0.5) * (1 + (boost - 1) * 0.35) * perspective * zoomScale;
        const pn = clamp(pulse / 2.5, 0, 1);
        nodeColors[i * 3] = baseColour[0] + (pulseColour[0] - baseColour[0]) * pn;
        nodeColors[i * 3 + 1] = baseColour[1] + (pulseColour[1] - baseColour[1]) * pn;
        nodeColors[i * 3 + 2] = baseColour[2] + (pulseColour[2] - baseColour[2]) * pn;
        nodeAlphas[i] = alpha;
        nodeSizes[i] = radius * 2;
      }
      nodeGeometry.attributes.aColor.needsUpdate = true;
      nodeGeometry.attributes.aAlpha.needsUpdate = true;
      nodeGeometry.attributes.aSize.needsUpdate = true;

      // Edge colours + alphas, and the active pulse-edge pool.
      let activeEdges = 0;
      for (let e = 0; e < edgeCount; e += 1) {
        const [a, b] = edges[e];
        const dep = (depthNorm[a] + depthNorm[b]) * 0.5;
        const pulse = Math.max(nodePulse[a], nodePulse[b]);
        const ef = (edgeFactor[a] + edgeFactor[b]) * 0.5;
        const fade = 1 - (dissolveFade[a] + dissolveFade[b]) * 0.5;
        const boost = (densifyBoost[a] + densifyBoost[b]) * 0.5;
        const avgDissolve = (dissolveNorm[a] + dissolveNorm[b]) * 0.5;
        const dissolveT = smoothstep(
          effectiveDissolveCenter - dissolveWidth * 0.5,
          effectiveDissolveCenter + dissolveWidth * 0.5,
          avgDissolve,
        );
        const effectiveThreshold = connectionDensity * (1 - dissolveAmount * dissolveT);
        const visibleEdge = hash01(20000 + e * 3) <= effectiveThreshold;
        const alpha = visibleEdge
          ? clamp(
              (0.05 + dep * 0.32) * lineBrightness * (1 + edgeGlow * ef) * fade * boost + pulse * 0.35,
              0.02,
              0.9,
            )
          : 0;
        const pn = clamp(pulse / 2.5, 0, 1);
        const r = baseColour[0] + (pulseColour[0] - baseColour[0]) * pn;
        const g = baseColour[1] + (pulseColour[1] - baseColour[1]) * pn;
        const bl = baseColour[2] + (pulseColour[2] - baseColour[2]) * pn;
        const o = e * 6;
        edgeColors[o] = r;
        edgeColors[o + 1] = g;
        edgeColors[o + 2] = bl;
        edgeColors[o + 3] = r;
        edgeColors[o + 4] = g;
        edgeColors[o + 5] = bl;
        edgeAlphas[e * 2] = alpha;
        edgeAlphas[e * 2 + 1] = alpha;

        if (pulse > 0.04 && activeEdges < PULSE_EDGE_POOL) {
          const pa = wireVertices[a];
          const pb = wireVertices[b];
          const po = activeEdges * 6;
          pulseEdgePositions[po] = pa[0];
          pulseEdgePositions[po + 1] = pa[1];
          pulseEdgePositions[po + 2] = pa[2];
          pulseEdgePositions[po + 3] = pb[0];
          pulseEdgePositions[po + 4] = pb[1];
          pulseEdgePositions[po + 5] = pb[2];
          pulseEdgeColors[po] = pulseColour[0];
          pulseEdgeColors[po + 1] = pulseColour[1];
          pulseEdgeColors[po + 2] = pulseColour[2];
          pulseEdgeColors[po + 3] = pulseColour[0];
          pulseEdgeColors[po + 4] = pulseColour[1];
          pulseEdgeColors[po + 5] = pulseColour[2];
          for (let s = 0; s < 2; s += 1) {
            const node = s === 0 ? a : b;
            const vi = activeEdges * 2 + s;
            pulseEdgeJitterDir[vi * 3] = jitterDir[node * 3];
            pulseEdgeJitterDir[vi * 3 + 1] = jitterDir[node * 3 + 1];
            pulseEdgeJitterDir[vi * 3 + 2] = jitterDir[node * 3 + 2];
            pulseEdgeScatterDir[vi * 2] = scatterDir[node * 2];
            pulseEdgeScatterDir[vi * 2 + 1] = scatterDir[node * 2 + 1];
            pulseEdgeScatterMag[vi] = scatterMag[node];
            pulseEdgePhase[vi] = jitterPhase[node];
            pulseEdgeDissolveNorm[vi] = dissolveNorm[node];
          }
          const pulseAlpha = clamp(0.12 + pn * 0.55, 0.1, 0.7);
          pulseEdgeAlphas[activeEdges * 2] = pulseAlpha;
          pulseEdgeAlphas[activeEdges * 2 + 1] = pulseAlpha;
          activeEdges += 1;
        }
      }
      edgeGeometry.attributes.aColor.needsUpdate = true;
      edgeGeometry.attributes.aAlpha.needsUpdate = true;
      pulseEdgeGeometry.setDrawRange(0, activeEdges * 2);
      pulseEdgeGeometry.attributes.position.needsUpdate = true;
      pulseEdgeGeometry.attributes.aColor.needsUpdate = true;
      pulseEdgeGeometry.attributes.aAlpha.needsUpdate = true;
      pulseEdgeGeometry.attributes.aJitterDir.needsUpdate = true;
      pulseEdgeGeometry.attributes.aScatterDir.needsUpdate = true;
      pulseEdgeGeometry.attributes.aScatterMag.needsUpdate = true;
      pulseEdgeGeometry.attributes.aPhase.needsUpdate = true;
      pulseEdgeGeometry.attributes.aDissolveNorm.needsUpdate = true;

      // Pulse nodes.
      let visiblePulses = 0;
      for (let i = 0; i < nodeCount; i += 1) {
        const pulse = nodePulse[i];
        if (pulse <= 0.04) continue;
        const p = wireVertices[i];
        pulsePositions[visiblePulses * 3] = p[0];
        pulsePositions[visiblePulses * 3 + 1] = p[1];
        pulsePositions[visiblePulses * 3 + 2] = p[2];
        pulseColors[visiblePulses * 3] = pulseColour[0];
        pulseColors[visiblePulses * 3 + 1] = pulseColour[1];
        pulseColors[visiblePulses * 3 + 2] = pulseColour[2];
        const pn = clamp(pulse / 2.5, 0, 1);
        pulseAlphas[visiblePulses] = clamp(0.2 + pn * 0.8, 0, 1);
        const perspective = camDistance / (camDistance + rotZ[i] * worldScale * 0.3);
        pulseSizes[visiblePulses] =
          nodeSize * nodeSizeMult[i] * 1.6 * perspective * zoomScale * 2;
        visiblePulses += 1;
      }
      pulseGeometry.setDrawRange(0, visiblePulses);
      pulseGeometry.attributes.position.needsUpdate = true;
      pulseGeometry.attributes.aColor.needsUpdate = true;
      pulseGeometry.attributes.aAlpha.needsUpdate = true;
      pulseGeometry.attributes.aSize.needsUpdate = true;

      // Flowing background particles (screen-space drift, as in the canvas).
      for (let i = 0; i < particleCount; i += 1) {
        const drift = (starSeed[i * 3] + elapsed * starSeed[i * 3 + 2]) % 1;
        starPositions[i * 3] = drift * 2 - 1;
        starPositions[i * 3 + 1] = 1 - starSeed[i * 3 + 1] * 2;
        starPositions[i * 3 + 2] = 0;
      }
      starGeometry.attributes.position.needsUpdate = true;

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
        hazeGeometry,
        edgeGeometry,
        nodeGeometry,
        pulseEdgeGeometry,
        pulseGeometry,
        starGeometry,
        markerHitGeometry,
        markerHaloGeometry,
        markerCoreGeometry,
        markerRingGeometry,
      ].forEach((geometry) => geometry.dispose());
      [
        hazeMaterial,
        edgeMaterial,
        nodeMaterial,
        pulseEdgeMaterial,
        pulseNodeMaterial,
        starMaterial,
        markerHitMaterial,
        ...moduleMarkerEntries.flatMap((marker) => [marker.haloMaterial, marker.ringMaterial, marker.coreMaterial]),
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
    dragSensitivity, dragInertia, snapBackEnabled, backgroundParticleCount, moduleNodes,
  ]);


  return (
    <div ref={hostRef} className={`radar-neural-3d ${className}`} data-radar-neural-renderer="threejs">
      <div ref={labelRef} className="radar-neural-node-label" style={{ display: 'none' }} aria-live="polite">
        <svg className="radar-neural-node-curve" viewBox="0 0 220 44" aria-hidden="true"><defs><path ref={labelCurveRef} id={`radar-neural-node-curve-path-${curveId}`} d="M 8 34 Q 110 -2 212 34" /></defs><text><textPath ref={labelTitleRef} href={`#radar-neural-node-curve-path-${curveId}`} startOffset="50%" textAnchor="middle">REGION</textPath></text></svg>
        <p ref={labelDescriptionRef} />
        <small>SELECT AGAIN TO ENTER</small>
      </div>
    </div>
  );
}
