# RADARMatrix 3D Neural Brain Foundation

## Purpose

Use one shared, real-time Three.js scene as the neural brain visual for the Matrix console and IDE. Future Halo OS surfaces should consume this same renderer rather than fork the geometry.

## Source fidelity

The renderer is being aligned to the original RADARSite `NeuralBrainCore.js` canvas component and its property defaults. The source uses depth-aware neural edges, node-size tiers, organic point jitter, hover response, rotational inertia, snap-back, dissolve/densification, a timed entry reveal and graph-propagated electrical impulses. The 3D implementation translates the central graph, impulse, material and motion behaviours into a perspective scene rather than treating the original canvas as a static screenshot.

Original default values retained from the source: brain scale 1.15; node brightness 1.08; node size 0.55; line brightness 0.55; line width 0.6; pulse interval 4.4 seconds; pulse speed 1; pulse brightness 1; mesh opacity 0.045; mesh colour `#D8A8B0`; particle colour `#D9DEE8`; edge glow 0.8; dissolve 0.6; densify 0.5; auto rotation speed 0.03; 44 background particles.

## Geometry provenance

- Surface geometry: `brainMeshVertices` + `brainMeshFaces`.
- Neural fibre network: `brainWireVertices` + `brainWireFaces`.
- The source geometry is generated from Brain.glb (Poly by Google, CC-BY 3.0); attribution is retained in `LICENSES.md`.
- The Matrix mesh has 908 surface vertices / 1,800 faces and a subdivided neural network of 3,599 vertices / 7,200 faces.
- The renderer builds indexed BufferGeometry for the once-subdivided 3,599-vertex surface and deduplicated connected LineSegments for the neural network. The fibre and node layers receive subtle additive halos, and the fibres stay synchronized with organic node jitter.

## Required visual language

- Deep black environment (`#000000`).
- Translucent, physically shaded blush-pink brain surface (`#D8A8B0`).
- Silver neural particles and fibre light (`#D9DEE8`), with white electrical impulses.
- Fine, closely layered neural strands. Connections should read as densely woven thread / wool-fibre / nerve pathways, not a bare polygon cage.
- Branching lightning must follow connected graph paths and briefly illuminate nearby fibres.
- Preserve the original particle field, slow automatic rotation, pulse timing, mesh haze and radial lighting atmosphere.
- Surface breathing, node illumination and moving signals.
- Pointer drag, inertial movement, snap-back, 3D raycast-based node hover illumination, responsive camera framing and reduced-motion support.

## Electrical model

A pulse starts at a node and traverses the neural adjacency graph using breadth-first propagation. Each node receives a delay based on graph distance, and the renderer lights connected edges as the wavefront and its short trail pass through them. Separate lightning discharges are generated as connected walks through neighbouring graph nodes, with branches attached to the main path. This replaces the earlier disconnected, randomly selected edge flashes.

## Lifecycle and performance

The React component owns a single WebGLRenderer, scene, camera, resize observer and animation loop. Pixel ratio is capped at 1.5; background particles are capped at 120. Dynamic pulse geometry uses reusable typed buffers. Geometries, materials, observers, event listeners and the renderer are disposed on unmount.

## Current boundary

This is a Three.js/WebGL implementation using the existing attributed Brain.glb-derived mesh and neural data. It is not a Blender-authored project or a new sculpted high-poly asset. Anatomical region segmentation, GPU picking, region-specific camera targets, full hover deformation parity, the original timed dissolve entry reveal, and browser screenshot/device validation remain subsequent work. Visual acceptance is not claimed until browser checks are completed.
