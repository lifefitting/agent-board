# AGENTS.md — `agent-board`

Local, read-only observability dashboard for Antigravity (`agy`) `/swarm` sessions. **macOS only.**
Architecture, data flow, and HTTP API reference: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md). This file is the operational handbook of mandatory rules, verification steps, and code invariants.

## Non-Negotiable Rules

1. **Strictly read-only.** Never write to Antigravity's SQLite DBs, swarm brain files, or any monitored repository, and never inject hooks or config into `agy`. (Only `scripts/gen-ui-manifest.ts` writes `src/ui/manifest.ts`.)
2. **Zero third-party dependencies.** Keep `package.json` free of dependency fields. Use TypeScript and Bun built-ins only; keep `src/env.d.ts` ambient (no top-level `import`/`export`) so `tsc` runs with `"types": []`.
3. **No shell in runtime code.** Spawn subprocesses with argv arrays via `Bun.spawn`; never invoke `sh`/`bash` or string-interpolated commands in `src/`.
4. **Safe read-only collection.** Open SQLite `{ readonly: true }` with `PRAGMA busy_timeout`. Run all `git` subprocesses with `GIT_OPTIONAL_LOCKS=0` and the `DEFAULT_GIT_COMMAND_TIMEOUT_MS` (`10_000` ms) kill guard.
5. **Frontend DOM & asset safety.**
   - Ban `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `createContextualFragment`, `srcdoc`, `eval(`, `new Function`, and dynamic `import(`. Build DOM with `el()` / `svgEl()` (`src/ui/components/element.js`) and `textContent`.
   - Ban cross-origin URLs (except `http://www.w3.org/2000/svg` and `http://www.w3.org/1999/xlink`), CSS `@import`, non-fragment CSS `url(...)`, `<style>`, inline `on*=` attributes, and inline `<script>` bodies in `index.html`.
6. **i18n parity.** Every key in `src/ui/i18n/messages.js` must exist and be non-empty in both `en` and `zh` with matching `{placeholder}` sets. Every literal `t("key")`, `data-i18n`, `data-i18n-placeholder`, and `FULLSCREEN_LABELS` key must resolve.
7. **macOS only.** Do not add Windows or Linux compatibility code.

Enforced by `tests/ui/structure.test.js` (rule 5 + manifest, layers, orphan assets) and `tests/ui/i18n.test.js`, `tests/ui/app.test.js`, `tests/ui/components.test.js` (rule 6).

## Commands & Verification

```bash
bun run dev          # runs gen:ui, then watch-runs src/server.ts
bun run start        # runs src/server.ts directly (does NOT run gen:ui)
bun run gen:ui       # regenerate src/ui/manifest.ts after adding/removing/renaming src/ui/ files
bun run build        # runs gen:ui, then compiles ./agent-board single binary
bun run typecheck    # strict tsc over src/**/*.ts, src/**/*.d.ts, tests/**/*.ts, scripts/**/*.ts
bun test             # full backend + UI test suite (does NOT run gen:ui)
```

- **`typecheck` scope:** `tsconfig.json` excludes `src/ui/**/*.js` and `tests/ui/**/*.js`; verify UI changes with `bun test tests/ui/`.
- **Standard verification sequence:**
  1. Run `bun run gen:ui` if any file under `src/ui/` was added, removed, or renamed.
  2. Run `bun run typecheck`.
  3. Run `bun test`.
- **Sandbox note:** Tests binding loopback ports (`tests/ui.server.test.ts`, `tests/security.open.test.ts`, `tests/snapshot.config.test.ts`), `bun build --compile`, and live reads of `~/.gemini/antigravity*/` require unsandboxed execution.

## Repository Map

| Path | Role |
| :--- | :--- |
| `src/server.ts` | HTTP + SSE server, demand-driven polling, security checks, `/api/open`, CLI entry |
| `src/collectors/` | `agy.ts` (SQLite), `swarm.ts` (brain files), `git.ts` (worktrees/diff/fallback scan), `index.ts` (snapshot + hash) |
| `src/types.ts`, `src/config.ts`, `src/env.d.ts` | Shared contracts; CLI/env parsing & bounds; ambient Bun/Node types |
| `scripts/gen-ui-manifest.ts` | Generates `src/ui/manifest.ts` from `src/ui/` assets |
| `src/ui/` | Frontend (`core/`, `i18n/`, `components/`, `layout/`, `features/`, `app/`, `styles/`, `main.js`, `index.html`) |
| `src/ui/manifest.ts` | Generated embedded asset bundle — **never edit by hand** |
| `tests/*.collector.test.ts`, `tests/security.open.test.ts`, `tests/snapshot.config.test.ts`, `tests/ui.server.test.ts` | Backend collector, `/api/open` + origin/host security, config/snapshot, and HTTP/SSE server tests |
| `tests/ui/` | Frontend unit, structure, i18n, fullscreen, and app interaction tests |
| `tests/ui/helpers/` | `fake-dom.js` (DOM + HTML parser + selector subset), `css.js` (cascade resolver), `app.js` (`bootApp()`) |
| `tests/fixtures/board-snapshot.ts` | `makeBoardSnapshot()` typed against `BoardSnapshot` so contract drift fails `tsc` |

## Backend & Collector Invariants

### HTTP, Security & Lifecycle (`src/server.ts`)
- **Host / Origin checks:** Every route validates `Host` against loopback/`config.host` + exact bound port (`isAllowedRequestHost`, `403` on mismatch). `/api/*` also rejects `Sec-Fetch-Site: cross-site`, `Origin: null`, and cross-origin/port-mismatched `Origin` (`isAllowedApiOriginAndFetchSite`), while permitting omitted `Origin` for CLI/curl.
- **`POST /api/open` checks:** Requires `Content-Type: application/json` (`415`), enforces `MAX_OPEN_BODY_BYTES = 16 * 1024` (`413`), validates `ALLOWED_IDES` + live installed binary detection, rejects control chars or leading `-` on `file`/`projectRoot`, and canonicalizes via `realpathSync` / `canonicalizePathOrAncestor` + `isPathWithinRoot` (blocking sibling-prefix bypasses like `/repo-evil`).
- **`getAllowedRoots`:** When `repoAutoDetected` is true (no explicit `--repo`/`TARGET_REPO_PATH`), launch `cwd` is excluded from `allowedRoots`.
- **Demand-driven polling:** Timers run only while SSE clients are connected (`syncTimers()`). Code needing current data while idle must call `getFreshSnapshot()`, not read `latestSnapshot`.
- **SSE & shutdown lifecycle:** Keep `idleTimeout: 0` on `Bun.serve` (otherwise Bun drops SSE streams after 10 s). `MAX_SSE_CLIENTS = 64` returns `503`. `refreshNow()` after `stop()` returns the cached snapshot without running collectors.

### SQLite, Swarm, Git, Config & IDEs
- **Closed-WAL SQLite fallback (`src/collectors/agy.ts`):** After `agy` exits without `-shm`, plain readonly open fails with `SQLITE_CANTOPEN`. Fall back to `?mode=ro&immutable=1` **only** when `!existsSync(shmPath) && isWalAbsentOrEmpty(walPath)` — never bypass a non-empty `-wal`.
- **Multi-directory discovery (`src/config.ts`):** Antigravity stores `conversation_summaries.db` and `brain/` under `~/.gemini/` directories listed in `AGY_DATA_DIR_NAMES` (`antigravity`, `antigravity-ide`, `antigravity-cli`). Add new locations there instead of replacing a default.
- **Config semantics (`src/config.ts`):** `--db`/`AGY_DB_PATH` isolates DB + derived `brain/` to one path; `--brain-dir`/`AGY_BRAIN_DIR` alone still merges all default DBs. `POLL_INTERVAL_MS` (`1..2_147_483_647`) and `LOOKBACK_HOURS` (`1..8760`) are strictly validated.
- **Swarm invariants (`src/collectors/swarm.ts`):**
  - Check `killed` / `phase === "KILLED"` before `wake_mode` (killed members retain stale `wake_mode: "working"`).
  - Only leading `@mentions` on line 1 with boundary `(?=$|[\s,;:])` create graph edges (inline mentions and `@name.ts` / `@name/foo` do not).
  - `board.jsonl` timestamps are local time; SQLite timestamps are UTC.
  - Keep `isSafeConversationId` guarding `subagents/<id>.json` against path traversal; duplicate `seq` entries deduplicate (last valid wins).
- **Git & non-git scan caps (`src/collectors/git.ts`, `src/collectors/index.ts`):**
  - Multi-repo discovery caps at `MAX_DISCOVERED_REPOS = 12`.
  - Non-git fallback `scanRecentWorkspaceFiles` uses `lstatSync` only, never follows symlinks, caps at 60 files / 2000 entries / depth 6 / 2 MB, and does not count skipped dirs/files/symlinks against the entry budget.
- **IDE detection (`src/server.ts`):** `/usr/bin/xed` exists on every Mac as a stub; Xcode counts as installed only when a real `Xcode.app` is verified (`requiresAppBundleVerification`). `antigravity` IDE matches the `antigravity` desktop binary, **not** the `agy` terminal CLI.

## Frontend Rules & Traps

### Layer Import Boundaries (`tests/ui/structure.test.js`)
- `core`, `i18n` may import: `core`, `i18n`
- `components` may import: `components`, `core`, `i18n`
- `layout`, `features` may import: `layout`, `features`, `components`, `core`, `i18n`
- `app` may import: all layers except root (`main.js`)
- `main.js` may import: all layers
- **`layout/fullscreen-model.js` purity:** Must import **only** `../core/constants.js` and never reference `document.`, `window.`, or `state.`.
- **No orphan assets:** Every `.js` file under `src/ui/` must be reachable from `main.js` via relative `.js` imports, and every `.css` file under `src/ui/styles/` must be `<link>`ed in `index.html`.

### Shared Components (`src/ui/components/`)
Reuse existing helpers instead of hand-building controls:
- `element.js`: `el`, `svgEl`
- `fullscreen-button.js`: `createFullscreenToggleButton`, `renderFullscreenToggleButton`, `FULLSCREEN_LABELS`
- `panel-toggle.js`: `createPanelToggle`, `syncPanelToggle`
- `actor-button.js`: `createActorButton`
- `toast.js`: `showToast`
- `icons.js`: `createSvgIcon`, `createChevronSvg`, `createBranchSvg`, `createExternalIconSvg`, `createCheckRadarSvg`
- `role-icon.js`: `createRoleIconSvg`, `appendRoleIconToSvgGroup`

### Fullscreen & Rendering
- **Single fullscreen source of truth:** `state.fullscreenPane` (`FULLSCREEN_PANES`: `"graph" | "timeline" | "right" | "conflicts" | "worktrees" | "detail"`). Always change fullscreen via `setFullscreenPane()` / `toggleFullscreenPane()` (`layout/fullscreen.js`) and update mappings in `layout/fullscreen-model.js`. Never mutate derived mirrors `state.canvasFullscreen` or `state.timelineFullscreen` directly.
- **Collapsed pane headers:** Controls that must remain usable while a pane is collapsed belong in the pane **header**, not its body (checked against real CSS in `tests/ui/fullscreen.test.js`).
- **Rebuilt headers & focus/scroll preservation:** Controls inside `replaceChildren()`-rebuilt headers (`#toggle-detail-fullscreen`, `#toggle-conflicts-fullscreen`, `#toggle-conflicts-panel`) must be re-queried rather than cached in `core/dom.js`. Preserve active input focus/selection and `scrollTop` across SSE re-renders.
- **Nested controls in `role="button"` rows:** Guard row `keydown` handlers with `if (evt.target && evt.target !== row) return;`.

### Manifest & UI Test Harness Traps
- **Never import `src/ui/manifest.ts` in tests or library modules.** It loads UI files as text, polluting Bun's module cache and breaking UI tests that execute those paths as JS modules. Only `src/server.ts`'s `import.meta.main` entry lazy-imports it.
- **Stale manifest:** Adding, removing, or renaming any file under `src/ui/` fails `tests/ui/structure.test.js` until `bun run gen:ui` runs.
- **`bootApp()` singleton & state/DOM coupling:** ES modules and `core/dom.js` evaluate once per test process. Every UI test file must call `app.reset()` in `beforeEach` (snapshots arrive via `app.reset(snap)` / `app.pushSnapshot(snap)` over `FakeEventSource`; flush timers with `app.window.runTimeouts()`). New keys in `src/ui/core/state.js` must be reset in `tests/ui/helpers/app.js`; every element in `src/ui/core/dom.js` must exist in `index.html`. Add a `bootApp()` interaction test in `tests/ui/` for every new UI behavior.
- **Fake CSS/HTML parser limits (`tests/ui/helpers/{css,fake-dom}.js`):** `bootApp()` parses all `src/ui/styles/*.css` and `index.html` and **throws** on unsupported syntax:
  - CSS at-rules: only `@media (max-width: <N>px)` and `@keyframes`.
  - CSS selectors: only ` ` and `>` combinators (no `+`/`~`), `[attr]`/`[attr=val]`, `:not()`, integer `:nth-child(N)` (no `odd`/`even`/`2n+1`), `:root`, `:disabled`, `:first-child`, `:last-child`, `:hover`/`:focus`/`:focus-visible`/`:focus-within`/`:active`. Avoid `:is()`, `:where()`, `:has()`.
  - `index.html`: strict tag nesting and only entities `amp`, `lt`, `gt`, `quot`, `apos`, `nbsp`, or numeric `&#...`.

## Known Gaps

- HTTP requests are unauthenticated; bind only to `127.0.0.1`.
