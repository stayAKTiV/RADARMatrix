/**
 * Halo OS launcher destination and window lifecycle tests.
 *
 * Imports the real TypeScript modules (Node 22.18 type stripping) so the
 * assertions run against the same registry and state machine the UI uses.
 */
import assert from 'node:assert/strict';
import { HALO_APPS, getHaloApp, destinationPath } from '../apps/matrix-console/src/haloApps.ts';
import {
  EMPTY_WINDOW_STATE, openWindow, backWindow, closeWindow, minimiseWindow,
  restoreWindow, activeWindow, canGoBack, serialiseWindowState, parseWindowState,
} from '../apps/matrix-console/src/haloWindow.ts';

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; console.log(`  \u2713 ${name}`); }
    catch (error) { failed += 1; console.log(`  \u2717 ${name}: ${error.message}`); }
  };

  check('all 9 launcher apps have a registered identity and destination', () => {
    assert.equal(HALO_APPS.length, 9);
    for (const app of HALO_APPS) {
      assert.ok(app.id && app.label && app.description, `incomplete app ${app.id}`);
      assert.ok(app.destination, `missing destination for ${app.id}`);
      assert.equal(app.available, true, `${app.id} must be available`);
    }
  });

  check('every route destination is a real Matrix Console screen', () => {
    const screens = new Set(['overview', 'chat', 'agents', 'skills', 'knowledge', 'tasks', 'connections', 'operator', 'ide', 'cloud', 'halo']);
    for (const app of HALO_APPS.filter((a) => a.destination.kind === 'route')) {
      assert.ok(screens.has(app.destination.screen), `${app.id} points at unknown screen ${app.destination.screen}`);
    }
  });

  check('every surface destination is a real in-Halo surface', () => {
    const surfaces = new Set(['gallery', 'settings', 'about', 'network']);
    for (const app of HALO_APPS.filter((a) => a.destination.kind === 'surface')) {
      assert.ok(surfaces.has(app.destination.surface), `${app.id} points at unknown surface ${app.destination.surface}`);
    }
  });

  check('destination paths are distinct and non-empty', () => {
    const paths = HALO_APPS.map(destinationPath);
    assert.ok(paths.every((p) => p.startsWith('/')));
    assert.equal(new Set(paths).size, paths.length, 'two apps share a destination path');
  });

  check('getHaloApp resolves known ids and rejects unknown ones', () => {
    assert.equal(getHaloApp('matrix')?.label, 'RADARMatrix');
    assert.equal(getHaloApp('nope'), undefined);
  });

  check('open pushes onto the stack and truncates forward history', () => {
    let s = openWindow(EMPTY_WINDOW_STATE, 'gallery');
    s = openWindow(s, 'settings');
    assert.deepEqual(s, { stack: ['gallery', 'settings'], index: 1 });
    s = backWindow(s);
    assert.equal(activeWindow(s), 'gallery');
    s = openWindow(s, 'about');
    assert.deepEqual(s, { stack: ['gallery', 'about'], index: 1 });
  });

  check('opening the active app is a no-op', () => {
    const s = openWindow(openWindow(EMPTY_WINDOW_STATE, 'gallery'), 'gallery');
    assert.deepEqual(s, { stack: ['gallery'], index: 0 });
  });

  check('back moves the cursor and stops at the first entry', () => {
    let s = openWindow(openWindow(EMPTY_WINDOW_STATE, 'gallery'), 'settings');
    assert.equal(canGoBack(s), true);
    s = backWindow(s);
    assert.equal(canGoBack(s), false);
    assert.equal(backWindow(s).index, 0);
  });

  check('close removes the current entry and lands on the previous one', () => {
    let s = openWindow(openWindow(EMPTY_WINDOW_STATE, 'gallery'), 'settings');
    s = closeWindow(s);
    assert.deepEqual(s, { stack: ['gallery'], index: 0 });
    s = closeWindow(s);
    assert.deepEqual(s, { stack: [], index: -1 });
    assert.equal(activeWindow(s), null);
  });

  check('minimise keeps the stack and restore returns to the last window', () => {
    let s = openWindow(openWindow(EMPTY_WINDOW_STATE, 'gallery'), 'settings');
    s = minimiseWindow(s);
    assert.equal(activeWindow(s), null);
    assert.equal(s.stack.length, 2);
    s = restoreWindow(s);
    assert.equal(activeWindow(s), 'settings');
  });

  check('window state survives serialise/parse round-trip', () => {
    const s = openWindow(openWindow(EMPTY_WINDOW_STATE, 'gallery'), 'about');
    const restored = parseWindowState(serialiseWindowState(s), (id) => Boolean(getHaloApp(id)));
    assert.deepEqual(restored, s);
  });

  check('parse drops unknown app ids and clamps an out-of-range index', () => {
    const restored = parseWindowState(JSON.stringify({ stack: ['gallery', 'ghost', 'about'], index: 99 }), (id) => Boolean(getHaloApp(id)));
    assert.deepEqual(restored, { stack: ['gallery', 'about'], index: 1 });
  });

  check('parse tolerates corrupt storage', () => {
    assert.deepEqual(parseWindowState('{not json', () => true), EMPTY_WINDOW_STATE);
    assert.deepEqual(parseWindowState(null, () => true), EMPTY_WINDOW_STATE);
  });

  console.log(`\nHalo apps/window tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
