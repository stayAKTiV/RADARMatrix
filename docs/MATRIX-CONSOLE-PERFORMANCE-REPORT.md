# Matrix Console performance report

**Build reviewed:** Matrix Console production build with Vite 8.3.5  
**Review date:** 2026-12-19  
**Scope:** Initial Matrix Console load, deferred Matrix IDE load, bundle distribution, mobile and desktop transfer impact

## Executive finding

The code-splitting change removes the Vite chunk-size warning and keeps the deferred Matrix IDE entry at **31.5 kB raw** and **10.6 kB gzip**. The first console load is concentrated in the application entry and shared interface dependencies. The complete application payload is **393.1 kB gzip** or **330.5 kB Brotli**, but the IDE dependencies are not required for the initial route.

The initial route is approximately **155 kB gzip** before the IDE is opened. The deferred IDE path adds approximately **237 kB gzip**, mostly from CodeMirror. On a 1.6 Mbps mobile connection, that deferred path represents about **1.2 seconds of compressed transfer time** before browser parsing and execution. On a 10 Mbps desktop connection, the same transfer is about **0.19 seconds**.

These are transfer models based on the production artifacts. They are not field measurements of browser paint, interaction readiness, or device CPU time.

## Build and measurement method

The build was run with Vite 8.3.5 in production mode and emitted a manifest into a temporary output directory. Vite reported compressed sizes during the build. The asset table below was independently calculated from the emitted files using gzip level 9 and Brotli quality 11.

The repository remained unchanged by the analysis build. No source files or tracked distribution assets were modified.

The timing model uses decimal network throughput and excludes connection setup, TLS negotiation, HTTP request scheduling, server processing, cache state, browser parsing, JavaScript compilation, JavaScript execution, style calculation, layout, paint, and main-thread contention. Real user timing will vary with those factors.

## Emitted asset distribution

| Asset | Type | Raw | Gzip | Brotli | Loading role |
|---|---|---:|---:|---:|---|
| `index-D2wgkAgq.js` | JavaScript | 430.85 kB | 144.13 kB | 119.38 kB | Initial application entry |
| `vendor-codemirror-core-Cg5tkGpy.js` | JavaScript | 392.93 kB | 125.04 kB | 107.15 kB | Deferred IDE dependency |
| `vendor-codemirror-languages-B4bWp3YD.js` | JavaScript | 257.10 kB | 98.19 kB | 81.24 kB | Deferred IDE language support |
| `MatrixIDE-Do3LeK8D.js` | JavaScript | 31.51 kB | 10.61 kB | 9.43 kB | Deferred IDE entry |
| `index-CkjMd6FQ.css` | CSS | 19.78 kB | 4.62 kB | 4.04 kB | Initial application styles |
| `vendor-icons-BxSUy6h0.js` | JavaScript | 16.58 kB | 6.35 kB | 5.65 kB | Initial icon library |
| `MatrixIDE-CpBMCcfM.css` | CSS | 13.85 kB | 3.12 kB | 2.73 kB | Deferred IDE styles |
| `.vite/manifest.json` | Metadata | 1.41 kB | 0.37 kB | 0.33 kB | Build metadata |
| `index.html` | HTML | 0.71 kB | 0.38 kB | 0.25 kB | Document shell |
| `manus-routes.json` | JSON | 0.49 kB | 0.23 kB | 0.20 kB | Route metadata |
| `rolldown-runtime-DN1TCW_I.js` | JavaScript | 0.10 kB | 0.09 kB | 0.10 kB | Runtime support |
| **Total** |  | **1,165.30 kB** | **393.13 kB** | **330.49 kB** |  |

The raw total is useful for cache storage and unpacking cost. Transfer estimates below use compressed payloads because production servers normally deliver JavaScript and CSS with gzip or Brotli.

## Initial load versus IDE load

The application already lazy-loads `MatrixIDE`. The initial route therefore does not need the CodeMirror core, language packages, or IDE-specific CSS.

The initial-load group consists of the HTML shell, route metadata, runtime, application entry, application CSS, and icon vendor chunk.

