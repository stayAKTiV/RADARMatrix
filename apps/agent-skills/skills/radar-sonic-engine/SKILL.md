---
name: radar-sonic-engine
description: RADAR Sonic Engine project specialist. Ambient audio and soundscape orchestration for the RADARCharts digital experience: project identity, product requirements, central audio controller architecture, Web Audio engineering, circadian soundscapes, audio priorities, mobile lifecycle and technical references.
---

# RADAR Sonic Engine Intelligence

Project specialist skill for **RADAR Sonic Engine**, an official RADARCHARTS_PROJECT of RADARCharts by REM / Royal Empire Management. Registered in RADARMatrix as project `radar-sonic-engine` (see `registry.json` → `projects`). Version 1.0.0.

This skill is the single authoritative entry point for understanding the project. Agents retrieve it through the central Matrix skill registry and knowledge index — do not duplicate its content into agent system prompts.

> **Scope separation (mandatory):** RADAR Sonic Engine is the **ambient website soundscape orchestration system** for the RADARCharts digital experience. It is NOT the studio production system (music mixing, mastering, podcast, restoration) that supports the wider REM ecosystem. Studio production knowledge in `references/production-knowledge.md` supports that wider ecosystem only — never confuse the two responsibilities.

## A. Project identity and philosophy

RADAR Sonic Engine gives RADARCharts an immersive sonic identity. Its job is to make the platform feel alive through sound: atmospheric, adaptive audio that responds to time of day, user navigation, platform context, foreground media playback, user-selected audio preferences, device and browser capabilities, and audio lifecycle events.

Design philosophy:
- The soundscape must feel **intentional, cinematic, subtle and coherent**.
- It must **not become intrusive** and must never compete with the actual music and content being presented.
- It is an audio intelligence system — not a music player, playlist interface or background-audio widget.
- It understands the user's environment, manages soundscape behaviour, coordinates audio playback and maintains a coherent sonic experience across the platform.

## B. Ambient audio intelligence

Design and implementation responsibilities:
- Ambient soundscapes and cinematic background textures.
- Atmospheric synthesiser layers and environmental sound design.
- Evolving audio beds and seamless audio loops.
- Audio transitions and layered sound environments.
- Context-sensitive sound behaviour and adaptive sound intensity.

Responsibility separation (playback priorities are defined in section E):
- **Ambient sound** — background atmosphere, lowest foreground priority after media.
- **Foreground music** — user-triggered playback, highest priority.
- **Sound effects** — interface feedback, short and non-blocking.
- **Notifications** — alert audio, must never be drowned by ambience.
- **User-triggered audio** — explicit user actions, always respected.

## C. Circadian and time-aware sound intelligence

The engine supports time-aware atmospheric changes:
- Morning, daytime, evening and night soundscapes.
- Smooth transitions between atmospheric states — time changes must **never cause abrupt audio interruptions**.
- Local-time awareness using the user's appropriate local time context where available.
- Optional sunrise/sunset calculation for atmospheric state selection.
- **Graceful fallback** when location or time information is unavailable (default to a neutral daytime/ambient state).
- Do **not** hardcode one geographical timezone into the architecture; the engine must be reusable across regions.
- No day/night selection controls unless separately approved (see product requirements).

## D. Central audio controller (authoritative architecture)

RADAR Sonic Engine must use **one authoritative audio controller**. This is a core architectural requirement.

The controller manages:
- Audio activation (explicit user gesture only).
- `AudioContext` lifecycle (create once, suspend/resume correctly).
- Playback state, volume and mute.
- Crossfading between atmospheric states.
- Soundscape selection internally (no unnecessary track-selection UI).
- Foreground media coordination (ducking/yielding, see section E).
- Visibility and focus changes (tab hide/show, app background/foreground).
- Browser restrictions (autoplay policies, iOS Safari lifecycle).
- Resource cleanup and error recovery.

Non-negotiables:
- Persist across supported client-side navigation (SPA route changes must not recreate the audio graph).
- **Never** create multiple competing background-audio players or duplicated `AudioContext` instances / duplicated global audio state.

## E. Audio priority management

Predictable priority system, highest first:

1. **User-triggered foreground music** — never interrupted unexpectedly.
2. **Video and other foreground media** — ambient audio yields appropriately.
3. **Ambient background sound** — ducks/yields when foreground media becomes active; restores gracefully when foreground playback ends, if the user has activated it and current state permits.
4. **Interface sound effects** — short, non-blocking feedback.

