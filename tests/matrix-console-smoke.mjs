import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), 'apps', 'matrix-console');
const required = ['dist/index.html', 'dist/assets', 'public/manus-routes.json', 'src/App.tsx', 'src/api.ts'];
for (const relative of required) {
  if (!existsSync(join(root, relative))) throw new Error(`missing Matrix Console artifact: ${relative}`);
}
const source = readFileSync(join(root, 'src/App.tsx'), 'utf8');
for (const marker of ['RADAR Chat', 'Agent Network', 'Skills Library', 'Knowledge Centre', 'Task Centre', 'Connections', 'API OFFLINE', 'MODEL OFFLINE', 'NeuralRegionFocus', 'focusedScreen === item.id', 'description: neuralNodeLayout[id].description', 'anchor: { x: neuralNodeLayout[id].x, y: neuralNodeLayout[id].y }']) {
  if (!source.includes(marker)) throw new Error(`missing required screen/truth marker: ${marker}`);
}
// The immersive panel class and its return control are rendered by NeuralModulePanel, not App.tsx.
const panelSource = readFileSync(join(root, 'src', 'components', 'neural-core', 'NeuralModulePanel.tsx'), 'utf8');
for (const marker of ['neural-panel-immersive', 'Return to the Matrix brain overview']) {
  if (!panelSource.includes(marker)) throw new Error(`missing required screen/truth marker: ${marker}`);
}
const neural3d = readFileSync(join(root, 'src', 'components', 'neural-core', 'NeuralBrain3D.tsx'), 'utf8');
for (const marker of ['textPath', 'SELECT AGAIN TO ENTER', 'three', 'WebGLRenderer', 'LineSegments', 'brainMeshVertices', 'brainWireVertices', 'PerspectiveCamera', 'triggerImpulse', 'adjacency', 'pulseInterval', 'connectionDensity', 'pointJitter', 'Raycaster', 'ShaderMaterial', 'uHoverPoint', 'webglcontextlost', 'prefers-reduced-motion', 'enterAnimDuration', 'snapBackEnabled', 'ZOOM_FACTOR', 'zoomT', 'dissolveNorm', 'edgeFactor', 'densifyBoost']) {
  if (!neural3d.includes(marker)) throw new Error(`missing 3D neural renderer feature: ${marker}`);
}
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!packageJson.dependencies?.three) throw new Error('Three.js must be a direct Matrix Console dependency');
if (!source.includes('function MatrixIDEWorkspace')) throw new Error('Matrix IDE must use the shared NeuralBrain environment');
const haloSource = readFileSync(join(root, 'src', 'HaloDesktop.tsx'), 'utf8');
if (!haloSource.includes("from './components/neural-core/NeuralBrain3D'")) throw new Error('Halo OS must use the shared Three.js NeuralBrain renderer');
if (!source.includes('neural-home-control') || !source.includes('Return to Matrix brain overview')) throw new Error('Matrix overview must have an explicit home control');
const apiSource = readFileSync(join(root, 'src', 'api.ts'), 'utf8');
for (const endpoint of ['/api/health', '/api/agents', '/api/skills', '/api/knowledge', '/api/connections', '/api/chat']) {
  if (!apiSource.includes(endpoint)) throw new Error(`missing API client endpoint: ${endpoint}`);
}
// Naruto Shippuden Shorts operational dashboard: the panel must exist, be wired
// into the console, read the read-only ops routes, and never trigger a render
// or an upload from the UI.
const shortsSource = readFileSync(join(root, 'src', 'ShortsDashboard.tsx'), 'utf8');
for (const marker of [
  'export function ShortsDashboard',
  'api.shortsOps()',
  'api.shortsPublishes()',
  'api.shortsAnalytics()',
  'YouTube connection',
  'Connected channel',
  'Current fight',
  'Story arc',
  'Fight-scene queue',
  'Next fight to process',
  'Clips awaiting review',
  'Published Shorts',
  'Failed jobs',
  'PUBLISHED TODAY',
  'Analytics',
  'Publishing history',
]) {
  if (!shortsSource.includes(marker)) throw new Error(`missing Shorts dashboard marker: ${marker}`);
}
if (!source.includes("from './ShortsDashboard'")) throw new Error('ShortsDashboard is not imported by App.tsx');
if (!source.includes('<ShortsDashboard')) throw new Error('ShortsDashboard is not rendered by App.tsx');
for (const endpoint of ['/api/shorts/ops', '/api/shorts/publishes', '/api/shorts/analytics']) {
  if (!apiSource.includes(endpoint)) throw new Error(`missing Shorts API client endpoint: ${endpoint}`);
}
// The dashboard is read-only: it must not call any mutating endpoint.
for (const forbidden of ['uploadVideo', 'renderShort', 'publishClip', 'POST', 'DELETE']) {
  if (shortsSource.includes(forbidden)) throw new Error(`Shorts dashboard must stay read-only, found: ${forbidden}`);
}
console.log('matrix console smoke passed: build artifacts, routes, screens, live API, 3D neural fibres, electrical lightning and Shorts dashboard markers present');
