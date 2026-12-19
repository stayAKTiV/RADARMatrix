# Technical Sources Register — RADAR Sonic Engine

Authoritative external documentation ingested for the RADAR Sonic Engine project. Part of skill `radar-sonic-engine`.

**Honesty rules:**
- Indexing a documentation source does **not** mean a library is integrated. Every entry below is **documentation-only** unless its adoption status explicitly says otherwise.
- No library has been installed or integrated into RADARMatrix or RADARCharts by this registration.
- Licence notes reflect publicly known terms and must be re-confirmed before any adoption decision.
- "Last verified" records when the entry was last checked against the live source. Entries marked `pending` are awaiting live verification.

| # | Source | Official URL | Capabilities | Language | Licence (known) | Relevance | Adoption status | Last verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | MDN Web Audio API | https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API | Web Audio API reference: AudioContext, nodes, scheduling | Web API (JS) | MDN content CC BY-SA 2.5 | Primary platform reference for the central audio controller | Documentation-only | pending |
| 2 | Tone.js | https://tonejs.github.io/ | High-level Web Audio framework: synths, effects, scheduling | TypeScript/JS | MIT | Evaluated for rapid ambient prototype; must still route through the single central controller | Documentation-only | pending |
| 3 | Howler.js | https://howlerjs.com/ | Audio playback wrapper (HTML5 Audio + Web Audio) | JavaScript | MIT | Evaluated for simple playback; its multi-instance model conflicts with the one-controller requirement unless constrained | Documentation-only | pending |
| 4 | FFmpeg | https://ffmpeg.org/documentation.html | Audio/video conversion, loudness measurement (`ebur128`), analysis (`astats`) | C | LGPL-2.1+ / GPL-2.0+ (build-dependent) | Offline audio QA, format conversion, loudness measurement | Documentation-only | pending |
| 5 | Essentia | https://essentia.upf.edu/ | Audio analysis and feature extraction (spectral, tonal) | C++ / Python | AGPLv3 (with exceptions) | Offline spectral/tonal analysis for QA; licence review required before adoption | Documentation-only | pending |
| 6 | librosa | https://librosa.org/doc/latest/index.html | Music/audio analysis in Python: spectrograms, onset, harmony | Python | ISC | Offline analysis and loop/transition verification support | Documentation-only | pending |
| 7 | JUCE | https://juce.com/ | Cross-platform C++ audio/app framework | C++ | GPLv3 / commercial | Native audio engine option if web audio proves insufficient; not compatible with the web-first frontend strategy | Documentation-only | pending |
| 8 | RNNoise | https://github.com/xiph/rnnoise | Neural network noise suppression | C | BSD-3-Clause | Audio restoration for the wider REM production ecosystem; not part of ambient playback | Documentation-only | pending |
| 9 | SuperCollider | https://supercollider.github.io/ | Real-time audio synthesis programming environment | SuperCollider language | GPLv3 | Procedural sound design reference for atmospheric synthesis; offline/standalone use only | Documentation-only | pending |

## Additional credible sources to evaluate (not yet ingested)
- Web Audio API samples and best practices (MDN / Google Web Fundamentals).
- W3C Web Audio API specification: https://www.w3.org/TR/webaudio/
- WebKit blog posts on media playback and iOS audio lifecycle.
- ITU-R BS.1770 loudness recommendation (for measurement references).

## Adoption policy
- Prioritise technologies compatible with the existing RADARCharts frontend stack (web-first, no unnecessary framework).
- Any future integration requires: licence review, architecture review against the single-central-controller requirement, and an updated adoption status in this register.
