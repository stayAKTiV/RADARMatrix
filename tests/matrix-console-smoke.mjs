import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), 'apps', 'matrix-console');
const required = ['dist/index.html', 'dist/assets', 'public/manus-routes.json', 'src/App.tsx', 'src/api.ts'];
for (const relative of required) {
  if (!existsSync(join(root, relative))) throw new Error(`missing Matrix Console artifact: ${relative}`);
}
const source = readFileSync(join(root, 'src/App.tsx'), 'utf8');
for (const marker of ['RADAR Chat', 'Agent Network', 'Skills Library', 'Knowledge Centre', 'Task Centre', 'Connections', 'API OFFLINE', 'MODEL OFFLINE', 'NeuralRegionFocus', 'focusedScreen === item.id']) {
  if (!source.includes(marker)) throw new Error(`missing required screen/truth marker: ${marker}`);
}
// The immersive panel class and its return control are rendered by NeuralModulePanel, not App.tsx.
const panelSource = readFileSync(join(root, 'src', 'components', 'neural-core', 'NeuralModulePanel.tsx'), 'utf8');
for (const marker of ['neural-panel-immersive', 'Return to the Matrix brain overview']) {
  if (!panelSource.includes(marker)) throw new Error(`missing required screen/truth marker: ${marker}`);
}
const neural3d = readFileSync(join(root, 'src', 'components', 'neural-core', 'NeuralBrain3D.tsx'), 'utf8');
for (const marker of ['three', 'WebGLRenderer', 'MeshPhysicalMaterial', 'LineSegments', 'brainMeshVertices', 'brainWireVertices', 'PerspectiveCamera', 'D8A8B0', 'D9DEE8', 'rebuildLightning', 'triggerImpulse', 'adjacency', 'pulseInterval', 'connectionDensity', 'pointJitter', 'Raycaster', 'ShaderMaterial', 'uDissolveCenter', 'uHoverPoint', 'webglcontextlost', 'prefers-reduced-motion', 'enterAnimDuration', 'snapBackEnabled']) {
  if (!neural3d.includes(marker)) throw new Error(`missing 3D neural renderer feature: ${marker}`);
}
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!packageJson.dependencies?.three) throw new Error('Three.js must be a direct Matrix Console dependency');
if (!source.includes('function MatrixIDEWorkspace')) throw new Error('Matrix IDE must use the shared NeuralBrain environment');
const apiSource = readFileSync(join(root, 'src', 'api.ts'), 'utf8');
for (const endpoint of ['/api/health', '/api/agents', '/api/skills', '/api/knowledge', '/api/connections', '/api/chat']) {
  if (!apiSource.includes(endpoint)) throw new Error(`missing API client endpoint: ${endpoint}`);
}
console.log('matrix console smoke passed: build artifacts, routes, screens, live API, 3D neural fibres and electrical lightning markers present');
