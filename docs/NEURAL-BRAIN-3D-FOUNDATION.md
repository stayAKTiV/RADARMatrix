# RADARMatrix 3D Neural Brain Foundation

## Purpose

Use one shared, real-time Three.js scene as the neural brain visual for the Matrix console and IDE. Future Halo OS surfaces should consume this same renderer rather than fork the geometry.

## Geometry provenance

- Surface geometry: `brainMeshVertices` + `brainMeshFaces`.
- Neural fibre network: `brainWireVertices` + `brainWireFaces`.
- The vendored source is generated from Brain.glb (Poly by Google), with attribution retained in `LICENSES.md`.
- The renderer builds indexed BufferGeometry for the surface and deduplicated LineSegments for the neural network.

## Required visual language

- Deep black environment (`#000000`).
- Translucent blush-pink brain surface (`#D8A8B0`).
- Silver neural particles and fibre light (`#D9DEE8`), with white electrical pulses.
- Fine, closely layered neural strands. The connections should read as a densely woven thread / wool-fibre / nerve network, not a bare polygon cage.
- Branching lightning discharges flash along the connected neural graph at a restrained interval, briefly illuminating the neural tissue.
- Preserve the original 88-particle field, slow automatic rotation, pulse timing, mesh haze and radial lighting atmosphere.
- Surface breathing/dissolve effect, moving signal particles and node illumination.
- Pointer drag rotation, responsive camera framing and reduced-motion support.

## Scene composition

The surface uses a translucent physically based material. The fibre graph is rendered as additive line filaments, layered to create a thread-like impression. Moving signal points travel on actual edges. Short branching electrical bolts are regenerated per pulse cycle and fade rapidly, giving the brain visible electrical activity rather than a static glow.

## Lifecycle and performance

The React component owns a single WebGLRenderer, scene, camera, resize observer and animation loop. Pixel ratio is capped at 1.5; background particles are capped at 120. Geometries, materials, observers, event listeners and the renderer are disposed on unmount. The same component is used by Matrix console and IDE.

## Current boundary

This is a Three.js/WebGL 3D renderer using the existing attributed Brain.glb-derived mesh and neural data. It is not a Blender-authored project or a new sculpted high-poly asset. Anatomical region segmentation, GPU picking, per-region camera targets, Blender-authored sculpt refinements and browser screenshot/device validation remain subsequent work. Visual acceptance is not claimed until those browser checks are completed.
