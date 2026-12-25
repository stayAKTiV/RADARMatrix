# Ambient Sound Design Reference

Supporting knowledge for RADAR Sonic Engine. Part of skill `radar-sonic-engine`.

## Cinematic atmospheres
- Build soundscapes from **layers**, not single files: a base bed, a mid texture and occasional accents.
- Cinematic means slow evolution, long fades and restrained dynamics — the opposite of trailer-style hits.
- Keep the palette coherent: choose a small set of tonal centres so layers blend without dissonance.

## Synthesiser textures
- Atmospheric pads: detuned oscillators, slow filter modulation, long attack/release envelopes.
- Noise-based textures: filtered noise (wind, air, room tone) adds realism cheaply.
- Procedural generation: modulate filter cutoff and gain with slow LFOs for evolving beds without large audio assets.

## Environmental audio
- Field recordings of real environments (rain, room tone, distant city) ground the soundscape in place.
- Always check loop boundaries of recorded material — room tone loops are especially audible when seams click.

## Soundscape layering
- Layer by role: **bed** (continuous), **texture** (slowly evolving), **accent** (sparse events).
- Automate layer gains over time for movement; avoid sudden layer entrances.
- Leave headroom: summed layers must stay below the ambient ceiling (55% master cap).

## Loop design
- Seamless loops require matching boundary samples or crossfaded loop points.
- For generated audio, render slightly longer than needed and crossfade the tail into the head.
- Verify loops by ear and by waveform inspection; a click at the loop point breaks immersion.

## Procedural audio
- Generate textures in code (AudioWorklet or pre-rendered buffers) to reduce asset size and enable adaptation.
- Procedural layers can respond to context (time of day, intensity) by adjusting parameters rather than swapping files.
