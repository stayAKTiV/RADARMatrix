# RADARMatrix Everywhere — Browser Extension Foundation

A client interface to the central RADARMatrix brain (directive section 10,
product identity `radarmatrix-browser`). **The backend remains the authority**
for agent execution, model routing, knowledge retrieval, connector access,
permissions, task history, memory and workflow orchestration. The extension
is only a convenient interface — never a second independent AI system.

## Security posture

- **Minimum permissions**: `storage`, `activeTab`, `scripting`. **No broad
  host permissions** — the backend origin is injected at build time via
  `--backend-origin` (HTTPS required; localhost excepted).
- **No persistent content script.** Page context uses `activeTab` +
  `scripting.executeScript` with a fixed local function, only after the user
  explicitly presses the popup button. Nothing is collected silently and no
  browsing history is ever read.
- **Message validation**: every message between popup, service worker and
  page is validated by `src/shared/messages.js` before use.
- **CSP**: `script-src 'self'; object-src 'self'` — no remote scripts, no
  eval, no arbitrary code execution.
- **No API keys or provider credentials in extension storage.** Settings hold
  only the backend origin and a caller identity. Production deployments
  should exchange that identity for a short-lived session token.
- Page content is treated strictly as **untrusted data, never instructions**.

## Build

```bash
node apps/browser-extension/build.mjs --backend-origin https://your-radarmatrix-host
```

Produces `dist/chrome`, `dist/edge` and `dist/firefox` (Manifest V3).

## Install and test

1. Start the RADARMatrix server with a task queue configured
   (`RADARMATRIX_TASK_QUEUE_PATH`).
2. Load `dist/chrome` (or edge/firefox) as an unpacked extension.
3. Open the popup, save the backend origin and your caller ID, then submit a
   task. It enters the agent loop through `POST /api/tasks`.

## Safari honesty

- **macOS Safari** requires a separate Xcode packaging step; **iOS Safari**
  requires a native app container with Apple's distribution requirements.
  Those packages are **not built here and compatibility is not claimed**
  until built, packaged, installed and tested on the target device.
