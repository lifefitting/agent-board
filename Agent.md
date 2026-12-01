# Agent Guide — `agent-board`

A local, read-only dashboard for Antigravity (`agy`) `/swarm` sessions. **macOS only.**
Design and module layout: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md). This file is the short list of rules and traps.

## Red lines

1. **Never write** to `agy`'s SQLite DB, its swarm brain files, or any monitored repository. No hooks or config injected into `agy`.
2. **No third-party dependencies.** `package.json` has no dependency fields. TypeScript and Bun built-ins only.
3. **No shell.** Start processes with argv arrays via `Bun.spawn`; never `sh`/`bash` or string interpolation.
4. **SQLite is opened read-only**; `git` always runs with `GIT_OPTIONAL_LOCKS=0`.
5. **Frontend:** no `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`, nothing loaded from another origin, no inline script in `index.html`. Build DOM with `el()` / `svgEl()` and `textContent`.
6. **i18n:** every key exists in both `en` and `zh` (`src/ui/i18n/messages.js`).
7. **macOS only.** Do not add Windows compatibility code.

Rules 5 and 6 are enforced by `tests/ui/structure.test.js` and `tests/ui/i18n.test.js`.

## Commands

```bash
bun run dev          # watch mode (regenerates the UI manifest first)
bun test             # everything
bun run typecheck    # strict tsc; src/ui/*.js is not type-checked
bun run gen:ui       # after adding, removing, or renaming a file under src/ui/
bun run build        # ./agent-board single binary
```

## Where things are

| Path | What |
| :--- | :--- |
| `src/server.ts` | HTTP + SSE, demand-driven polling, `/api/open`, CLI entry |
| `src/collectors/` | `agy.ts` (SQLite), `swarm.ts` (brain files), `git.ts`, `index.ts` (snapshot + hash) |
| `src/types.ts`, `src/config.ts` | Contracts; CLI and env parsing |
| `src/env.d.ts` | Ambient types so `tsc` runs with `types: []`. Keep it free of top-level `import`/`export`. |
| `src/ui/` | Frontend: `core/`, `i18n/`, `components/`, `layout/`, `features/`, `app/`, `styles/`, `main.js`, `index.html` |
| `src/ui/manifest.ts` | Generated list that embeds the frontend. Never edit by hand. |
| `tests/ui/helpers/` | Fake DOM, CSS cascade resolver, and app harness for the UI tests |
| `tests/fixtures/board-snapshot.ts` | Synthetic snapshot used by the UI tests |

## Working on the frontend

- Layers import downwards only: `core`, `i18n` → `components` → `layout`, `features` → `app` → `main.js`. A test enforces it.
- Reuse the shared components instead of hand-building a button: `createFullscreenToggleButton`, `createPanelToggle`, `showToast`, `createActorButton`.
- Fullscreen has one source of truth, `state.fullscreenPane`. Change the mapping in `layout/fullscreen-model.js`; do not add a second fullscreen entry for a pane.
- A control that must stay usable while its pane is collapsed belongs in the pane **header**, not the body. `tests/ui/fullscreen.test.js` checks this against the real CSS.
- Adding a UI behaviour: add a test in `tests/ui/` that clicks through it with `bootApp()`.

## Traps

- **Do not import `src/ui/manifest.ts` in tests.** It loads every frontend file as text, and Bun caches one module per path, so the UI tests (which run the same files as code) would break. That is why the server receives the bundle from the CLI entry instead of importing it.
- **Stale manifest:** a new file under `src/ui/` is not served until `bun run gen:ui` runs. A test fails with that hint.
- **Polling is demand-driven.** Timers run only while an SSE client is connected. Anything that needs current data while idle must go through `getFreshSnapshot()`, not `latestSnapshot`.
- **SSE needs `idleTimeout: 0`** on `Bun.serve`, or Bun closes the stream after 10 s.
- **Closed-WAL database:** once `agy` exits, a plain read-only open fails with `SQLITE_CANTOPEN` because `-shm` is gone. `agy.ts` then retries with `?mode=ro&immutable=1`. Keep both paths.
- **Killed members** keep a stale `wake_mode: "working"`; check `killed` / `phase === "KILLED"` first.
- **Mentions:** only leading `@mentions` on line 1 of a board message create graph edges. Inline mentions must not.
- **Board times** in `board.jsonl` are local time; SQLite timestamps are UTC.
- **Xcode:** `/usr/bin/xed` exists on every Mac as a stub. Xcode counts as installed only when a real `Xcode.app` is found.
- **This directory is not a Git repository**, so running the board here shows the "changed files" fallback. Do not run `git init` here as a side effect of other work.
- **Data directories:** Antigravity writes `conversation_summaries.db` and `brain/` under a different `~/.gemini/` directory depending on how it was launched: `antigravity` (App and unified 2.6.0+), `antigravity-ide` (IDE mode), `antigravity-cli` (standalone CLI). Without `--db`, all of them are read and merged (`AGY_DATA_DIR_NAMES` in `config.ts`); add a new location to that list rather than changing a single default.
- **Sandbox:** tests that bind loopback ports, `bun build --compile`, and reads of `~/.gemini/antigravity*/` need unsandboxed execution.

## Known gaps

- Requests are not authenticated and `Origin` / `Host` are not checked. Safe only on `127.0.0.1`.
- `git` subprocesses have no timeout.
