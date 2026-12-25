---
name: immersive-image-animation
description: Animate a supplied still image into a restrained, realistic image-to-video immersion loop. Use for bringing illustrated or photographic scenes to life with subtle environmental motion, buoyancy, particles, light, and stable camera movement while preserving the source composition.
---

# Immersive image animation

Turn one approved still image into a short image-to-video clip that feels alive without redesigning the scene.

## Workflow

1. Establish the deliverable. Reuse the source image's aspect ratio, choose a short duration supported by the active video tool, and decide whether audio is wanted. Treat “loop” as a request for matching or near-matching opening and closing states unless the user asks for a different ending.
2. Inspect the supplied image once. Identify the main subject, secondary objects, visible text, depth layers, lighting direction, and details that must remain unchanged. Do not recreate a person, product, logo, or text from memory when the user supplied a reference.
3. Route through the current image-to-video tool. Use the tool's live schema as authoritative for model names, duration, resolution, aspect ratio, references, audio, and output path. Do not assume that a third-party API key or repository is available.
4. Build a motion-first prompt in English with these parts:
   - **Preserve:** exact composition, identity, style, object shapes, visible text, palette, and framing.
   - **Bring to life:** 3–6 restrained motions tied to the scene, such as buoyant drift, fabric or hair movement, bubbles, particles, foliage, reflections, steam, or light shimmer.
   - **Camera:** specify a locked or very slow drift; prohibit cuts, aggressive zooms, reframing, and new objects unless requested.
   - **Loop:** ask the final pose, lighting, and framing to return close to the initial state.
   - **Mood:** state pacing and realism without asking the model to replace the source style.
5. Use the still as the visual reference. Match its pixel aspect ratio to the requested output ratio before generation; crop only when the user permits content loss. Never pad the video afterward to repair a mismatched reference.
6. Generate the fewest clips needed. For a single short loop, make one request. Follow the active platform's plan and model limits. If a free-plan policy requires one MiniMax H3 clip, use `minimax-h3`, five seconds when duration is unspecified, portrait or landscape as appropriate, and do not split the request into multiple clips.
7. Verify the output. Use `ffprobe` to check that the MP4 exists, is playable, has the requested orientation, a sensible duration and frame rate, and the intended audio state. Extract one representative frame to confirm that the source composition and visible text remain intact. A still frame does not prove continuous motion; do not claim motion quality beyond what was checked.
8. Deliver only the requested finished video unless the user asks for a prompt, manifest, storyboard, or source package. State the format, dimensions, duration, and audio state briefly.

## Prompt template

```text
Image-to-video animation of the supplied [portrait/landscape] [scene]. Preserve the exact composition, [identity/product/object details], visible text, color palette, and [illustrated/photographic] style. Bring the still image to life with [motion 1], [motion 2], [motion 3], and [motion 4]. Keep movement restrained, physically believable, and consistent with the scene's depth and lighting. Use [locked/very slow] camera movement only, with no cuts, no aggressive zoom, no reframing, and no new objects. Return the final moments to nearly the same pose, lighting, and framing as the opening for a smooth loop. [Mood and pacing].
```

## Seedance references

The repositories `Anil-matcha/Seedance-3-API` and `LearnPrompt/awesome-seedance` may be consulted when the user names them or asks for Seedance-style prompt/API guidance. Use them as reference material, not as permission to call an external service. If using their API workflow, keep submission, polling, download, credentials, and output verification separate, and never place API keys in prompts, committed files, or logs.

## Guardrails

- Preserve user-provided people, products, logos, and readable text through references; do not invent replacement identities.
- Do not add dialogue, music, or sound effects unless requested. When audio is disabled, report the actual returned stream state rather than assuming the flag was honored.
- Do not use deterministic compositing to fake semantic motion when the requested deliverable is generative animation.
- Do not edit or overwrite the user's original image. Save generated media to a new absolute path with an `.mp4` extension.
- Do not claim a seamless loop, continuous motion, or exact text fidelity without the corresponding verification.
- Keep repository changes, credentials, and unrelated source files out of the generated-media output directory.
