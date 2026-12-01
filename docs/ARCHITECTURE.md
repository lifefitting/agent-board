# Architecture

English | [简体中文](./ARCHITECTURE.zh-CN.md)

agent-board is a local, read-only dashboard for Antigravity (`agy`) `/swarm` sessions. One Bun process reads what `agy` and `git` already keep on disk, turns it into a snapshot, and streams that snapshot to a browser page.

**Platform: macOS only.** Windows is not supported and will not be.

## Data flow

```
 agy SQLite DB ─┐
 swarm brain   ─┼─▶ collectors ─▶ BoardSnapshot ─▶ HTTP + SSE ─▶ browser UI
 git worktrees ─┘     (read-only)   (hashed)        (server.ts)    (src/ui)
```

1. **Collect.** Three collectors read their source and never write to it.
2. **Assemble.** `collectBoardSnapshot` merges the results into one `BoardSnapshot` and hashes its content.
3. **Push.** The server sends a snapshot to each connected browser only when the hash changes.
4. **Render.** The page re-renders from the latest snapshot.

## Backend (`src/`)

| File | Role |
| :--- | :--- |
| `server.ts` | HTTP routes, SSE stream, polling, `Host`/`Origin` & `/api/open` validation, CLI entry point |
| `config.ts` | CLI flags and environment variables (CLI > env > defaults) |
| `types.ts` | Shared contracts, including `BoardSnapshot` |
| `collectors/agy.ts` | Agent tree from the `agy` SQLite database (opened read-only) |
| `collectors/swarm.ts` | Swarm members, handoff edges, and board events from the swarm brain files |
| `collectors/git.ts` | Worktrees, changed files, and conflicts via `git` (no index locks, 10 s timeout) |
| `collectors/index.ts` | Repo discovery, snapshot assembly, snapshot hash |

Repositories are discovered from the active swarms, so the board needs no configuration. A directory that is not a Git repository falls back to a list of recently changed files.

Antigravity keeps its database and brain files under a different `~/.gemini/` directory depending on how it was launched: `antigravity` (App and unified 2.6.0+), `antigravity-ide` (IDE mode), or `antigravity-cli` (standalone CLI). By default the board reads every one that exists and merges them; a conversation or swarm found in more than one keeps its most recent copy. `--db` narrows both the DB and its default `brain/` directory to a single location, while `--brain-dir` narrows only the `brain/` directory.

### Polling is demand-driven

The server collects once at startup. After that the poll timer runs **only while at least one browser is connected**, so an unwatched board spawns no `git` processes and reads no files. When a request arrives after an idle period (`/api/snapshot`, `/api/open`, or a new SSE connection), the server collects again first if the cached snapshot is older than one poll interval.

### HTTP API

| Route | Purpose |
| :--- | :--- |
| `GET /` | The page shell (`src/ui/index.html`) |
| `GET /ui/*` | Stylesheets and ES modules of the frontend |
| `GET /api/events` | SSE stream: a `snapshot` event on connect and on every change |
| `GET /api/snapshot` | The current snapshot as JSON |
| `GET /api/health` | Uptime, client count, last hash |
| `GET /api/ides` | IDEs detected on this machine |
| `POST /api/open` | Open a file in an IDE |

### Safety

- **Read-only.** Nothing is written to `agy` data or to any repository. SQLite is opened read-only (falling back to `?mode=ro&immutable=1` only when a closed WAL database has no `-shm` and an absent or empty `-wal`); `git` runs with `GIT_OPTIONAL_LOCKS=0` and a 10 s command timeout.
- **No shell.** Every process is started from an argv array.
- **`/api/open` is constrained.** Requires `Content-Type: application/json` (16 KB body limit). The IDE must be on an allow-list and detected as installed on this machine, paths reject control characters and a leading `-`, and the target file must resolve after `realpath` to an existing file inside a repository or worktree the board already knows (as must any optional `projectRoot` directory).
- **Local by default, with `Host` and `Origin` checks.** The server binds to `127.0.0.1`. Every route validates `Host` against loopback or the configured `host` (and the bound port when present, returning `403` on mismatch), and `/api/*` also rejects `Sec-Fetch-Site: cross-site`, `Origin: null`, and cross-origin or port-mismatched `Origin` headers (while allowing omitted `Origin` for CLI/curl). HTTP requests are unauthenticated, so do not expose the port.

## Frontend (`src/ui/`)

Plain ES modules and CSS, with no framework, build step, or third-party code. `index.html` holds only markup; it loads the stylesheets and `main.js` from `/ui/`.

| Folder | Contents | May import |
| :--- | :--- | :--- |
| `core/` | State, DOM references, selectors, formatting, storage | `core`, `i18n` |
| `i18n/` | English and Chinese messages, `t()` | `core`, `i18n` |
| `components/` | Reusable widgets: fullscreen button, panel toggle, toast, actor button, icons, `el()` | `components`, `core`, `i18n` |
| `layout/` | Fullscreen, collapsible panels, resizing, zoom | everything below `app` |
| `features/` | One module per screen area: workflow graph, timeline, agent tree, conflict radar, worktrees, … | everything below `app` |
| `app/` | Event wiring, SSE connection, language switching | everything except `main.js` |
| `main.js` | Boot sequence | everything |

**Rendering model.** A single `state` object holds the latest snapshot and the UI choices. Each feature exposes a render function that rebuilds its area from `state`. A new snapshot or a user action updates `state` and calls the affected render functions.

**No HTML strings.** All DOM is built with `createElement` and `textContent`, so board content can never be interpreted as markup.

**Fullscreen.** One value, `state.fullscreenPane`, decides which pane is fullscreen. `layout/fullscreen-model.js` maps it to what should be shown (pure logic); `layout/fullscreen.js` applies that to the DOM. Every pane's button is the same component, and the Swarm pane has a single button in its header for both the graph and the tree view, so it stays reachable when the pane is collapsed.

**Embedding.** `scripts/gen-ui-manifest.ts` generates `src/ui/manifest.ts`, which imports every frontend file as text. The CLI entry point hands that bundle to the server, and `bun build --compile` packs it into the single binary. Run `bun run gen:ui` after adding, removing, or renaming a file under `src/ui/`.

## Tests (`tests/`)

| Area | What is covered |
| :--- | :--- |
| `*.collector.test.ts` | Parsers and collectors, against real SQLite files and real Git repositories |
| `security.open.test.ts` | IDE detection, `Host`/`Origin` checks, and every `/api/open` rule |
| `snapshot.config.test.ts` | Snapshot hashing, configuration, SSE push |
| `ui.server.test.ts` | `/ui/*` routes, demand-driven polling, and the real program serving the frontend |
| `ui/*.test.js` | The frontend itself |

The UI tests boot the real `main.js` on a small in-repo fake DOM (`tests/ui/helpers/`) and drive it with clicks, key presses, and snapshots. Visibility is resolved from the real stylesheets, which is what lets them check, for example, that the fullscreen button is still on screen after a pane is collapsed. They also enforce the layering table above, the en/zh message parity, and the no-HTML-strings rule.

## Constraints

- No third-party dependencies: TypeScript and Bun built-ins only.
- Never write to `agy` data or to a monitored repository.
- No shell execution; no HTML-string DOM sinks; nothing loaded from another origin.
- macOS only.
