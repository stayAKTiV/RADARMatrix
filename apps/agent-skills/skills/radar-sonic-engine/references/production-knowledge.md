# Production Knowledge Reference (Wider REM Ecosystem)

> **Scope notice:** this reference supports the wider REM studio production systems (music, podcasts, voiceover). It is **not** part of RADAR Sonic Engine's ambient website playback responsibilities. Do not apply studio mixing/mastering goals to the ambient soundscape controller.

Part of skill `radar-sonic-engine` supporting knowledge.

## Vocal recording and processing
- Recording: gain staging at the interface, pop filters, consistent input levels, avoid clipping at capture.
- Processing chain: corrective EQ → de-esser → compression → saturation/character → reverb/delay sends.
- Preserve natural dynamics; over-processing reduces intelligibility and warmth.

## Podcast production
- Consistent spoken-word loudness, noise floor control, de-essing and de-reverb as needed.
- Loudness target for spoken word distributions (commonly around -16 LUFS stereo); verify with FFmpeg `ebur128`.

## Music mixing
- Gain staging across tracks, subtractive EQ for clarity, dynamic control with compression, stereo field management, buses (drum/bass/vocal/music).
- Leave headroom for the mastering stage.

## Music mastering
- Final loudness normalisation, limiting for delivery, format-specific true-peak compliance.
- Reference tracks and objective measurement (LUFS, true peak) guide decisions.

## Relation to RADAR Sonic Engine
- Ambient playback does **not** use mastering chains. Its quality concerns are loop seamlessness, smooth transitions, restrained loudness and efficient playback — see `audio-analysis.md` and the skill's section H.
- The `radar_sonic_engine` agent may draw on this reference for studio production tasks; ambient website tasks must use the primary skill sections A–H.