Restoration rules: ambient audio must yield and restore appropriately; it must never unexpectedly interrupt user playback.

## F. Web audio engineering foundations

Required technical foundations:
- Web Audio API, `AudioContext`, `AudioWorklet`.
- `GainNode`, `BiquadFilterNode`, `AnalyserNode`, `AudioBufferSourceNode`, `MediaElementAudioSourceNode`, `StereoPannerNode`, `DynamicsCompressorNode`.
- Audio scheduling and sample-accurate timing.
- Crossfading and audio graph design.
- Browser autoplay policies (user-gesture activation requirements).
- Audio resource management (buffer reuse, node cleanup, disconnection).
- Mobile browser limitations.

Implementation environment: remain compatible with the actual RADARCharts frontend architecture. Do not introduce an unnecessary framework merely because it is available. Tone.js and Howler.js are evaluated references (see `references/technical-sources.md`), not mandates.

## G. Mobile and iOS compatibility (mandatory)

Never assume desktop browser behaviour is equivalent to iPhone behaviour.
- iOS Safari and WebKit audio lifecycle: `AudioContext` starts suspended; requires a user gesture to resume.
- User-gesture activation for all playback.
- Background/foreground transitions: handle suspension and resumption on visibility change.
- Memory pressure and device performance constraints.
- Bluetooth and headphone playback (route changes, interruptions).
- Mobile navigation and browser tab visibility.
- Network interruption during streaming playback.

## H. Audio performance and quality

Evaluate and verify:
- Audio latency and scheduling accuracy.
- Memory usage and CPU usage — audio must not degrade the visual experience.
- Asset size; audio decoding cost.
- Streaming versus buffered playback trade-offs.
- Audio file formats, sample rates, bit depth where relevant.
- Loudness, peak levels, clipping.
- Loop quality (seamless boundaries) and transition smoothness.

## Product requirements (established — not optional)

1. Ambient playback requires **explicit user activation**. Do not force autoplay.
2. **Maximum ambient volume is 55%.** This is a ceiling, not a target; respect any lower user-selected volume and mute setting.
3. Maintain **one central audio controller**.
4. Support persistent playback across appropriate client-side navigation.
5. Use **time-aware atmospheric changes**.
6. Use **smooth crossfades**.
7. **Foreground media takes priority**; ambient audio yields and restores appropriately.
8. Avoid competing audio players.
9. Handle iOS Safari and mobile browser lifecycle restrictions.
10. Avoid adding an unnecessary track-selection interface.
11. Do not add day/night selection controls unless separately approved.
12. Preserve the intended visual and interaction design of RADARCharts.
13. Validate performance and accessibility.

## Supporting knowledge base

Structured supporting knowledge lives in `skills/radar-sonic-engine/references/` and is retrievable through the skill bundle and knowledge index:

- `references/audio-engineering.md` — DSP fundamentals, gain staging, EQ, compression, limiting, stereo imaging, loudness measurement, audio restoration.
- `references/ambient-sound-design.md` — cinematic atmospheres, synthesiser textures, environmental audio, soundscape layering, loop design, procedural audio.
- `references/browser-audio-engineering.md` — Web Audio API, browser playback, AudioWorklet, crossfading, scheduling, mobile audio lifecycle.
- `references/audio-analysis.md` — frequency, spectral, waveform and loudness analysis; audio quality assessment.
- `references/production-knowledge.md` — vocal recording/processing, podcast production, music mixing and mastering. **Supports the wider REM ecosystem only; distinct from ambient website playback.**
- `references/technical-sources.md` — ingested authoritative technical documentation register with provenance, licences, verification dates and adoption status (documentation-only unless explicitly marked as integrated).

## Implementation history and roadmap

- **1.0.0 (2026-12-18)** — Project registered in RADARMatrix; specialist skill created; technical references ingested (documentation-only); agent connections established. No implementation code exists yet — this registration precedes implementation.
- Roadmap items are tracked in the project record (`registry.json` → `projects` → `radar-sonic-engine` → `roadmap`). Known defects and deprecated decisions are recorded there as they arise.

## Provenance

- Project ID: `radar-sonic-engine` (RADARCHARTS_PROJECT).
- Skill ID: `radar-sonic-engine`, version 1.0.0, Matrix-local project specialist (`localExtension` — preserved by upstream synchronization, never overwritten from RADAR VIBE QUEUE).
- Registered: 2026-12-18 via RADARMatrix implementation directive.
- Content hash and integrity: `skill-manifest.json` (generated; never hand-edit).
