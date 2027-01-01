---
name: faithful-logo-animation
description: Animate a supplied logo or lettering image in After Effects style without redesigning or regenerating it — preserve exact wording, letterforms, proportions, colors, and texture while adding a restrained 10-second mechanical reveal, glitch, and clean resolve. Use when the user provides a reference logo image (and optionally a reference video) and asks to animate it faithfully, recreate a monochrome logo-animation video from a static image, or says to animate existing pixels rather than generate a new logo.
---

# Faithful Logo Animation

Transform a supplied reference image into a polished animated clip while preserving the original artwork exactly. The supplied image is authoritative: never redesign, redraw, regenerate, retype, or decorate it.

**Prime directive: animate the existing pixels and structure; do not regenerate the artwork. When fidelity and stronger motion conflict, choose fidelity.**

## Non-negotiable fidelity rules

1. Preserve exact wording, letterforms/typography, proportions, spacing, alignment, composition, orientation, and aspect ratio.
2. Preserve the original color palette, contrast, texture, and material appearance (metallic, paper, halftone, distressed, flat vector).
3. Introduce nothing not in the image: no icons, symbols, particles, backgrounds, patterns, flares, objects, smoke, or decorative elements.
4. Never replace the font, invent missing letters, or use generative fill / text-to-image to recreate artwork.
5. If an element cannot be animated without altering it, keep it static.
6. The final frame must match the source image as closely as possible and hold cleanly.
7. Prioritize fidelity over dramatic motion.

## Workflow

### 1. Inspect the source (before animating)

Record: canvas orientation/aspect, exact logo bounds, text lines and spacing, background color, texture/grain, internal logo segments, and whether the artwork can safely stay one layer or be separated at clearly visible boundaries. Create no replacement artwork during inspection.

If a reference video is supplied alongside the image, study its timing language (snap-in, holds, glitch intensity) and match it; the image still wins on artwork.

### 2. Import safely in After Effects

- Import at native resolution; create the comp at the image's exact dimensions; place at 100% scale.
- Do not crop, stretch, rotate, or reposition.
- Keep an untouched hidden duplicate named `SOURCE_LOCKED_DO_NOT_EDIT`.
- Default output: exactly 10s, 30 fps, source aspect (1:1 if square; 1080×1080 if dimensions unknown), source color profile; export high-quality H.264 MP4 plus a lossless master where available.

### 3. Choose the safest animation method (in priority order)

1. Animate the original image as one preserved layer.
2. Duplicate the image and use masks/mattes to animate existing regions.
3. Separate existing components only where boundaries are clearly visible.
4. Never redraw with a replacement font or generative recreation.

### 4. Apply the 10-second timing plan

| Time | Phase | Action |
|---|---|---|
| 0.00–0.40s | Controlled reveal | Restrained mask/crop/scan/opacity reveal of existing pixels only; short linear or sharply eased move; no invented streaks or light trails. |
| 0.40–1.20s | Logo assembly | Small translations/rotations/scale/mattes of existing sections into final positions; mechanical, precise, hard easing; no overshoot, bounce, or elastic motion. |
| 1.20–3.20s | Clean hold | Complete logo locked in final arrangement; stable and legible; only subtle texture/brightness flicker if the source treatment supports it. |
| 3.20–4.80s | Controlled glitch pass | Brief horizontal displacement, scanline band offsets, tiny rectangular shifts, subtle threshold flicker. RGB separation (1–2 frames) only if the source already has color separation. Never make lettering unreadable for long; add no symbols or replacement letters. |
| 4.80–8.80s | Hero hold | Clean, sharp, legible logo at original scale/position on unchanged background; at most a very subtle pulse/texture movement. |
| 8.80–9.50s | Brief final disturbance | One short mechanical displacement/scan interruption, weaker and shorter than the first glitch; introduces no new material. |
| 9.50–10.00s | Final resolve | Clean stable frame matching the source image, held long enough to inspect; never fade into a different design. |

Style guardrails throughout: fast deliberate mechanical timing, clean snap-in/assembly, brief locked holds, controlled horizontal glitch, minimal texture flicker, crisp resolve. No uncontrolled camera movement, no cinematic zoom (unless the artwork itself requires it), no particles/smoke/light leaks/explosions/3D.

For detailed After Effects techniques (glitch bands, scanline mattes, flicker, posterize time, easing) and the layer naming system, read [references/ae-techniques.md](references/ae-techniques.md).

### 5. Layer structure

Use these names and keep every effect editable and reversible:

- `SOURCE_LOCKED_DO_NOT_EDIT`
- `LOGO_MASTER_PRESERVED`
- `LOGO_REVEAL_MATTE`
- `LOGO_GLITCH_BANDS`
- `LOGO_TEXTURE_FLICKER`
- `GLITCH_ADJUSTMENT`
- `BACKGROUND_PRESERVED`
- `FINAL_COLOR_CHECK`

### 6. Quality-control before export

Verify every item; do not export until all pass:

- Wording exactly correct; letterforms unmorphed; no new elements.
- Logo centered, proportionally unchanged, un-cropped and unstretched.
- Source colors preserved; background unchanged.
- Glitch affects only existing artwork and stays readable.
- Final frame matches the source image.
- Duration exactly 10s; orientation/aspect match the source.
- No unintended black frames or transparency artifacts.

Compare the exported final frame side-by-side with the untouched source before delivering. If a check fails, fix the comp — never "fix" it by regenerating artwork.

## Prohibited actions

Never generate a new logo, replace the font, rewrite text, add words/backgrounds/particles, change palette or layout without explicit permission, add absent camera/perspective moves, use AI interpolation that changes logo identity, let glitch permanently deform the final logo, or export before checking the final frame against the source.

## How to use this skill with a request

Expect two inputs: (1) the logo image — the authoritative artwork; (2) optionally a reference video defining motion style. A typical prompt: *"Animate this logo like the reference video, 10 seconds, keep the artwork exactly as-is."* Deliver the animated clip (and, if useful, the editable AE layer plan), and state explicitly that the artwork was preserved, not regenerated.

**Example:** Input a square black-and-white distressed wordmark image plus a reference clip with snap-in assembly and a brief glitch. Output a 10s 1080×1080 MP4: 0.4s scan reveal → 0.8s mechanical assembly → clean hold → 1.6s restrained band-shift glitch → long hero hold → brief final tick → clean resolve on the untouched wordmark.
