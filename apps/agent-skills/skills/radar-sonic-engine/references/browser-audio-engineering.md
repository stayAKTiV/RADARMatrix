# Browser Audio Engineering Reference

Supporting knowledge for RADAR Sonic Engine. Part of skill `radar-sonic-engine`.

## Web Audio API essentials
- **AudioContext**: create exactly one per page session; reuse it across SPA navigation. Never create competing contexts.
- **Autoplay policy**: Chrome, Safari and Firefox require a user gesture before `resume()` or starting sources. Design activation around an explicit user action (product requirement 1).
- **AudioWorklet**: run custom DSP on the audio thread; keeps the main thread responsive. Fall back to ScriptProcessorNode only for legacy support (it is deprecated).
- **Scheduling**: use `AudioContext.currentTime` for sample-accurate scheduling of crossfades and layer changes — never `setTimeout`-based timing for audio events.
- **Crossfading**: schedule gain ramps (`linearRampToValueAtTime` / `setTargetAtTime`) between atmospheric states; never cut gain abruptly.
- **AnalyserNode**: connect for visualisation or level monitoring without affecting the audible graph (tap off the bus).

## Graph lifecycle management
- Create nodes once; reconnect or disconnect on state changes rather than rebuilding the graph.
- On page hide/unload: suspend the context or clean up sources per lifecycle policy; on show: resume after confirming prior user activation.
- Error recovery: wrap graph operations in try/catch; on failure, report and fall back to silent operation — audio must never break the visual experience.

## Mobile audio lifecycle (summary — full detail in the skill)
- iOS Safari: context starts `suspended`; resume inside the gesture handler.
- Handle `visibilitychange`, `pagehide`/`pageshow`, and interruptions (calls, Bluetooth route changes).
- Memory pressure on mobile: limit concurrently decoded buffers; prefer streaming or smaller compressed assets.
- Network interruption: buffered ambience continues; streaming sources need retry/fallback logic.

## Libraries (evaluated, not mandated)
- **Tone.js**: higher-level scheduling/instruments on top of Web Audio — evaluate for rapid prototyping; adds abstraction over the central controller requirements.
- **Howler.js**: simple HTML5 Audio + Web Audio wrapper — useful for simple playback, but its multi-instance model must be constrained to preserve the one-controller architecture.
- Any library used must still route through the single central audio controller (skill section D).
