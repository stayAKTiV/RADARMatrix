# Neural core component licensing and attribution

The files in this directory are vendored verbatim from `stayAKTiV/RADARSite`
(`src/components/marketing/neural-brain/`). They are byte-identical copies; the
RADARSite implementation remains the source of truth for the renderer.

## NeuralBrainCore.js / NeuralBrainCore.d.ts / framerShim.js

- Ported from the Framer component
  `https://framer.com/m/NeuralBrain-M6iuCB.js@dZBfieHBLCQvZdQ9YpK1`
  (NeuralBrain by the RADARSite author, vendored with the RADARSite repository).
- `framerShim.js` is a minimal stand-in for the Framer runtime so the component
  runs outside the Framer canvas. It discards the Framer property-panel
  declarations; all behaviour lives in `getResolvedProps()` in
  `NeuralBrainCore.js`.
- The renderer is a hand-rolled Canvas 2D implementation. No Three.js, WebGL,
  or additional graphics dependency is required.

## brainData.js / brainData.d.ts

- Auto-generated from **Brain.glb by Poly by Google, licensed under
  CC-BY 3.0** (https://creativecommons.org/licenses/by/3.0/), via trimesh
  surface sampling. Original source: https://poly.google.com/ (Brain.glb).
- `brainMeshVertices`/`brainMeshFaces`: repaired, moderately-decimated mesh
  (908 vertices / 1800 faces) used for the translucent volume "haze" layer.
- `brainWireVertices`/`brainWireFaces`: same base mesh, subdivided once for
  higher density (3599 vertices / 7200 faces), used for the dense wireframe
  connector network layer. Brainstem region stretched 1.35x in both versions.
- Coordinates are normalized: centered at origin, longest axis spans -0.5 to
  0.5.
- Attribution retained as required by CC-BY 3.0: the geometry derives from
  "Brain.glb" by Poly by Google, licensed under Creative Commons
  Attribution 3.0. The geometry has not been replaced or substituted.

## RADARMatrix adaptation

Only the surrounding console interface (node registry, floating panels, CSS)
is new RADARMatrix code. The renderer files above are unmodified so the
original geometry, neural connections, particles, glow, animation and
interaction behaviour are preserved exactly.
