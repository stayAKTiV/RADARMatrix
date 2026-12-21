# Neural Core Console — implementation report

Redesign of the RADARMatrix console around the actual NeuralBrain component
migrated from `stayAKTiV/RADARSite`. Component migration and interface redesign
only: no Matrix functionality, route, API contract, or state management was
removed or disconnected.

- Branch: `vibe/neural-core-console-b38666`
- Baseline: `main` @ `a2d9cab`, clean working tree. Baseline
  `build:matrix-console`, `typecheck:matrix-console` and `test:matrix-console`
  all passed before changes.
- Scope: `apps/matrix-console` only. No backend, API, auth, or deployment
  changes. No production deployment.

## 1. Source component migration details

The renderer is the actual vendored implementation from RADARSite
(`src/components/marketing/neural-brain/`), originally ported from the Framer
component `NeuralBrain-M6iuCB`. It is a hand-rolled Canvas 2D renderer — no
Three.js/WebGL dependency was introduced. The files were copied byte-identical
(verified with md5sum against the RADARSite originals); the RADARSite
implementation remains the source of truth and the renderer was not rewritten,
re-templated, or substituted.

## 2. Files copied from RADARSite (verbatim)

Target: `apps/matrix-console/src/components/neural-core/`

- `NeuralBrainCore.js` — original canvas renderer (geometry projection,
  dissolve/densify, edge glow, neural pulses, drag/inertia, auto-rotation,
  hover repulsion, background particles, enter animation, reduced-motion and
  visibility-aware loop handling).
- `NeuralBrainCore.d.ts` — original prop types.
- `brainData.js` — complete original brain geometry (mesh 908v/1800f, wireframe
  3599v/7200f), generated from Brain.glb.
- `brainData.d.ts` — original geometry types.
- `framerShim.js` — original Framer runtime stand-in (no-op property controls,
  live-render path).

## 3. Files adapted for RADARMatrix (new code)

- `neuralBrainConfig.ts` — renderer props using the original podcast
  background configuration as the starting point: background `#050505`,
  particles `#D9DEE8`, brain scale 1.35, node brightness 0.9, line brightness
  0.46, line width 0.56, mesh opacity 0.045, edge glow 0.68, connection density
  0.82, dissolve 0.48, densify 0.28, auto-rotation 0.018, pulse interval 5.8,
  pulse brightness 0.72, 88 background particles.
- `NeuralNodeRegistry.ts` — separate configuration registry mapping each real
  Matrix screen id to a node anchor (viewport percentages), route, description
  and availability state. No positions are hardcoded in the brain geometry.
- `NeuralModulePanel.tsx` — floating glass panel host for existing screens;
  Escape/close-button dismissal, focus handling.
- `neural-core.css` — cosmic console shell, node, panel and responsive styles.
- `LICENSES.md` — attribution and licensing notices.
- `App.tsx` — shell reworked into the neural console; all existing screen
  components (Overview, Chat, Directory, Knowledge, Tasks, Connections,
  FutureScreen, IDE lazy load) are preserved unchanged and now render inside
  the floating panel.
- `public/manus-routes.json` — `/` retitled "RADARMatrix Neural Console",
  `/overview` added.

## 4. Original component behaviour preserved

- Original geometry, neural connections, particles, glow, mesh haze, dissolve
  and densify behaviour are untouched (byte-identical renderer and data).
- One persistent brain renderer is mounted once at the console root; panel
  open/close and module switching do not remount it. Exactly one
  `requestAnimationFrame` loop exists (the renderer's own); panels use CSS
  transitions only. The renderer's cleanup cancels the loop and removes all
  listeners on unmount (e.g. when entering the IDE surface).
- Original interaction preserved: drag to rotate with inertia and snap-back,
  tap on the canvas triggers a neural impulse, double-click resets, hover
  repulsion, automatic rotation and periodic pulses.

## 5. New components created

- Neural console shell in `App.tsx`: full-screen brain field, top bar, node
  layer, home status strip, truth note, panel host.
- Neural node buttons: one per real Matrix module, positioned from the registry,
  keyboard-focusable, `aria-pressed` active state, availability indicator for
  planned/unavailable modules.
- `NeuralModulePanel`: translucent dark floating panel with neural edge
  illumination; desktop positioning is contextual (opposite side of the
  selected node); mobile uses a bottom sheet. Existing module components render
  inside it — no fake previews.
- `NeuralHomeStatus`: restrained status elements (active modules, specialists,
  demo tasks, connections) around the brain on the default view.

## 6. Existing modules mapped to neural nodes

All 11 existing screens are mapped (labels/icons unchanged from the previous
nav inventory): Overview, RADAR Chat, Agent Network, Skills Library, Knowledge
Centre, Task Centre, Matrix IDE, Connections, Operator Screen, Cloud Computer,
Halo OS. Planned/unavailable modules keep their truthful status; no fake
functionality was created.

## 7. Routes and integrations preserved

- `/<screen>` deep links still open the corresponding module (now directly in
  its floating panel); `/overview` is new for the overview panel; `/` is the
  neural console home. Browser back/forward sync is preserved via `popstate`.
- The Matrix IDE keeps its existing full-screen surface and code splitting;
  exiting it returns to the neural console.
- No API endpoints, backend services, authentication, or state management were
  touched. Console state (chat messages, searches, filters) is preserved while
  switching modules because `App` stays mounted.

## 8. Dependencies added or removed

None. The migrated renderer needs only the already-present React runtime; the
Canvas 2D implementation replaces no and adds no graphics dependency.
`package-lock.json` files are unchanged.

## 9. Performance considerations

- Single animation loop; DPR capped at 1.5 by the original renderer;
  visibility-aware rendering (IntersectionObserver) and reduced-motion support
  are original renderer behaviour, preserved.
- Main bundle grows by the geometry data (~236 kB raw / ~90 kB gzip);
  the CodeMirror IDE remains code-split. No per-panel animation loops, no
  additional canvas elements.
- Node layer is plain buttons; panel content is the existing lightweight
  screens; the IDE stays lazy-loaded.

## 10. Test results (all executed)

- `npm run build:matrix-console` — passed (verified again with `vite build`
  to a temporary outDir so tracked `dist/` artifacts were not modified).
- `npm run typecheck` and `npm run typecheck:matrix-console` — passed.
- `npm run test:matrix-console` (smoke) — passed.
- `npm test` — all 29 suites passed, 0 failures.

Note: `apps/matrix-console/dist/` is gitignored but some old bundles are
tracked. Rebuilding `dist/` locally produces rolldown template-literal
dynamic imports (`import(\`./chunk.js\`)`) which the M2.2.4 authority boundary
check flags as "non-literal dynamic import"; this occurs on `main` too and is
unrelated to this change. This branch therefore leaves `dist/` untouched.

## 11. Known limitations

- No browser is available in the sandbox: visual regression, screenshot
  capture, and real-device touch testing could not be performed. Desktop
  pointer, mobile touch and keyboard behaviour are implemented per the
  original renderer and semantic button/dialog patterns but need visual
  verification by the owner.
- Node selection illumination is an overlay effect (active node glow and
  panel transition). The brain's internal impulse-on-canvas-tap behaviour is
  preserved; module nodes do not programmatically trigger the renderer's
  internal pulse because the vendored renderer exposes no imperative API and
  was kept byte-identical.
- `/` previously rendered the Overview screen; it now renders the neural
  console home. The Overview module remains available at `/overview` and via
  its node.

## 12. Screenshots or recordings

Not captured — no browser or screen-recording capability exists in this
sandbox. Visual verification remains with the owner.
