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
  lineBrightness?: number;
  lineWidth?: number;
  meshOpacity?: number;
  edgeGlow?: number;
  connectionDensity?: number;
  dissolveAmount?: number;
  densifyAmount?: number;
  autoRotation?: boolean;
  autoRotationSpeed?: number;
  pulseEnabled?: boolean;
  pulseSpeed?: number;
  pulseInterval?: number;
  pulseBrightness?: number;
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

function seeded(seed: number) {
  let value = seed % 2147483647;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

/** Shared RADARMatrix 3D brain: rose surface, woven neural fibres and live electrical discharges. */
export default function NeuralBrain3D({
  brainScale = 1.35,
  backgroundColor = '#000000',
  particleColor = '#D9DEE8',
  meshColor = '#D8A8B0',
  pulseColor = '#FFFFFF',
  nodeBrightness = 0.9,
  lineBrightness = 0.46,
  lineWidth = 0.56,
  meshOpacity = 0.045,
  edgeGlow = 0.68,
  connectionDensity = 0.82,
  dissolveAmount = 0.48,
  densifyAmount = 0.28,
  autoRotation = true,
  autoRotationSpeed = 0.018,
  pulseEnabled = true,
  pulseSpeed = 1,
  pulseInterval = 5.8,
  pulseBrightness = 0.72,
  backgroundParticleCount = 88,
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
    renderer.toneMappingExposure = 1.18;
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
    const surfaceMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(meshColor),
      metalness: 0.22,
      roughness: 0.44,
      clearcoat: 0.72,
      clearcoatRoughness: 0.24,
      transparent: true,
      opacity: Math.max(0.018, meshOpacity * 2.4),
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
    root.add(surface);

    const wireVertices = brainWireVertices as unknown as Point3[];
    const wireFaces = brainWireFaces as unknown as Face3[];
    const allEdges = uniqueEdges(wireFaces);
    const edges = allEdges.filter((_, index) => {
      const keepEvery = Math.max(1, Math.round(1 / Math.max(0.12, Math.min(1, connectionDensity))));
      return index % keepEvery === 0;
    });

    // Each neural connection is layered with close parallel filaments to create
    // a fine, woven, wool-thread / nerve-fibre appearance rather than a wire cage.
    const fibreStrands = Math.max(2, Math.min(6, 2 + Math.round(densifyAmount * 4)));
    const linePositions = new Float32Array(edges.length * fibreStrands * 6);
    edges.forEach(([a, b], index) => {
      const start = wireVertices[a];
      const end = wireVertices[b];
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const dz = end[2] - start[2];
      const length = Math.hypot(dx, dy, dz) || 1;
      const nx = -dy / length;
      const ny = dx / length;
      const nz = (dx - dy) / length * 0.35;
      for (let strand = 0; strand < fibreStrands; strand += 1) {
        const offset = (strand - (fibreStrands - 1) / 2) * 0.0018 * Math.max(0.4, lineWidth);
        const base = (index * fibreStrands + strand) * 6;
        linePositions.set([start[0] + nx * offset, start[1] + ny * offset, start[2] + nz * offset,
          end[0] + nx * offset, end[1] + ny * offset, end[2] + nz * offset], base);
      }
    });
    const fibreGeometry = new THREE.BufferGeometry();
    fibreGeometry.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
    const fibres = new THREE.LineSegments(
      fibreGeometry,
      new THREE.LineBasicMaterial({
        color: new THREE.Color(particleColor),
        transparent: true,
        opacity: Math.max(0.06, Math.min(0.9, lineBrightness * edgeGlow * 1.45)),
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
        color: new THREE.Color(particleColor),
        size: 0.0042 * Math.max(0.35, nodeBrightness),
        sizeAttenuation: true,
        transparent: true,
        opacity: Math.max(0.1, Math.min(1, nodeBrightness * 0.72)),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(nodes);

    const ambient = new THREE.AmbientLight('#d4c8d2', 0.82);
    const roseKey = new THREE.PointLight(meshColor, 2.6, 8);
    roseKey.position.set(1.3, 1.0, 2.1);
    const silverRim = new THREE.PointLight(particleColor, 2.4, 7);
    silverRim.position.set(-1.7, -0.8, -1.8);
    const lowerGlow = new THREE.PointLight('#d8a8b0', 1.25, 5);
    lowerGlow.position.set(0, -1.6, 1.4);
    scene.add(ambient, roseKey, silverRim, lowerGlow);

    const particleCount = Math.max(0, Math.min(120, Math.floor(backgroundParticleCount)));
    const starPositions = new Float32Array(particleCount * 3);
    const random = seeded(8417);
    for (let i = 0; i < particleCount; i += 1) {
      starPositions[i * 3] = (random() - 0.5) * 3.8;
      starPositions[i * 3 + 1] = (random() - 0.5) * 2.8;
      starPositions[i * 3 + 2] = -0.8 - random() * 2.4;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({
      color: particleColor, size: 0.006, transparent: true, opacity: 0.34, depthWrite: false,
    }));
    scene.add(stars);

    // White electrical impulses travel along the actual fibre graph.
    const pulseCount = pulseEnabled ? Math.min(64, Math.max(16, Math.floor(edges.length / 140))) : 0;
    const pulseData = Array.from({ length: pulseCount }, (_, index) => ({
      edge: edges[Math.floor((index / Math.max(1, pulseCount)) * edges.length)],
      phase: (index / Math.max(1, pulseCount)) * 0.94,
      speed: (0.24 + (index % 7) * 0.026) * Math.max(0.25, pulseSpeed),
    }));
    const pulsePositions = new Float32Array(pulseCount * 3);
    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute('position', new THREE.BufferAttribute(pulsePositions, 3));
    const pulses = new THREE.Points(pulseGeometry, new THREE.PointsMaterial({
      color: pulseColor, size: 0.014, sizeAttenuation: true, transparent: true,
      opacity: Math.max(0.35, pulseBrightness), blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    root.add(pulses);

    // Branching lightning filaments: short, irregular discharges between nearby
    // neural connections. Geometry is regenerated only when a flash cycle fires.
    const boltCount = pulseEnabled ? 7 : 0;
    const boltGeometries: any[] = [];
    const boltMaterials: any[] = [];
    const bolts: any[] = [];
    for (let i = 0; i < boltCount; i += 1) {
      const geometry = new THREE.BufferGeometry();
      const material = new THREE.LineBasicMaterial({
        color: pulseColor, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const bolt = new THREE.LineSegments(geometry, material);
      root.add(bolt);
      boltGeometries.push(geometry);
      boltMaterials.push(material);
      bolts.push(bolt);
    }
    let lastBoltCycle = -1;
    const rebuildLightning = (cycle: number) => {
      const rand = seeded(9011 + cycle * 97);
      bolts.forEach((bolt, index) => {
        const edge = edges[Math.floor(rand() * edges.length)];
        if (!edge) return;
        const a = wireVertices[edge[0]];
        const b = wireVertices[edge[1]];
        const points: number[] = [];
        const segments = 7 + Math.floor(rand() * 5);
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const length = Math.hypot(dx, dy, dz) || 1;
        const nx = -dy / length, ny = dx / length, nz = (dx - dy) / length * 0.45;
        let previous: Point3 = [a[0], a[1], a[2]];
        for (let step = 1; step <= segments; step += 1) {
          const t = step / segments;
          const spread = (rand() - 0.5) * 0.035 * (1 - t * 0.35);
          const next: Point3 = [
            a[0] + dx * t + nx * spread,
            a[1] + dy * t + ny * spread,
            a[2] + dz * t + nz * spread,
          ];
          points.push(...previous, ...next);
          previous = next;
        }
        // Small side branches split off the main electrical discharge.
        for (let branch = 0; branch < 2; branch += 1) {
          const t = 0.28 + rand() * 0.5;
          const origin: Point3 = [a[0] + dx * t, a[1] + dy * t, a[2] + dz * t];
          const tip: Point3 = [origin[0] + (rand() - 0.5) * 0.07, origin[1] + (rand() - 0.5) * 0.07, origin[2] + (rand() - 0.5) * 0.07];
          points.push(...origin, ...tip);
        }
        const geometry = boltGeometries[index];
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
        geometry.computeBoundingSphere();
      });
    };

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer = { down: false, yaw: 0, pitch: 0, lastX: 0, lastY: 0 };
    const clock = new THREE.Clock();
    let frame = 0;
    const resize = () => {
      const rect = host.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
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
      pointer.pitch = THREE.MathUtils.clamp(pointer.pitch + (event.clientY - pointer.lastY) * 0.004, -0.72, 0.72);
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
      if (!pointer.down && autoRotation && !reducedMotion) pointer.yaw += autoRotationSpeed * 0.18 * delta * 60;
      root.rotation.y = pointer.yaw;
      root.rotation.x = pointer.pitch + Math.sin(elapsed * 0.16) * (reducedMotion ? 0 : 0.018);

      const breathing = Math.sin(elapsed * 0.72);
      fibres.material.opacity = Math.max(0.06, Math.min(0.9, lineBrightness * edgeGlow * (1.32 + breathing * 0.14)));
      nodes.material.opacity = Math.max(0.1, Math.min(1, nodeBrightness * (0.66 + Math.max(0, breathing) * 0.2)));
      surface.material.opacity = Math.max(0.012, meshOpacity * (2.1 + breathing * (0.42 + dissolveAmount * 0.5)));
      if (pulseCount > 0 && !reducedMotion) {
        pulseData.forEach((pulse, index) => {
          const [aIndex, bIndex] = pulse.edge;
          const a = wireVertices[aIndex], b = wireVertices[bIndex];
          const t = (pulse.phase + elapsed * pulse.speed * 0.18) % 1;
          pulsePositions[index * 3] = a[0] + (b[0] - a[0]) * t;
          pulsePositions[index * 3 + 1] = a[1] + (b[1] - a[1]) * t;
          pulsePositions[index * 3 + 2] = a[2] + (b[2] - a[2]) * t;
        });
        pulseGeometry.attributes.position.needsUpdate = true;
        const cycle = Math.floor(elapsed / Math.max(0.8, pulseInterval));
        if (cycle !== lastBoltCycle) {
          rebuildLightning(cycle);
          lastBoltCycle = cycle;
        }
        const flashPhase = (elapsed % Math.max(0.8, pulseInterval)) / Math.max(0.8, pulseInterval);
        const flash = Math.max(0, 1 - flashPhase * 5.5);
        boltMaterials.forEach((material, index) => {
          const offset = (index % 3) * 0.035;
          material.opacity = Math.max(0, flash - offset) * (0.42 + pulseBrightness * 0.58);
        });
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
      [surfaceGeometry, fibreGeometry, nodeGeometry, starGeometry, pulseGeometry, ...boltGeometries].forEach((geometry) => geometry.dispose());
      [surfaceMaterial, fibres.material, nodes.material, stars.material, pulses.material, ...boltMaterials].forEach((material) => material.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [
    brainScale, backgroundColor, particleColor, meshColor, pulseColor, nodeBrightness,
    lineBrightness, lineWidth, meshOpacity, edgeGlow, connectionDensity, dissolveAmount,
    densifyAmount, autoRotation, autoRotationSpeed, pulseEnabled, pulseSpeed, pulseInterval,
    pulseBrightness, backgroundParticleCount,
  ]);

  return <div ref={hostRef} className={`radar-neural-3d ${className}`} data-radar-neural-renderer="threejs" />;
}
