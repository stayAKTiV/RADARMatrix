import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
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
  densifyAmount?: number;
  autoRotation?: boolean;
  autoRotationSpeed?: number;
  pulseEnabled?: boolean;
  pulseSpeed?: number;
  pulseInterval?: number;
  pulseBrightness?: number;
  dragSensitivity?: number;
  dragInertia?: number;
  snapBackEnabled?: boolean;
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
  densifyAmount = 0.5,
  autoRotation = true,
  autoRotationSpeed = 0.03,
  pulseEnabled = true,
  pulseSpeed = 1,
  pulseInterval = 4.4,
  pulseBrightness = 1,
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
    renderer.toneMappingExposure = 1.18;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.domElement.className = 'radar-neural-webgl';
    renderer.domElement.setAttribute('aria-label', 'Interactive three-dimensional neural brain model');
    host.appendChild(renderer.domElement);

    const root = new THREE.Group();
    root.scale.setScalar(brainScale);
    scene.add(root);

    // Use the once-subdivided network mesh for the physical surface too:
    // 3,599 vertices / 7,200 faces instead of the coarse 908 / 1,800 haze mesh.
    // This keeps the pink volume smooth while the same topology drives the fibres.
    const surfaceGeometry = toGeometry(
      brainWireVertices as unknown as Point3[],
      brainWireFaces as unknown as Face3[],
    );
    const surfaceMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(meshColor),
      metalness: 0.08,
      roughness: 0.72,
      clearcoat: 0.28,
      clearcoatRoughness: 0.48,
      transparent: true,
      opacity: Math.max(0.055, meshOpacity * 3.2),
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
    root.add(surface);

    const wireVertices = brainWireVertices as unknown as Point3[];
    const wireFaces = brainWireFaces as unknown as Face3[];
    const allEdges = uniqueEdges(wireFaces);
    const adjacency = Array.from({ length: wireVertices.length }, () => [] as number[]);
    allEdges.forEach(([a, b]) => { adjacency[a].push(b); adjacency[b].push(a); });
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
    fibreGeometry.setAttribute('position', new THREE.BufferAttribute(linePositions, 3).setUsage(THREE.DynamicDrawUsage));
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
    const fibreHalo = new THREE.LineSegments(
      fibreGeometry,
      new THREE.LineBasicMaterial({
        color: new THREE.Color(meshColor),
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(fibreHalo);
    root.add(fibres);

    const nodePositions = new Float32Array(wireVertices.length * 3);
    wireVertices.forEach((point, index) => nodePositions.set(point, index * 3));
    const nodeGeometry = new THREE.BufferGeometry();
    nodeGeometry.setAttribute('position', new THREE.BufferAttribute(nodePositions, 3).setUsage(THREE.DynamicDrawUsage));
    const nodeColors = new Float32Array(wireVertices.length * 3);
    const baseNodeColor = new THREE.Color(particleColor);
    const activeNodeColor = new THREE.Color(pulseColor);
    const tintColor = new THREE.Color();
    nodeGeometry.setAttribute('color', new THREE.BufferAttribute(nodeColors, 3).setUsage(THREE.DynamicDrawUsage));
    const nodes = new THREE.Points(
      nodeGeometry,
      new THREE.PointsMaterial({
        color: '#ffffff',
        vertexColors: true,
        size: 0.008 * nodeSize * Math.max(0.35, nodeBrightness),
        sizeAttenuation: true,
        transparent: true,
        opacity: Math.max(0.1, Math.min(1, nodeBrightness * 0.72)),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const nodeHalo = new THREE.Points(
      nodeGeometry,
      new THREE.PointsMaterial({
        color: particleColor,
        size: 0.022,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.12,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    root.add(nodeHalo);
    root.add(nodes);

    const jitterPhase = new Float32Array(wireVertices.length);
    const jitterDirection = wireVertices.map((_, index) => {
      const rand = seeded(7000 + index);
      jitterPhase[index] = rand() * Math.PI * 2;
      const vector = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize();
      return vector;
    });

    const ambient = new THREE.AmbientLight('#d4c8d2', 0.62);
    const hemisphere = new THREE.HemisphereLight('#f6e5eb', '#17131a', 1.05);
    const keyLight = new THREE.DirectionalLight('#f3cbd4', 1.45);
    keyLight.position.set(1.4, 1.2, 2.8);
    const rimLight = new THREE.DirectionalLight('#d9e4f5', 1.8);
    rimLight.position.set(-2.0, 0.8, -2.5);
    const roseKey = new THREE.PointLight(meshColor, 2.6, 8);
    roseKey.position.set(1.3, 1.0, 2.1);
    const silverRim = new THREE.PointLight(particleColor, 2.4, 7);
    silverRim.position.set(-1.7, -0.8, -1.8);
    const lowerGlow = new THREE.PointLight('#d8a8b0', 1.25, 5);
    lowerGlow.position.set(0, -1.6, 1.4);
    scene.add(ambient, hemisphere, keyLight, rimLight, roseKey, silverRim, lowerGlow);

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

    // Electrical activity propagates over graph adjacency, as in the original canvas.
    const pulseCount = pulseEnabled ? wireVertices.length : 0;
    const nodeDelay = new Float32Array(wireVertices.length);
    const nodePulse = new Float32Array(wireVertices.length);
    const queue = new Int32Array(wireVertices.length);
    const pulseEdgePositions = new Float32Array(allEdges.length * 6);
    const pulseEdgeColors = new Float32Array(allEdges.length * 6);
    const pulseEdgeGeometry = new THREE.BufferGeometry();
    pulseEdgeGeometry.setAttribute('position', new THREE.BufferAttribute(pulseEdgePositions, 3).setUsage(THREE.DynamicDrawUsage));
    pulseEdgeGeometry.setAttribute('color', new THREE.BufferAttribute(pulseEdgeColors, 3).setUsage(THREE.DynamicDrawUsage));
    const pulseEdges = new THREE.LineSegments(pulseEdgeGeometry, new THREE.LineBasicMaterial({
      color: '#ffffff', vertexColors: true, transparent: true,
      opacity: Math.max(0.42, pulseBrightness), blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    root.add(pulseEdges);
    const pulsePositions = new Float32Array(pulseCount * 3);
    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute('position', new THREE.BufferAttribute(pulsePositions, 3).setUsage(THREE.DynamicDrawUsage));
    const pulses = new THREE.Points(pulseGeometry, new THREE.PointsMaterial({
      color: pulseColor, size: 0.018, sizeAttenuation: true, transparent: true,
      opacity: Math.max(0.35, pulseBrightness), blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    root.add(pulses);
    let impulseStart = -Infinity;
    let lastImpulseLaunch = -Infinity;
    const triggerImpulse = (startNode: number, now: number) => {
      nodeDelay.fill(Infinity);
      let head = 0, tail = 0, maxHop = 0;
      queue[tail++] = startNode;
      nodeDelay[startNode] = 0;
      while (head < tail) {
        const node = queue[head++];
        for (const neighbour of adjacency[node]) {
          if (nodeDelay[neighbour] === Infinity) {
            nodeDelay[neighbour] = nodeDelay[node] + 1;
            maxHop = Math.max(maxHop, nodeDelay[neighbour]);
            queue[tail++] = neighbour;
          }
        }
      }
      const hopMs = (1050 / Math.max(0.2, pulseSpeed)) / Math.max(1, maxHop);
      for (let i = 0; i < nodeDelay.length; i += 1) if (nodeDelay[i] !== Infinity) nodeDelay[i] *= hopMs;
      impulseStart = now;
      lastImpulseLaunch = now;
    };

    // Lightning bolts are connected walks across adjacent neural fibres, with
    // side branches rooted in the same path instead of unrelated random lines.
    const boltCount = pulseEnabled ? 7 : 0;
    const boltGeometries: any[] = [];
    const boltMaterials: any[] = [];
    for (let i = 0; i < boltCount; i += 1) {
      const geometry = new THREE.BufferGeometry();
      const material = new THREE.LineBasicMaterial({
        color: pulseColor, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      root.add(new THREE.LineSegments(geometry, material));
      boltGeometries.push(geometry);
      boltMaterials.push(material);
    }
    let lastBoltCycle = -1;
    const rebuildLightning = (cycle: number) => {
      const rand = seeded(9011 + cycle * 97);
      boltGeometries.forEach((geometry) => {
        const points: number[] = [];
        let current = Math.floor(rand() * wireVertices.length);
        let previous = -1;
        const path = [current];
        const visited = new Set<number>(path);
        const steps = 12 + Math.floor(rand() * 15);
        for (let step = 0; step < steps; step += 1) {
          const options = adjacency[current].filter((candidate: number) => candidate !== previous && !visited.has(candidate));
          if (!options.length) break;
          previous = current;
          current = options[Math.floor(rand() * options.length)];
          visited.add(current);
          path.push(current);
        }
        for (let step = 1; step < path.length; step += 1) {
          const a = wireVertices[path[step - 1]], b = wireVertices[path[step]];
          points.push(...a, ...b);
          if (step > 2 && step % 3 === 0) {
            const options = adjacency[path[step]].filter((candidate: number) => !visited.has(candidate));
            if (options.length) points.push(...b, ...wireVertices[options[Math.floor(rand() * options.length)]]);
          }
        }
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
        geometry.computeBoundingSphere();
      });
    };

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pointer = { down: false, yaw: 0, pitch: 0, velocityYaw: 0, velocityPitch: 0, lastX: 0, lastY: 0, lastInteraction: 0, x: -9999, y: -9999 };
    const raycaster = new THREE.Raycaster();
    raycaster.params.Points.threshold = 0.018;
    const hoverMouse = new THREE.Vector2(-10, -10);
    let hoveredNode = -1;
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
      pointer.lastInteraction = performance.now();
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      renderer.domElement.setPointerCapture?.(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      hoverMouse.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      if (!pointer.down) return;
      const dx = event.clientX - pointer.lastX;
      const dy = event.clientY - pointer.lastY;
      pointer.velocityYaw = dx * dragSensitivity;
      pointer.velocityPitch = dy * dragSensitivity * 0.72;
      pointer.yaw += pointer.velocityYaw;
      pointer.pitch = THREE.MathUtils.clamp(pointer.pitch + pointer.velocityPitch, -1.13, 1.13);
      pointer.lastX = event.clientX;
      pointer.lastY = event.clientY;
      pointer.lastInteraction = performance.now();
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
      if (!pointer.down) {
        pointer.yaw += pointer.velocityYaw;
        pointer.pitch = THREE.MathUtils.clamp(pointer.pitch + pointer.velocityPitch, -1.13, 1.13);
        pointer.velocityYaw *= dragInertia;
        pointer.velocityPitch *= dragInertia;
        if (Math.abs(pointer.velocityYaw) < 0.00001) pointer.velocityYaw = 0;
        if (Math.abs(pointer.velocityPitch) < 0.00001) pointer.velocityPitch = 0;
        if (snapBackEnabled && performance.now() - pointer.lastInteraction > 850 && Math.abs(pointer.yaw) + Math.abs(pointer.pitch) > 0.01) {
          pointer.yaw += (0 - pointer.yaw) * Math.min(1, delta * 0.45);
          pointer.pitch += (0 - pointer.pitch) * Math.min(1, delta * 0.45);
        }
        if (autoRotation && performance.now() - pointer.lastInteraction > 850 && !reducedMotion) pointer.yaw += autoRotationSpeed * 0.0018 * delta * 60;
      }
      root.rotation.y = pointer.yaw;
      root.rotation.x = pointer.pitch + Math.sin(elapsed * 0.16) * (reducedMotion ? 0 : 0.018);

      const breathing = Math.sin(elapsed * 0.72);
      // Fine organic fibre/node motion mirrors the original canvas point jitter.
      const jitterAmount = pointJitter * 0.015;
      for (let i = 0; i < wireVertices.length; i += 1) {
        const source = wireVertices[i];
        const jitter = jitterAmount * Math.sin(elapsed * 1.1 + jitterPhase[i]);
        const direction = jitterDirection[i];
        nodePositions[i * 3] = source[0] + direction.x * jitter;
        nodePositions[i * 3 + 1] = source[1] + direction.y * jitter;
        nodePositions[i * 3 + 2] = source[2] + direction.z * jitter;
      }
      nodeGeometry.attributes.position.needsUpdate = true;
      // Hover is resolved against the actual 3D point cloud, not a 2D overlay.
      root.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      raycaster.setFromCamera(hoverMouse, camera);
      const hit = raycaster.intersectObject(nodes, false)[0];
      hoveredNode = hit?.index ?? -1;
      for (let i = 0; i < wireVertices.length; i += 1) {
        const intensity = Math.max(nodePulse[i] || 0, i === hoveredNode ? hoverStrength : 0);
        tintColor.copy(baseNodeColor).lerp(activeNodeColor, Math.min(1, intensity));
        nodeColors[i * 3] = tintColor.r;
        nodeColors[i * 3 + 1] = tintColor.g;
        nodeColors[i * 3 + 2] = tintColor.b;
      }
      nodeGeometry.attributes.color.needsUpdate = true;
      let lineCursor = 0;
      edges.forEach(([aIndex, bIndex]) => {
        const ai = aIndex * 3, bi = bIndex * 3;
        const ax = nodePositions[ai], ay = nodePositions[ai + 1], az = nodePositions[ai + 2];
        const bx = nodePositions[bi], by = nodePositions[bi + 1], bz = nodePositions[bi + 2];
        const dx = bx - ax, dy = by - ay, dz = bz - az;
        const length = Math.hypot(dx, dy, dz) || 1;
        const nx = -dy / length, ny = dx / length, nz = (dx - dy) / length * 0.35;
        for (let strand = 0; strand < fibreStrands; strand += 1) {
          const offset = (strand - (fibreStrands - 1) / 2) * 0.0018 * Math.max(0.4, lineWidth);
          const base = lineCursor * 6;
          linePositions[base] = ax + nx * offset;
          linePositions[base + 1] = ay + ny * offset;
          linePositions[base + 2] = az + nz * offset;
          linePositions[base + 3] = bx + nx * offset;
          linePositions[base + 4] = by + ny * offset;
          linePositions[base + 5] = bz + nz * offset;
          lineCursor += 1;
        }
      });
      fibreGeometry.attributes.position.needsUpdate = true;
      fibres.material.opacity = Math.max(0.06, Math.min(0.9, lineBrightness * (1 + edgeGlow * 0.42) * (1.08 + breathing * 0.12)));
      fibreHalo.material.opacity = Math.max(0.06, edgeGlow * (0.14 + Math.max(0, breathing) * 0.035));
      nodeHalo.material.opacity = Math.max(0.06, edgeGlow * (0.12 + Math.max(0, breathing) * 0.04));
      nodes.material.opacity = Math.max(0.1, Math.min(1, nodeBrightness * (0.66 + Math.max(0, breathing) * 0.2)));
      surface.material.opacity = Math.max(0.055, meshOpacity * (3.0 + breathing * (0.32 + dissolveAmount * 0.35)));
      if (pulseCount > 0 && !reducedMotion) {
        const now = elapsed * 1000;
        if (now - lastImpulseLaunch >= pulseInterval * 1000) {
          triggerImpulse(Math.floor(seeded(Math.floor(now / 117) + 991)() * wireVertices.length), now);
        }
        nodePulse.fill(0);
        let visiblePulseCount = 0;
        for (let i = 0; i < wireVertices.length; i += 1) {
          const delay = nodeDelay[i];
          if (delay === Infinity) continue;
          const dt = now - impulseStart - delay;
          if (dt > -110 && dt < 260) {
            const leader = Math.exp(-Math.abs(dt) / 80);
            const trail = dt > 0 ? Math.exp(-dt / 140) * 0.75 : 0;
            nodePulse[i] = Math.min(2.5, (leader + trail) * pulseBrightness);
            const point = wireVertices[i];
            pulsePositions[visiblePulseCount * 3] = point[0];
            pulsePositions[visiblePulseCount * 3 + 1] = point[1];
            pulsePositions[visiblePulseCount * 3 + 2] = point[2];
            visiblePulseCount += 1;
          }
        }
        pulseGeometry.setDrawRange(0, visiblePulseCount);
        pulseGeometry.attributes.position.needsUpdate = true;
        let activeEdges = 0;
        const pulseTint = new THREE.Color(pulseColor);
        for (const [aIndex, bIndex] of allEdges) {
          const intensity = Math.max(nodePulse[aIndex], nodePulse[bIndex]);
          if (intensity < 0.045) continue;
          const offset = activeEdges * 6;
          pulseEdgePositions.set([...wireVertices[aIndex], ...wireVertices[bIndex]], offset);
          const c = Math.min(1, intensity * 0.72);
          pulseEdgeColors.set([pulseTint.r*c,pulseTint.g*c,pulseTint.b*c,pulseTint.r*c,pulseTint.g*c,pulseTint.b*c], offset);
          activeEdges += 1;
        }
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
        boltMaterials.forEach((material, index) => {
          material.opacity = Math.max(0, flash - (index % 3) * 0.045) * (0.55 + pulseBrightness * 0.45);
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
      [surfaceGeometry, fibreGeometry, nodeGeometry, starGeometry, pulseGeometry, pulseEdgeGeometry, ...boltGeometries].forEach((geometry) => geometry.dispose());
      [surfaceMaterial, fibres.material, fibreHalo.material, nodes.material, nodeHalo.material, stars.material, pulses.material, pulseEdges.material, ...boltMaterials].forEach((material) => material.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [
    brainScale, backgroundColor, particleColor, meshColor, pulseColor, nodeBrightness,
    lineBrightness, lineWidth, meshOpacity, edgeGlow, connectionDensity, dissolveAmount,
    densifyAmount, autoRotation, autoRotationSpeed, pulseEnabled, pulseSpeed, pulseInterval,
    pulseBrightness, dragSensitivity, dragInertia, snapBackEnabled, nodeSize, pointJitter, hoverStrength, backgroundParticleCount,
  ]);

  return <div ref={hostRef} className={`radar-neural-3d ${className}`} data-radar-neural-renderer="threejs" />;
}
