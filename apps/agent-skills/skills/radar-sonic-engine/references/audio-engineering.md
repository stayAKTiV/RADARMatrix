# Audio Engineering Reference

Supporting knowledge for RADAR Sonic Engine and the wider REM audio ecosystem. Part of skill `radar-sonic-engine`.

## DSP fundamentals
- **Signal flow**: audio graphs process sample blocks; understand sampling rate, frame size and latency introduced by each node.
- **Gain staging**: keep levels healthy through the graph — avoid clipping at input and excessive noise at low levels. Headroom matters before compression/limiting stages.
- **Equalisation**: BiquadFilterNode provides lowpass, highpass, peaks, lowshelf and highshelf. Use EQ to shape atmospheric textures (e.g. highpass to remove rumble, gentle shelves for warmth).
- **Compression**: DynamicsCompressorNode provides basic dynamics control. For ambient beds, gentle compression evens out level differences between layers without audible pumping.
- **Limiting**: final safety stage to prevent clipping. In web audio, rely on conservative gain staging plus a compressor with a high ratio and fast attack as a practical limiter.
- **Stereo imaging**: StereoPannerNode for placement; decorrelate layers slightly for width while keeping mono compatibility in mind.
- **Loudness measurement**: perceived loudness is not peak level. Use AnalyserNode for rough in-context measurement; for production decisions use proper loudness standards (LUFS) with tools like FFmpeg/librosa (see technical-sources.md).
- **Audio restoration**: denoise, declip and de-reverb workflows belong to the studio production domain (see production-knowledge.md), not to ambient playback.

## Web audio graph pattern for ambient beds
```
source → filter (tone shaping) → gain (layer level) → panner (placement) → bus gain → compressor → destination
```
Keep a single bus gain as the master ambient volume (capped at 55% per product requirements) and per-layer gains for mixing.
