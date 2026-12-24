# RADAR Screen Workspace — Freebuff-informed architecture

**Reference inspected:** `CodebuffAI/freebuff`, public `main` snapshot `b3cf2cb4b1bc090c62679ccede3a45d540608c6c` (24 Dec 2026).  
**RADAR target:** one founder-controlled workspace in which RADAR agents can work continuously and the founder can attach to the same task, inspect its live surface, and atomically take over control.

This is an architectural adaptation, not a code fork. Freebuff is Apache-2.0 licensed, but RADARMatrix keeps its own identity, security boundaries, session store and provider adapters.

## What the reference contributes

The inspected Freebuff source separates:
- a lightweight sandboxed preview from a real persistent browser session;
- browser session metadata (tabs, active tab, navigation state, viewport) from the streamed live-view capability;
- agent browser actions from viewer input;
- the browser/runtime process from the UI that renders its live view;
- task/run event streaming from the browser's live pixels.

Relevant public source areas include `common/src/desktop-cloud/cloud-browser.ts`, `hosted-workspace.ts`, `computer-use.ts`, and `run-stream.ts`. RADAR should follow those separation principles rather than copy provider-specific internals.

## RADAR workspace surfaces

One durable `workspaceSessionId` binds project, task, agent run, browser session, screen session, artifact/deck and event stream. The UI can change views without changing the underlying work session.

| Surface | Purpose | Runtime |
|---|---|---|
| Project workspace | Repository/worktree, files, terminals and build output | Isolated project worker |
| Preview | Safe view of a user-provided HTTP(S) URL or app preview | Sandboxed iframe; no shared cookies |
| Browser | Persistent Chromium tabs that agents and founder can view/control | Browser provider adapter + WebRTC live view |
| Screen / Desktop | Full remote desktop framebuffer and input | Isolated desktop VM + WebRTC |
| Deck | Editable presentation/artifact view tied to the same project/task | Artifact store and deck renderer |
| Activity | Task events, agent steps, tool calls, approvals and handovers | Durable event stream |

Browser and Desktop are distinct execution surfaces. A browser tab is not a full desktop, and a preview iframe is not a shared authenticated browser.

## Agent-first, founder-takeover control model

An agent may be assigned an untasked or long-running project and continue working without the founder keeping the screen open. When the founder opens that project, the UI attaches to the existing session; it must not create a duplicate browser or desktop session merely because a second viewer connected.

The session has one control owner at a time:

`provisioned → agent-driven → user-takeover → agent-driven → released`

A pause state is also supported. The server is authoritative; the browser UI is only a viewer/controller.

1. Agent owns input while executing a task.
2. Founder attaches as a viewer to the same `sessionId` and event stream.
3. Founder selects **Take over**. The control plane atomically transfers the lease, increments `controlEpoch`, records an audit event, and fences the agent's stale input.
4. While the founder owns the session, agent input calls are rejected. The agent may continue non-interactive reasoning or queue work, but it cannot race the founder on the same screen.
5. Founder selects **Return to agent**. The lease transfers back atomically; the agent receives the latest screen and task state before resuming.
6. Disconnect, lease expiry, pause and release are explicit lifecycle events. Unknown outcomes fail closed and require reconciliation.

The contract helper in `apps/matrix-api/browser-session-contract.mjs` models the state transitions and generation fencing. It is deliberately not represented as a production session service: production must persist the transition and audit record in one durable transaction, enforce the lease on every input endpoint, and reconcile worker/browser state after crashes.

## Control plane and runtime requirements

- **Session authority:** a single durable transactional store keyed by workspace and session; project/task/run/session relationships are canonical.
- **Fencing:** monotonic `controlEpoch` plus expected-epoch compare-and-swap on every input command. A stale agent or browser tab cannot keep sending input after takeover.
- **Ownership lease:** owner identity, lease expiry, heartbeat, state, epoch and timestamps; one writer only.
- **Input protocol:** allowlisted browser/desktop operations, bounded payloads and viewport coordinates; no arbitrary shell strings or credentials in UI events.
- **Live view:** short-lived, revocable stream capability, bound to the session and viewer; no persistent capability URLs in logs, task history or durable events.
- **Transport:** WebRTC for screen/video and low-latency input; authenticated signaling/control API; resumable typed task event stream for agent progress and approvals.
- **Browser isolation:** isolated per-session browser process/profile; strict destination policy; never expose cookies, passwords, OAuth codes or browser storage to prompts, iframe DOM, screenshots metadata or logs.
- **Agent tools:** semantic operations (navigate, click, type, select tab, inspect page, screenshot, wait) with schemas, policy checks and tool-result evidence. The agent must see the same session ID and active tab the founder sees.
- **Desktop tools:** separately scoped computer-use operations (pointer, keyboard, viewport, screenshot) inside the isolated VM; visible user takeover and disconnect controls.
- **Recovery:** if worker state and durable state disagree, mark the session `reconciliation_required`; never guess which party owns control.
- **Audit:** append-only events for create, attach, detach, owner transfer, input, approval, pause, resume, release and reconciliation. Do not store raw keystrokes that may contain secrets.

## Halo shell and visual system

Halo is the persistent project environment, not a launcher that exits back to the Matrix home screen after opening an app.

- Entering Halo establishes the shell. Its top-left control opens the Start/app surface; it does not exit to the neural home.
- Every launcher, taskbar action, app route and IDE transition remains inside Halo. App windows may open, minimise, restore and close, but closing an app returns to the Halo desktop—not to the Matrix home.
- The shell retains the same session and wallpaper while changing applications.
- The original RADAR neural renderer remains the single source of truth for the ambient brain field.
- Halo desktop uses the black neural field plus a restrained animated rain layer.
- Browser view uses the same floating neural elements over a dark surface; it must not introduce a separate blue theme.
- IDE uses the same neural component at low opacity and desaturated intensity so code remains legible.
- Connections/integration views remain translucent over the shared neural background.
- Reduced-motion settings must disable or substantially reduce rain and motion effects.

## Current implementation and honest boundaries

Implemented in this branch:
- Halo no longer exposes a topbar exit-to-Matrix action; the control opens the Halo app launcher.
- The IDE launched inside Halo is embedded in the shell instead of taking over the full viewport.
- Shared neural/rain background tokens are applied to Halo and the embedded IDE; browser and integration windows use dark translucent surfaces.
- Browser app has a sandboxed HTTP(S) preview, view-mode entry points and explicit “not connected” states for shared browser, remote desktop and deck runtimes.
- A pure browser/screen ownership transition contract and tests cover agent-to-user takeover, return-to-agent, stale-epoch fencing and release.

Not yet implemented:
- Persistent browser/desktop VM, WebRTC streaming and authenticated signaling.
- Production transactional session store, lease renewal and multi-worker reconciliation.
- Agent browser/computer-use tool adapters and real user-input arbitration.
- Editable deck renderer and artifact store.
- End-to-end tests against a live remote browser/desktop.

Do not mark Live Browser, Desktop, Deck, or Takeover as connected until the runtime, authenticated control plane and end-to-end tests pass. A sandboxed preview is not a substitute.