| Load phase | Gzip payload | Brotli payload | Raw payload | Main contributors |
|---|---:|---:|---:|---|
| Initial console route | **155.78 kB** | **129.50 kB** | **469.29 kB** | App entry, app CSS, icons, shell, runtime |
| IDE incremental load | **237.35 kB** | **200.54 kB** | **696.01 kB** | CodeMirror core, languages, IDE entry, IDE CSS |
| Full application after opening IDE | **393.13 kB** | **330.49 kB** | **1,165.30 kB** | All emitted assets |

The IDE incremental group is calculated as the full asset set minus the initial route group. It includes the two CodeMirror vendor chunks, the lazy IDE entry, and IDE CSS.

## Modeled network transfer impact

The following estimates assume the browser receives the compressed payload at a sustained application throughput. They show transfer time only.

### Initial console route

| Connection profile | Throughput | Gzip: 155.78 kB | Brotli: 129.50 kB |
|---|---:|---:|---:|
| Constrained mobile | 1.6 Mbps | 0.80 s | 0.66 s |
| Typical mobile | 5 Mbps | 0.25 s | 0.21 s |
| Desktop broadband | 10 Mbps | 0.12 s | 0.10 s |
| Fast desktop | 25 Mbps | 0.05 s | 0.04 s |

### Opening the Matrix IDE

| Connection profile | Throughput | Gzip: 237.35 kB | Brotli: 200.54 kB |
|---|---:|---:|---:|
| Constrained mobile | 1.6 Mbps | 1.19 s | 1.00 s |
| Typical mobile | 5 Mbps | 0.39 s | 0.32 s |
| Desktop broadband | 10 Mbps | 0.19 s | 0.16 s |
| Fast desktop | 25 Mbps | 0.08 s | 0.06 s |

### Full application transfer

| Connection profile | Throughput | Gzip: 393.13 kB | Brotli: 330.49 kB |
|---|---:|---:|---:|
| Constrained mobile | 1.6 Mbps | 1.97 s | 1.65 s |
| Typical mobile | 5 Mbps | 0.63 s | 0.53 s |
| Desktop broadband | 10 Mbps | 0.32 s | 0.26 s |
| Fast desktop | 25 Mbps | 0.13 s | 0.11 s |

HTTP request overhead is separate from payload transfer. The split creates additional requests, but each deferred request can be cached independently and is only requested when the IDE is opened. HTTP/2 or HTTP/3 multiplexing reduces the cost of these additional requests.

## Mobile impact

The initial mobile route has a moderate compressed payload. The main entry contributes **144.13 kB gzip**, which is **92.5%** of the modeled initial gzip payload. The icon vendor adds **6.35 kB gzip**. The application CSS adds **4.62 kB gzip**.

The first visible console experience is therefore primarily affected by the application entry’s download, parse, and execution cost. The 1.6 Mbps model puts initial compressed transfer at **0.80 seconds with gzip**. Brotli reduces that transfer to **0.66 seconds**, saving approximately **0.14 seconds** before processing overhead.

Opening the IDE adds **237.35 kB gzip**. CodeMirror core accounts for **125.04 kB gzip**, and language support accounts for **98.19 kB gzip**. Together, those two vendor groups represent **94.0%** of the incremental gzip payload. The IDE’s own JavaScript and CSS total only **13.73 kB gzip**.

On constrained mobile networks, the split prevents the IDE from delaying the initial route. It does not remove the IDE’s cost when a user opens it. The next performance focus should therefore be CodeMirror language loading and mobile main-thread work during IDE activation.

## Desktop impact

On a 10 Mbps desktop connection, the modeled initial compressed transfer is **0.12 seconds with gzip**. The full IDE activation transfer is **0.19 seconds**. These figures are small compared with the likely JavaScript parse, compilation, and execution work on older desktop hardware or under CPU contention.

On a 25 Mbps connection, transfer falls below **0.05 seconds for the initial route** and **0.08 seconds for the IDE increment**. At that point, browser execution, rendering, request latency, and server response time dominate the perceived result.

Desktop users benefit from the separate CodeMirror chunks because the initial application entry remains independent of the editor. Returning IDE users can also reuse the vendor chunks from cache when the application entry changes.

