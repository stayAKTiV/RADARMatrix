import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), 'apps', 'matrix-console');
const required = ['dist/index.html', 'dist/assets', 'public/manus-routes.json', 'public/favicon.png', 'public/favicon.ico', 'src/App.tsx'];
for (const relative of required) {
  if (!existsSync(join(root, relative))) throw new Error(`missing Matrix Console artifact: ${relative}`);
}
const html = readFileSync(join(root, 'index.html'), 'utf8');
for (const marker of ['/favicon.png', '/favicon.ico']) {
  if (!html.includes(marker)) throw new Error(`missing favicon reference: ${marker}`);
}
const source = readFileSync(join(root, 'src/App.tsx'), 'utf8');
const iconRegistry = readFileSync(join(root, 'src/design/radar-icons.tsx'), 'utf8');
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!packageJson.dependencies['@hugeicons/react'] || !packageJson.dependencies['@hugeicons/core-free-icons']) throw new Error('Hugeicons dependencies missing');
for (const marker of ['Home01Icon', 'UserIcon', 'SearchIcon', 'Settings01Icon', 'NotificationIcon']) {
  if (!iconRegistry.includes(marker)) throw new Error(`missing Hugeicons registry entry: ${marker}`);
}
if (!source.includes("import { radarIcons } from './design/radar-icons'")) throw new Error('Matrix Console is not using the shared Hugeicons registry');
for (const marker of ['RADAR Chat', 'Agent Network', 'Skills Library', 'Knowledge Centre', 'Task Centre', 'Connections', 'DEMO MODE', 'MODEL OFFLINE']) {
  if (!source.includes(marker)) throw new Error(`missing required screen/truth marker: ${marker}`);
}
console.log('matrix console smoke passed: build artifacts, routes, screens, and truthfulness markers present');
