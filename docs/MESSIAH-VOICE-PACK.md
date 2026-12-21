# MESSiAH Voice Pack

The supplied archive was inspected at `/home/ubuntu/upload/MESSiAH-Recordings.zip` and was **not copied into the public application bundle**.

## Verified contents

- 150 `.caf` training recordings
- 150 JSONL metadata records
- Locale: `en-US`
- Sample format: CoreAudio CAF containing mono Apple Lossless (ALAC) audio at 48 kHz
- Archive size: 90,637,093 bytes
- SHA-256: `bb233f99d425e933081b8d9acfae3bb341830acac1903cfe20c90c478ba2a6b3`

## Runtime boundary

These files are Apple Personal Voice training utterances, not a browser-loadable synthesized voice model or a documented web API credential. A React/Vite frontend cannot import them and become an Apple Personal Voice. The portal therefore uses the browser Web Speech APIs for recognition and speech output where the host browser exposes them.

The voice command parser now covers every current Matrix Console route and natural aliases for the Halo/Matrix surfaces. A future custom-voice adapter can consume a supported provider/model endpoint without changing the command parser, but it must be explicitly configured and authorization-checked first.

The source archive remains private and external to Git. Do not commit the recordings or metadata to the public repository without a separate privacy and licensing decision.