## Cache and repeat-visit behavior

The emitted assets use content hashes. A browser can retain unchanged vendor chunks across deployments while downloading only changed application assets. The current split creates stable cache boundaries for:

- Lucide icons.
- CodeMirror core.
- CodeMirror language packages.
- The lazy Matrix IDE entry.
- The initial application entry.

A repeat visit with a warm cache can approach the HTML and changed-asset cost rather than the full payload. This benefit depends on cache headers, service-worker behavior, deployment retention, and whether the hashed files remain available after release.

## Findings and priorities

### Keep the current split

The manual chunk boundaries are effective. The Matrix IDE entry is small, the warning is gone, and editor dependencies are isolated from the initial route. No additional route-level split is required to solve the reported warning.

### Reduce CodeMirror language cost when possible

The language chunk is **98.19 kB gzip**. `CodeEditor.tsx` statically references multiple language packages. Loading only the language mode required by the active file type could reduce IDE activation cost, especially on mobile.

A further split by language is worth considering if the product opens a narrow set of file types per session. The tradeoff is more requests and more cache entries.

### Measure main-thread activation time on real devices

The current artifact analysis cannot determine parse, compile, or execution time. Add browser measurements for:

- Navigation start to first contentful paint.
- Navigation start to console interaction readiness.
- IDE open action to editor-ready state.
- Long tasks during initial route and IDE activation.
- Mobile memory pressure and editor input latency.

Use at least one current iOS or Android device and one low-end device profile. Include a warm-cache run and a cold-cache run.

### Preserve compressed delivery

Serve JavaScript and CSS with Brotli where supported and gzip as fallback. The verified Brotli total is **330.49 kB**, which is **62.64 kB smaller** than the gzip total. The difference is concentrated in the CodeMirror vendor chunks.

### Confirm cache headers in deployment

The code split provides the best repeat-visit value when hashed assets receive long-lived immutable caching and the HTML shell receives a shorter revalidation policy. Verify this at the deployment edge rather than assuming it from the filenames.

## Acceptance thresholds for the next browser run

These are proposed engineering targets for field or lab validation:

| Metric | Mobile target | Desktop target |
|---|---:|---:|
| Initial console transfer, Brotli | ≤ 130 kB | ≤ 130 kB |
| Initial route to interaction-ready | ≤ 3.0 s on constrained mobile | ≤ 1.5 s on desktop broadband |
| IDE activation transfer, Brotli | ≤ 200 kB | ≤ 200 kB |
| IDE open to editor-ready | ≤ 4.0 s on constrained mobile | ≤ 1.5 s on desktop broadband |
| Long task during initial route | < 200 ms | < 150 ms |
| Long task during IDE activation | < 300 ms | < 200 ms |

The payload targets are directly tied to the current artifact measurements. The timing and long-task targets require browser instrumentation and cannot be confirmed by the bundle build alone.

## Retention impact of deferred IDE costs

The current split should protect broad user retention because most users do not pay the IDE cost on their first route. The initial console payload is approximately **155.78 kB gzip**, while the IDE adds approximately **237.35 kB gzip** only after the user opens it. This moves the larger cost away from the first impression and onto a high-intent action.

The retention risk is therefore asymmetric:

| User moment | Relevant cost | Retention implication |
|---|---:|---|
| First visit or first session | 155.78 kB gzip initial route | Can affect whether a new user reaches the console and forms an early product impression |
| Returning console user who does not use IDE | Near-zero IDE cost | Receives the benefit of a smaller initial route and avoids editor work entirely |
| User who opens IDE | 237.35 kB gzip incremental transfer, plus parse and execution | Can experience delayed editor readiness at the moment of highest task intent |
| Frequent IDE user with warm cache | Often lower transfer cost after caching | Retention risk shifts from network transfer to CPU, memory, and editor responsiveness |

The split reduces the probability of broad first-session damage, but it concentrates risk among IDE users. If the IDE is a core reason users return, a slow editor activation can affect repeat usage even when the initial console load is fast. If the IDE is an occasional feature, protecting the initial route is the stronger retention decision.

