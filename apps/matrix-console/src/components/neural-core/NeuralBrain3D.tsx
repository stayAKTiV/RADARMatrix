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
  nodeBrightness?: number;
  lineBrightness?: number;
  edgeGlow?: number;
  autoRotation?: boolean;
  autoRotationSpeed?: number;
  pulseEnabled?: boolean;
  pulseSpeed?: number;
  pulseInterval?: number;
  backgroundParticleCount?: number;
  className?: string;
};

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
 * RADARMatrix's shared 3D neural scene.
 * The surface and neural fibres both derive from the attributed Brain.glb
 * geometry vendored in brainData.js. This component owns one WebGL renderer.
 */
export default function NeuralBrain3D({
  brainScale = 1.15,
  backgroundColor = '#050505',
  nodeBrightness = 1,
  lineBrightness = 0.8,
  edgeGlow = 0.8,
  autoRotation = true,
  autoRotationSpeed = 0.03,
  pulseEnabled = true,
  pulseSpeed = 1,
  backgroundParticleCount = 44,
  className = '',
}: NeuralBrain3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
        logarithmicDepthBuffer: false,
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
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.domElement.className = 'radar-neural-webgl';
    renderer.domElement.setAttribute('aria-label', 'Interactive three-dimensional neural brain model');
    host.appendChild(renderer.domElement);

    const root = new THREE.Group();
    root.scale.setScalar(brainScale);
    scene.add(root);

    const surfaceGeometry = toGeometry(
      brainMeshVertices as unknown as Point3[],
      brainMeshFaces as unknown as Face3[],
    );
    const surface = new THREE.Mesh(
      surfaceGeometry,
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#aeb8c8'),
        metalness: 0.48,
        roughness: 0.38,
        clearcoat: 0.42,
        clearcoatRoughness: 0.32,
        transparent: true,
        opacity: 0.27,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    root.add(surface);

    const wireVertices = brainWireVertices as unknown as Point3[];
    const wireFaces = brainWireFaces as unknown as Face3[];
    const edges = uniqueEdges(wireFaces);
    const linePositions = new Float32Array(edges.length * 6);
    edges.forEach(([a, b], index) => {
      linePositions.set(wireVertices[a], index * 6);
      linePositions.set(wireVertices[b], index * 6 + 3);
    });
    const fibreGeometry = new THREE.BufferGeometry();
    fibreGeometry.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
    fibreGeometry.computeBoundingSphere();
    const fibres = new THREE.LineSegments(
      fibreGeometry,
      new THREE.LineBasicMaterial({
        color: new THREE.Color('#d8e1ee'),
        transparent: true,
        opacity: Math.max(0.08, Math.min(0.9, lineBrightness * edgeGlow * 0.9)),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(fibres);

    const nodePositions = new Float32Array(wireVertices.length * 3);
    wireVertices.forEach((point, index) => nodePositions.set(point, index * 3));
    const nodeGeometry = new THREE.BufferGeometry();
    nodeGeometry.setAttribute('position', new THREE.BufferAttribute(nodePositions, 3));
    const nodes = new THREE.Points(
      nodeGeometry,
      new THREE.PointsMaterial({
        color: new THREE.Color('#e4ebf5'),
        size: 0.0042 * Math.max(0.35, nodeBrightness),
        sizeAttenuation: true,
        transparent: true,
        opacity: Math.max(0.1, Math.min(1, nodeBrightness * 0.68)),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(nodes);

    const ambient = new THREE.AmbientLight('#c4d0e3', 0.9);
    const keyLight = new THREE.PointLight('#e7edf7', 2.8, 8);
    keyLight.position.set(1.5, 1.1, 2.2);
    const rimLight = new THREE.PointLight('#9eb8df', 2.2, 7);
    rimLight.position.set(-1.7, -0.8, -1.8);
    const lowerLight = new THREE.PointLight('#d5dce8', 0.9, 5);
    lowerLight.position.set(0, -1.6, 1.4);
    scene.add(ambient, keyLight, rimLight, lowerLight);

    const particleCount = Math.max(0, Math.min(120, Math.floor(backgroundParticleCount)));
    const starPositions = new Float32Array(particleCount * 3);
    let seed = 8417;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < particleCount; i += 1) {
      starPositions[i * 3] = (random() - 0.5) * 3.8;
      starPositions[i * 3 + 1] = (random() - 0.5) * 2.8;
      starPositions[i * 3 + 2] = -0.8 - random() * 2.4;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({
        color: '#bfc9d8',
        size: 0.006,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
      }),
    );
    scene.add(stars);

    // Signal particles travel along real edges from the dense neural network.
    const pulseCount = pulseEnabled ? Math.min(48, Math.max(12, Math.floor(edges.length / 180))) : 0;
    const pulseEdges = Array.from({ length: pulseCount }, (_, index) => {
      const edgeIndex = Math.floor((index / Math.max(1, pulseCount)) * edges.length);
      return edges[edgeIndex];
    });
    const pulseData = pulseEdges.map(([a, b], index) => ({
      a,
      b,
      phase: (index / Math.max(1, pulseCount)) * 0.94,
      speed: (0.22 + (index % 7) * 0.025) * Math.max(0.25, pulseSpeed),
    }));
    const pulsePositions = new Float32Array(pulseCount * 3);
    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute('position', new THREE.BufferAttribute(pulsePositions, 3));
    const pulses = new THREE.Points(
      pulseGeometry,
      new THREE.PointsMaterial({
        color: '#ffffff',
        size: 0.012,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(pulses);

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer = { down: false, x: 0, y: 0, yaw: 0, pitch: 0, lastX: 0, lastY: 0 };
    const clock = new THREE.Clock();
    let frame = 0;
    let width = 1;
    let height = 1;

    const resize = () => {
      const rect = host.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.position.z = width < 560 ? 2.75 : 2.25;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const onPointerDown = (event: PointerEvent) => {
      pointer.down = true;
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      renderer.domElement.setPointerCapture?.(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pointer.down) return;
      pointer.yaw += (event.clientX - pointer.lastX) * 0.006;
      pointer.pitch = THREE.MathUtils.clamp(
        pointer.pitch + (event.clientY - pointer.lastY) * 0.004,
        -0.72,
        0.72,
      );
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
    };
    const onPointerUp = () => { pointer.down = false; };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);

    const render = () => {
      frame = requestAnimationFrame(render);
      const delta = clock.getDelta();
      const elapsed = clock.elapsedTime;
      if (!pointer.down && autoRotation && !reducedMotion) {
        pointer.yaw += autoRotationSpeed * 0.18 * delta;
      }
      root.rotation.y = pointer.yaw;
      root.rotation.x = pointer.pitch + Math.sin(elapsed * 0.16) * (reducedMotion ? 0 : 0.018);
      fibres.material.opacity = Math.max(0.08, Math.min(0.9, lineBrightness * edgeGlow * (0.72 + Math.sin(elapsed * 0.8) * 0.04)));
      surface.material.opacity = 0.23 + Math.sin(elapsed * 0.42) * 0.025;
      if (pulseCount > 0 && !reducedMotion) {
        pulseData.forEach((pulse, index) => {
          const [a, b] = [wireVertices[pulse.a], wireVertices[pulse.b]];
          const t = (pulse.phase + elapsed * pulse.speed * 0.18) % 1;
          pulsePositions[index * 3] = a[0] + (b[0] - a[0]) * t;
          pulsePositions[index * 3 + 1] = a[1] + (b[1] - a[1]) * t;
          pulsePositions[index * 3 + 2] = a[2] + (b[2] - a[2]) * t;
        });
        pulseGeometry.attributes.position.needsUpdate = true;
      }
      stars.rotation.y = elapsed * 0.008;
      renderer.render(scene, camera);
    };
    render();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      surfaceGeometry.dispose();
      fibreGeometry.dispose();
      nodeGeometry.dispose();
      starGeometry.dispose();
      pulseGeometry.dispose();
      surface.material.dispose();
      fibres.material.dispose();
      nodes.material.dispose();
      stars.material.dispose();
      pulses.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [
    brainScale, backgroundColor, nodeBrightness, lineBrightness, edgeGlow,
    autoRotation, autoRotationSpeed, pulseEnabled, pulseSpeed, backgroundParticleCount,
  ]);

  return <div ref={hostRef} className={`radar-neural-3d ${className}`} data-radar-neural-renderer="threejs" />;
}
