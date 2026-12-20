import { useMemo } from 'react';
import { brainWireFaces, brainWireVertices } from './brainData';

export type NeuralScreen = 'agents' | 'skills' | 'knowledge' | 'tasks' | 'connections' | 'ide';

type Point = { x: number; y: number; depth: number; index: number };

const nodeScreens: { screen: NeuralScreen; label: string }[] = [
  { screen: 'agents', label: 'Agent Network' },
  { screen: 'skills', label: 'Skills Library' },
  { screen: 'knowledge', label: 'Knowledge Centre' },
  { screen: 'tasks', label: 'Task Centre' },
  { screen: 'connections', label: 'Connections' },
  { screen: 'ide', label: 'Matrix IDE' },
];

function buildEdges() {
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  for (const face of brainWireFaces) {
    for (let index = 0; index < 3; index += 1) {
      const a = face[index];
      const b = face[(index + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a < b ? [a, b] : [b, a]);
      }
    }
  }
  return edges;
}

function seeded(index: number) {
  const value = Math.sin(index * 12.9898) * 43758.5453;
  return value - Math.floor(value);
}

export function NeuralBrain({ go, active = false, onActivate }: { go: (screen: NeuralScreen) => void; active?: boolean; onActivate?: () => void }) {
  const { edgePath, nodes, selected, particles } = useMemo(() => {
    let extent = 0;
    for (const point of brainWireVertices) {
      extent = Math.max(extent, Math.abs(point[0]), Math.abs(point[1]), Math.abs(point[2]));
    }
    const yaw = -0.35;
    const pitch = 0.12;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosX = Math.cos(pitch);
    const sinX = Math.sin(pitch);
    const scale = 920 / (2 * extent);
    const projected: Point[] = brainWireVertices.map((point, index) => {
      const [x, y, z] = point;
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;
      const y2 = y * cosX - z1 * sinX;
      const z2 = y * sinX + z1 * cosX;
      return {
        x: 500 + x1 * scale,
        y: 500 - y2 * scale,
        depth: (z2 + extent) / (2 * extent),
        index,
      };
    });
    const edges = buildEdges();
    const path = edges.map(([a, b]) => `M${pointsSafe(projected[a].x)} ${pointsSafe(projected[a].y)}L${pointsSafe(projected[b].x)} ${pointsSafe(projected[b].y)}`).join('');
    const visibleNodes = projected.filter((point) => point.index % 4 === 0);
    const candidates = projected.filter((point) => point.depth > 0.35);
    const chosen: Point[] = candidates.length ? [candidates[0]] : [];
    while (chosen.length < nodeScreens.length) {
      let best: Point | undefined;
      let bestDistance = -1;
      for (const candidate of candidates) {
        if (chosen.includes(candidate)) continue;
        let minimum = Number.POSITIVE_INFINITY;
        for (const current of chosen) {
          minimum = Math.min(minimum, Math.hypot(candidate.x - current.x, candidate.y - current.y));
        }
        if (minimum > bestDistance) {
          bestDistance = minimum;
          best = candidate;
        }
      }
      if (!best) break;
      chosen.push(best);
    }
    const dust = Array.from({ length: 44 }, (_, index) => ({
      x: seeded(index + 1) * 1000,
      y: seeded(index + 101) * 1000,
      radius: 0.8 + seeded(index + 201) * 1.8,
      opacity: 0.12 + seeded(index + 301) * 0.24,
    }));
    return { edgePath: path, nodes: visibleNodes, selected: chosen, particles: dust };
  }, []);

  return (
    <div className={`neural-brain ${active ? 'is-voice-active' : ''}`} role="button" tabIndex={0} aria-pressed={active} aria-label={active ? 'Deactivate RADARMatrix voice control' : 'Activate RADARMatrix voice control'} onClick={onActivate} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivate?.(); } }}>
      <svg viewBox="0 0 1000 1000" role="group" aria-label="Brain mesh with six glowing module nodes">
        <defs>
          <filter id="neural-glow" x="-200%" y="-200%" width="500%" height="500%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <g aria-hidden="true">
          {particles.map((particle, index) => (
            <circle key={index} cx={particle.x} cy={particle.y} r={particle.radius} fill="var(--particle)" opacity={particle.opacity} />
          ))}
          <path className="neural-edges" d={edgePath} />
          {nodes.map((point) => (
            <circle
              key={point.index}
              cx={point.x}
              cy={point.y}
              r={1 + point.depth * 1.4}
              fill="var(--particle)"
              opacity={0.12 + point.depth * 0.5}
            />
          ))}
        </g>
        {selected.map((point, index) => {
          const item = nodeScreens[index];
          if (!item) return null;
          return (
            <g
              key={item.screen}
              className="neural-action"
              role="button"
              tabIndex={0}
              aria-label={`Open ${item.label}`}
              onClick={(event) => { event.stopPropagation(); go(item.screen); }}
              onMouseDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  go(item.screen);
                }
              }}
            >
              <title>{item.label}</title>
              <circle className="neural-action-aura" cx={point.x} cy={point.y} r="24" />
              <circle className="neural-action-core" cx={point.x} cy={point.y} r="8" filter="url(#neural-glow)" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function pointsSafe(value: number) {
  return value.toFixed(1);
}
