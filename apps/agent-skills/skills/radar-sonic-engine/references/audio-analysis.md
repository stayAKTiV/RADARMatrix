# Audio Analysis Reference

Supporting knowledge for RADAR Sonic Engine and REM audio quality work. Part of skill `radar-sonic-engine`.

## Frequency analysis
- **AnalyserNode (FFT)**: real-time spectrum in the browser; use `getByteFrequencyData`/`getFloatFrequencyData` for level and tonal balance checks.
- Identify dominant bands in a soundscape to verify layering (e.g. bed energy in lows, texture in mids, accents in highs).

## Spectral analysis
- Offline analysis with librosa (Python) or Essentia (C++/Python): spectrograms, chromagrams, tonal/harmonic separation.
- Use for comparing rendered loops and transitions against design intent.

## Waveform analysis
- Inspect amplitude envelopes for clipping (flat-topped peaks), clicks at loop boundaries and abrupt transitions.
- FFmpeg `astats`/`ebur128` filters provide objective measurements from the command line.

## Loudness analysis
- **LUFS (ITU-R BS.1770)**: integrated loudness for consistent playback level. Ambient beds should sit well below foreground program material.
- **True peak / peak levels**: keep below 0 dBTP to avoid clipping after lossy encoding.
- Browser context: estimate with AnalyserNode RMS; reserve precise LUFS measurement for offline QA.

## Audio quality assessment checklist
- [ ] No clipping or flat-topped peaks.
- [ ] Loop boundaries are click-free.
- [ ] Crossfades are smooth (no level jumps).
- [ ] Loudness is consistent across atmospheric states.
- [ ] Ambient level respects the 55% ceiling and user settings.
- [ ] Latency is acceptable for interface-synchronised accents.
- [ ] Memory/CPU impact is within mobile budgets.