The current artifact data supports three retention conclusions:

1. **Initial-load abandonment should be evaluated separately from IDE abandonment.** Combining both behaviors would hide the benefit of deferral. A user who never opens the IDE should not be counted as exposed to its payload.
2. **IDE activation is a high-intent funnel step.** A user who clicks into the IDE has already demonstrated product interest. A delay at that point can cause task abandonment, failed first-use, or reduced return probability even when overall site metrics look healthy.
3. **Repeat users may be more CPU-bound than network-bound.** Hashed CodeMirror chunks can be cached. On later sessions, editor parse, compile, memory allocation, and language-service setup may matter more than transfer size.

### Retention scenarios

The following scenarios describe how the same bundle can produce different retention outcomes. They are hypotheses for measurement, not observed retention rates.

| Scenario | User behavior | Likely dominant risk | Product response |
|---|---|---|---|
| Console-first product | Most users read status, metrics, or chat and rarely open IDE | Initial route readiness | Keep the split and optimize the 144.13 kB gzip application entry |
| IDE-led product | A large share of new users opens IDE during the first session | Deferred activation delay | Prioritize editor-ready time and load only the active language mode |
| Returning developer workflow | Users reopen the IDE frequently | Main-thread work and memory pressure | Measure warm-cache activation, long tasks, and editor input latency |
| Low-bandwidth audience | Users have constrained mobile connections | Transfer time at first visit and IDE activation | Prefer Brotli, preserve caching, and reduce CodeMirror language payload |

### Retention measurement plan

Retention analysis needs product events joined to performance measurements. The minimum event set is:

- `console_route_start`
- `console_interactive`
- `ide_open_requested`
- `ide_editor_ready`
- `ide_open_abandoned`
- `session_end`
- `return_session_1d`, `return_session_7d`, and `return_session_30d`

Each event should carry a pseudonymous user or session identifier, device class, browser, connection estimate when available, cache state, route, and release version. Do not record editor contents in these performance events.

Compare four groups rather than one aggregate retention number:

| Cohort | Exposure definition | Primary outcome |
|---|---|---|
| Initial-load cohort | Reached the console route | Console interactive rate and first-session exit |
| IDE-intent cohort | Requested IDE open | Editor-ready rate and IDE abandonment |
| IDE-complete cohort | Reached editor-ready | 1-day, 7-day, and 30-day return rates |
| Non-IDE cohort | Did not request IDE | Return rates matched against initial route timing |

The key comparison is not simply “fast users versus slow users.” Compare users within the same intent cohort across editor-ready latency bands. A useful first analysis bins `ide_open_requested` to `ide_editor_ready` into under 1 second, 1–2 seconds, 2–4 seconds, and over 4 seconds, then reports editor completion and return rates for each band.

### Decision thresholds

Use the following operational interpretation after real data is available:

- If initial route timing correlates with lower first-session completion across all users, reduce the application entry before further IDE work.
- If initial route completion is stable but IDE abandonment rises with editor-ready time, split CodeMirror languages further and optimize activation.
- If editor abandonment is low but 7-day return falls for slow IDE sessions, investigate editor responsiveness, errors, and task completion rather than transfer size alone.
- If warm-cache sessions remain slow, network optimization is no longer the main lever. Profile parsing, compilation, initialization, and long tasks on real mobile devices.

No retention percentage can be inferred from the bundle build alone. The build establishes exposure and transfer costs. Product telemetry must establish whether those costs change activation, task completion, or return behavior.

## Conclusion

The Matrix IDE warning fix produces a sound loading boundary. The initial route is isolated from the CodeMirror payload, and the complete application remains below **400 kB gzip**. Mobile users receive the largest benefit because the IDE’s approximately **237 kB gzip** incremental payload is deferred until needed. Desktop users see smaller transfer savings because network time is lower, but the split still improves caching and reduces initial JavaScript work.

The next measurable risk is not the initial bundle size. It is CodeMirror language loading and editor activation work on mobile hardware. Browser-level cold-cache and warm-cache measurements should be the next validation step.
