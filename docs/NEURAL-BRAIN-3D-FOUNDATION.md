# RADARMatrix 3D Neural Brain Foundation

## Purpose

Replace the Canvas-only focal brain with one shared, real-time Three.js scene. The 3D scene is the source visual used by the Matrix console and its IDE surface; future Halo OS surfaces should consume this same renderer rather than fork the geometry.

## Geometry provenance

- Surface geometry: `brainMeshVertices` + `brainMeshFaces`.
- Neural fibre network: `brainWireVertices` + `brainWireFaces`.
- The vendored source is generated from Brain.glb (Poly by Google), with attribution retained in `LICENSES.md`.
- The renderer builds indexed BufferGeometry for the surface and deduplicated LineSegments for the neural network. No replacement illustration or procedural brain silhouette is used.

## Scene composition

- Perspective camera with responsive framing.
- Translucent, physically based surface material.
- Additive neural fibre lines and node points.
- Restrained silver/white lighting with a cool rim light.
- Signal particles move along actual edges in the neural network.
- Pointer drag rotates the brain; gentle idle rotation is disabled for reduced-motion users.
- Pixel ratio is capped at 1.5 and background particles are capped at 120.

## Lifecycle and performance

The React component owns a single WebGLRenderer, scene, camera, resize observer and animation loop. All geometries, materials, observers, event listeners and the renderer are disposed on unmount. The same component is used for Matrix home and IDE; it does not create hidden duplicate renderers.

## Current boundary

This is the 3D asset-rendering foundation only. It does not yet implement anatomical region segmentation, GPU picking, per-region camera targets, or Blender-authored sculpt refinements. Those are subsequent steps after visual QA of the base 3D model.
