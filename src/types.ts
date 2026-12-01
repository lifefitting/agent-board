/**
 * Frozen shared contracts for agent-board.
 *
 * Owned by @architect (Phase 1). Downstream collectors, server, frontend, and
 * test suites build against these interfaces and protocol constants.
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface AppConfig {
  /** Local bind host (default: "127.0.0.1") */
  host: string;
  /** HTTP server port (default: 4399) */
  port: number;
  /** Resolved absolute path to the target git repository (fallback cwd when auto-discovering) */
  repoPath: string;
  /** True when `--repo` or `TARGET_REPO_PATH` was explicitly passed; false when defaulting to `cwd` */
  repoExplicit?: boolean;
  /** Resolved absolute path to the primary Antigravity conversation_summaries.db */
  dbPath: string;
  /**
   * Every conversation_summaries.db to observe and merge, primary first.
   * Defaults to `[dbPath]`. Without `--db`/`AGY_DB_PATH` this lists all default
   * Antigravity data directories (`~/.gemini/{antigravity,antigravity-ide,antigravity-cli}`).
   */
  dbPaths?: string[];
  /**
   * Resolved absolute path to the primary Antigravity brain root directory
   * containing `<root_conversation_id>/.system_generated/swarm/` files.
   * Defaults to `join(dirname(dbPath), "brain")`.
   */
  brainDir?: string;
  /**
   * Every brain root directory to observe and merge, primary first.
   * Defaults to `[brainDir]`, or `brain/` next to each of `dbPaths`.
   */
  brainDirs?: string[];
  /** Snapshot polling interval in milliseconds (default: 1500) */
  pollIntervalMs: number;
  /** SSE keep-alive heartbeat comment interval in milliseconds (default: 15000) */
  sseHeartbeatMs: number;
  /** SQLite read-only PRAGMA busy_timeout in milliseconds (default: 1000) */
  sqliteBusyTimeoutMs: number;
  /** Lookback window for recent Antigravity conversations in hours (default: 24) */
  lookbackHours: number;
}

// ---------------------------------------------------------------------------
// Antigravity Swarm Topology Contracts
// ---------------------------------------------------------------------------

/**
 * Normalized UI lifecycle state derived deterministically from
 * `conversation_summaries` columns (`killed`, `status`, `not_fully_idle`):
 * - `killed` is truthy (1 / true) -> "killed"
 * - `status` contains "RUNNING" -> "working"
 * - `status` contains "ERROR" or "FAILED" -> "error"
 * - `status` contains "WAITING" or "PENDING" -> "waiting"
 * - `status` contains "IDLE" and `not_fully_idle` is truthy -> "waiting"
 * - `status` contains "IDLE" and `not_fully_idle` is falsy -> "idle"
 * - `status` contains "CANCELED" / "CANCELLED" / "STOPPED" -> "killed"
 * - fallback -> "unknown"
 */
export type AgentStatus =
  | "working"
  | "waiting"
  | "idle"
  | "killed"
  | "error"
  | "unknown";

/** Derived hierarchy role in the swarm topology */
export type AgentRole = "coordinator" | "worker" | "standalone";

/**
 * Real row projection from `~/.gemini/<antigravity data dir>/conversation_summaries.db`
 * table `conversation_summaries` (optionally LEFT JOIN `conversation_parents`).
 */
export interface RawConversationSummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  step_count: number;
  /** UTC datetime string, e.g. "2026-11-28 15:32:40.251428+00:00" */
  last_modified_time: string;
  /** JSON-encoded array of file:// URIs, e.g. '["file:///path/to/repo"]' */
  workspace_uris: string;
  /** e.g. "CASCADE_RUN_STATUS_RUNNING" | "CASCADE_RUN_STATUS_IDLE" */
  status: string;
  agent_name: string;
  parent_conversation_id: string;
  nesting_depth: number;
  not_fully_idle: number | boolean;
  killed: number | boolean;
  last_user_input_time: string;
  app_data_dir: string;
  group_id: string;
  /** Optional fallback parent ID from conversation_parents.parent_id */
  fallback_parent_id?: string | null;
}

export interface AgentNode {
  /** Antigravity conversation UUID (`conversation_id`) */
  id: string;
  /** Display name (`agent_name` for workers; `title || preview || short id` for roots) */
  name: string;
  /** Swarm role: "coordinator" (root with children), "worker" (has parent/depth>0), or "standalone" */
  role: AgentRole;
  /** Normalized UI status */
  status: AgentStatus;
  /** Raw `status` string from SQLite */
  rawStatus: string;
  /** Parent conversation UUID, or null for root conversations */
  parentId: string | null;
  /** Tree depth from `nesting_depth` (0 = root, 1 = worker, 2+ = nested helper) */
  nestingDepth: number;
  /** Conversation title (usually populated on root conversations) */
  title: string;
  /** Executed step count (`step_count`) */
  stepCount: number;
  /** Raw `not_fully_idle` boolean */
  notFullyIdle: boolean;
  /** Raw `killed` boolean */
  killed: boolean;
  /** Decoded local filesystem workspace paths from `workspace_uris` */
  workspaces: string[];
  /** Normalized ISO-8601 UTC timestamp from `last_modified_time` */
  updatedAt: string;
  /** Epoch milliseconds parsed from `last_modified_time` */
  updatedAtMs: number;
  /** Recursive child agents in the swarm topology (empty array for leaf nodes) */
  children: AgentNode[];
}

// ---------------------------------------------------------------------------
// Native Swarm Collaboration Graph Contracts (v0.2)
// ---------------------------------------------------------------------------

/** Normalized wake mode from `<brainDir>/<rootId>/.system_generated/swarm/members.json` */
export type SwarmWakeMode = "working" | "mentions" | "anything" | "unknown";

/** Normalized workspace mode from `members.json` */
export type SwarmWorkspaceMode = "inherit" | "share" | "branch" | "unknown";

/**
 * Deterministic board event classification derived from `board.jsonl`:
 * 1. `kind === "brief"` -> `"brief"`
 * 2. First bracket tag immediately after leading `@mentions`:
 *    - `[done]` -> `"done"`
 *    - `[stall]` -> `"stall"`
 *    - `[blocked]` or `[error]` -> `"blocked"`
 * 3. No validated leading `@mentions` on line 1 -> `"broadcast"`
 * 4. Otherwise -> `"message"`
 */
export type SwarmEventKind =
  | "brief"
  | "done"
  | "stall"
  | "blocked"
  | "message"
  | "broadcast";

/** Default maximum sanitized single-line preview length for `SwarmEvent.summary` */
export const SWARM_SUMMARY_MAX_LENGTH = 140 as const;

/** Default maximum sanitized multi-line detail length for `SwarmEvent.detail` */
export const SWARM_DETAIL_MAX_LENGTH = 4000 as const;

/** Default maximum chronological board events retained per `SwarmGraph` */
export const SWARM_MAX_EVENTS = 100 as const;

export interface SwarmGoal {
  title: string;
  line: string;
}

/** Logical workstream / phase grouping from `plan.json.threads` */
export interface SwarmThread {
  id: string;
  title: string;
  goal: string;
  /** Ordered roster names assigned to this workstream (`plan.json.threads[].tasks`) */
  members: string[];
}

/**
 * Enriched swarm member node merging `members.json`, `plan.json`,
 * `conversation_summaries` (via `conversation_id`), optional `subagents/*.json`,
 * and Git worktree correlation.
 *
 * Status precedence (`mapSwarmMemberStatus`):
 * 1. `killed === true || phase.toUpperCase() === "KILLED"` -> `"killed"`
 *    (MUST precede `wakeMode`: killed workers keep stale `wake_mode: "working"`).
 * 2. `phase` contains `"ERROR"` or `"FAILED"` -> `"error"`.
 * 3. `wakeMode === "working"` -> `"working"`.
 * 4. `wakeMode === "mentions"` -> `"waiting"` if `lastNudgedSeq > lastReadSeq`
 *    or linked agent is absent / `notFullyIdle === true`; else `"idle"`.
 * 5. `wakeMode === "anything"` -> `"idle"`.
 * 6. Fallback -> linked `AgentNode.status ?? "unknown"`.
 */
export interface SwarmMemberNode {
  /** Roster name key from `members.json` (e.g. "coordinator", "architect") */
  name: string;
  /** Antigravity conversation UUID from `members.json`, or null */
  conversationId: string | null;
  /** Native swarm role */
  role: "coordinator" | "worker";
  /** Normalized live UI status (killed-first precedence) */
  status: AgentStatus;
  /** Raw `phase` from `members.json` (e.g. "RUNNING", "KILLED") */
  phase: string;
  /** Normalized `wake_mode` from `members.json` */
  wakeMode: SwarmWakeMode;
  /** Normalized `workspace_mode` from `members.json` */
  workspaceMode: SwarmWorkspaceMode;
  /** Active/applied model ID (`applied_model || model`) */
  model: string;
  /** Desired model ID (`desired_model || model`; differs from `model` during pending switch) */
  desiredModel: string;
  /** True when killed in `members.json` or SQLite */
  killed: boolean;
  /** One-line task description from `plan.json.tasks[name]`, or null */
  task: string | null;
  /** First matching `SwarmThread.id` containing this member, or null */
  threadId: string | null;
  /** `last_read_seq` from `members.json` */
  lastReadSeq: number;
  /** `last_nudged_seq` from `members.json` */
  lastNudgedSeq: number;
  /** `wait_since` from `members.json` */
  waitSince: number;
  /** Computed unread board posts: `Math.max(0, boardHead - lastReadSeq)` */
  unreadCount: number;
  /** Decoded local filesystem workspace paths */
  workspaces: string[];
  /** Correlated `WorktreeInfo.path` when workspace matches an observed git worktree, else null */
  matchedWorktreePath: string | null;
  /** Joined step count from `conversation_summaries` (0 if unavailable) */
  stepCount: number;
  /** Joined epoch ms `updatedAtMs` from `conversation_summaries` (0 if unavailable) */
  updatedAtMs: number;
}

/**
 * Aggregated directed communication / handoff edge derived from `SwarmEvent[]`.
 * Targets MUST come ONLY from validated leading `@mentions` on line 1 (never inline
 * body mentions) to prevent false edges from briefs and summaries.
 */
export interface SwarmEdge {
  /** Deterministic edge key: `${from}->${to}` */
  id: string;
  /** Sender roster name */
  from: string;
  /** Recipient roster name or "all" */
  to: string;
  /** Number of directed board posts along this edge */
  count: number;
  /** Highest board `seq` observed on this edge */
  lastSeq: number;
  /** Kind of the most recent post along this edge */
  lastKind: SwarmEventKind;
  /** Deduplicated sorted kinds observed along this edge */
  kinds: SwarmEventKind[];
  /** Raw local timestamp string of the most recent post */
  lastTime: string;
  /** Sanitized 1-line summary (<= 140 chars) of the most recent post */
  lastSummary: string;
  /** True for worker-to-worker edges (`from !== "coordinator" && to !== "coordinator" && to !== "all"`) */
  isPeerHandoff: boolean;
}

/** Sanitized chronological board post extracted from `board.jsonl` */
export interface SwarmEvent {
  /** 1-based monotonic board sequence number */
  seq: number;
  /** Sender roster name */
  from: string;
  /** Validated leading `@mentions` on line 1 (roster keys or "all"); empty for broadcasts */
  targets: string[];
  /** Classified event kind */
  kind: SwarmEventKind;
  /** Timestamp string from `board.jsonl` (note: local wall-clock time `YYYY-MM-DD HH:MM:SS`) */
  time: string;
  /** Sanitized single-line preview (<= 140 chars; leading `@mentions` and `[tags]` stripped) */
  summary: string;
  /**
   * Optional full sanitized multi-line message text preserved for the Live Handoff
   * Timeline detail inspector, normalized to `\n` line endings and capped at
   * `SWARM_DETAIL_MAX_LENGTH` chars (optional for backward compatibility).
   */
  detail?: string;
  /** Deduplicated ascending `#seq` back-references parsed from post text */
  refs: number[];
}

/** Complete collaboration graph for one native Antigravity swarm */
export interface SwarmGraph {
  /** Native swarm UUID from `swarm.json` (fallback: `rootConversationId`) */
  swarmId: string;
  /** Coordinator/root conversation UUID (parent directory under `brainDir`) */
  rootConversationId: string;
  /** Swarm title from `members.json.title` (fallback: `goal.title` or root conversation title) */
  title: string;
  /** Primary decoded workspace/repository path for this swarm, or null */
  repoPath: string | null;
  /** ISO-8601 UTC creation timestamp from `swarm.json.created_at` (or "") */
  createdAt: string;
  /** Highest board `seq` present in `board.jsonl` (0 if empty) */
  boardHead: number;
  /** Top-level swarm goal from `plan.json.goal`, or null */
  goal: SwarmGoal | null;
  /** Ordered workstreams from `plan.json.threads` */
  threads: SwarmThread[];
  /** Roster members (coordinator first, then alphabetical by `name`) */
  members: SwarmMemberNode[];
  /** Aggregated directed edges (sorted deterministically by `from`, `to`) */
  edges: SwarmEdge[];
  /** Chronological board events (sorted by `seq` ascending) */
  events: SwarmEvent[];
}

// ---------------------------------------------------------------------------
// Git Worktree & Conflict Radar Contracts
// ---------------------------------------------------------------------------

export type GitFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "unmerged"
  | "unknown";

export interface GitFileChange {
  /** Repo-relative POSIX path (key for cross-worktree conflict matching) */
  path: string;
  /** Absolute filesystem path inside this worktree (used for one-click IDE jump) */
  absolutePath: string;
  /** Raw two-character `git status --porcelain=v1` XY status code */
  porcelainCode: string;
  /** Normalized file change status */
  status: GitFileStatus;
  /** True when index column X indicates a staged change */
  staged: boolean;
  /** True when worktree column Y indicates an unstaged change */
  unstaged: boolean;
  /** Original repo-relative path for renamed/copied files */
  originalPath?: string;
}

export interface WorktreeInfo {
  /** Absolute filesystem path of the worktree root */
  path: string;
  /** Short display name (basename of path) */
  name: string;
  /** Checked-out branch name (short ref without refs/heads/), or null if detached/unborn */
  branch: string | null;
  /** Current HEAD commit SHA, or null if unborn */
  head: string | null;
  /** True if HEAD is detached */
  detached: boolean;
  /** True if this is a bare repository entry */
  bare: boolean;
  /** True if this is the main worktree (first entry in `git worktree list`) */
  isMain: boolean;
  /** True if the worktree is locked */
  locked: boolean;
  /** True if the worktree path is missing / prunable */
  prunable: boolean;
  /** Modified, staged, untracked, or unmerged files in this worktree */
  changes: GitFileChange[];
  /** Convenience flag: `changes.length > 0` */
  isDirty: boolean;
}

export type ConflictSeverity = "high" | "medium";
export type ConflictKind = "cross-worktree" | "git-unmerged";

export interface ConflictWorktreeRef {
  /** Absolute path of the worktree */
  worktreePath: string;
  /** Display name of the worktree */
  worktreeName: string;
  /** Branch name or null if detached */
  branch: string | null;
  /** Absolute path to the conflicting file in this worktree */
  absolutePath: string;
  /** Raw two-character porcelain status code in this worktree */
  porcelainCode: string;
  /** Normalized file change status in this worktree */
  status: GitFileStatus;
}

export interface ConflictAlert {
  /** Repo-relative POSIX path of the conflicting file */
  file: string;
  /** "high" for git unmerged conflicts or >= 3 worktrees; "medium" for 2 worktrees */
  severity: ConflictSeverity;
  /** "git-unmerged" if any worktree has unmerged conflict markers; otherwise "cross-worktree" */
  kind: ConflictKind;
  /** Worktrees involved in this conflict */
  worktrees: ConflictWorktreeRef[];
  /** Concise human-readable conflict description */
  message: string;
}

// ---------------------------------------------------------------------------
// Board Snapshot & Collector Contracts
// ---------------------------------------------------------------------------

export interface SourceStatus {
  ok: boolean;
  source: string;
  error?: string;
}

/** Recently modified workspace file entry for non-git fallback inspection */
export interface WorkspaceFileEntry {
  /** Repo-relative POSIX path */
  path: string;
  /** Absolute filesystem path for one-click IDE jump */
  absolutePath: string;
  /** File size in bytes */
  sizeBytes: number;
  /** ISO-8601 UTC last-modified timestamp */
  modifiedAt: string;
  /** Epoch milliseconds of last modification */
  modifiedAtMs: number;
}

/** Per-repository Git worktree and conflict snapshot for multi-repo session observation */
export interface RepoGitSnapshot {
  repoPath: string;
  worktrees: WorktreeInfo[];
  conflicts: ConflictAlert[];
  /** Optional recently modified files fallback when `worktrees.length === 0` */
  recentFiles?: WorkspaceFileEntry[];
  health: SourceStatus;
}

export interface BoardSummary {
  totalAgents: number;
  workingAgents: number;
  waitingAgents: number;
  idleAgents: number;
  killedAgents: number;
  errorAgents: number;
  totalWorktrees: number;
  dirtyWorktrees: number;
  totalConflicts: number;
}

export interface BoardSnapshot {
  /** ISO-8601 UTC timestamp when snapshot was produced */
  generatedAt: string;
  /** Epoch milliseconds when snapshot was produced */
  generatedAtMs: number;
  /** Deterministic content hash (excludes generatedAt/generatedAtMs) for SSE diffing */
  hash: string;
  /** Observed target repository path */
  repoPath: string;
  /** Observed Antigravity SQLite database path */
  dbPath: string;
  /**
   * Swarm topology forest (top-level root AgentNodes with recursive `children`).
   * Orphaned workers whose parent falls outside the lookback window are promoted
   * to top-level while preserving their `parentId`.
   */
  agents: AgentNode[];
  /** Discovered git worktrees and their dirty files */
  worktrees: WorktreeInfo[];
  /** Detected cross-worktree and unmerged file conflicts */
  conflicts: ConflictAlert[];
  /** Optional recently modified files fallback for the primary repo when `worktrees.length === 0` */
  recentFiles?: WorkspaceFileEntry[];
  /**
   * Optional native Antigravity swarm collaboration graphs discovered under
   * `<brainDir>/<rootId>/.system_generated/swarm/` (v0.2, backward-compatible).
   */
  swarms?: SwarmGraph[];
  /**
   * Optional map of per-repository Git snapshots keyed by normalized `repoPath`
   * covering all auto-discovered active Swarm repositories (plus configured fallback repo).
   */
  repos?: Record<string, RepoGitSnapshot>;
  /**
   * True when `--repo`/`TARGET_REPO_PATH` was not explicitly provided and primary
   * `repoPath`/`worktrees`/`conflicts` were auto-selected from an active Swarm session.
   */
  repoAutoDetected?: boolean;
  /** Precomputed summary counters for dashboard header KPIs */
  summary: BoardSummary;
  /** Non-fatal health status for each read-only collector */
  health: {
    agy: SourceStatus;
    git: SourceStatus;
    swarm?: SourceStatus;
  };
}

export interface CollectorOutput<T> {
  data: T;
  health: SourceStatus;
}

/** Generic read-only collector interface */
export interface Collector<T> {
  readonly name: string;
  collect(): Promise<CollectorOutput<T>>;
}

/**
 * Antigravity read-only SQLite collector contract.
 * Implementations MUST open SQLite strictly with `{ readonly: true }` and
 * execute `PRAGMA busy_timeout = <busyTimeoutMs>` (default 1000).
 */
export interface AgentCollector extends Collector<AgentNode[]> {
  readonly name: string;
  collect(): Promise<CollectorOutput<AgentNode[]>>;
}

export interface GitWorktreeData {
  worktrees: WorktreeInfo[];
  conflicts: ConflictAlert[];
}

/** Git worktree & conflict radar collector contract */
export interface WorktreeCollector extends Collector<GitWorktreeData> {
  readonly name: string;
  collect(): Promise<CollectorOutput<GitWorktreeData>>;
}

export interface AgyCollectorOptions {
  dbPath: string;
  /**
   * Every DB to read and merge into one forest. Defaults to `[dbPath]`.
   * Missing files are skipped as long as at least one of them exists.
   */
  dbPaths?: readonly string[];
  busyTimeoutMs?: number;
  lookbackHours?: number;
  /** Optional clock provider for deterministic unit tests */
  nowMs?: () => number;
}

export interface GitWorktreeCollectorOptions {
  repoPath: string;
  /** Maximum duration in milliseconds for each git subprocess (default: 10000) */
  commandTimeoutMs?: number;
  /** Optional git binary path override (default: "git"; mainly for tests) */
  gitBin?: string;
}

export interface SwarmCollectorOptions {
  /** Path to Antigravity brain root directory (e.g. `~/.gemini/antigravity/brain`) */
  brainDir: string;
  /**
   * Every brain root directory to scan and merge. Defaults to `[brainDir]`.
   * Missing directories are skipped as long as at least one of them exists.
   */
  brainDirs?: readonly string[];
  /** Optional AgentNode forest for root discovery & member enrichment */
  agents?: readonly AgentNode[];
  /** Optional Git worktrees for `matchedWorktreePath` correlation */
  worktrees?: readonly WorktreeInfo[];
  /** Maximum chronological events retained per swarm (default: SWARM_MAX_EVENTS = 100) */
  maxEvents?: number;
  /** Maximum sanitized 1-line summary length (default: SWARM_SUMMARY_MAX_LENGTH = 140) */
  maxSummaryLength?: number;
  /** Maximum sanitized multi-line detail length (default: SWARM_DETAIL_MAX_LENGTH = 4000) */
  maxDetailLength?: number;
}

export interface SwarmCollectContext {
  agents?: readonly AgentNode[];
  worktrees?: readonly WorktreeInfo[];
  /** Optional per-repository worktree lists for multi-repo `matchedWorktreePath` correlation */
  worktreesByRepo?: Readonly<Record<string, readonly WorktreeInfo[]>>;
}

/**
 * Out-of-band read-only collector for native Antigravity swarm collaboration graphs.
 * Strictly reads `<brainDir>/<rootId>/.system_generated/swarm/{swarm.json,members.json,plan.json,board.jsonl}`
 * and optional `<brainDir>/<rootId>/.system_generated/subagents/*.json` with zero writes.
 * MUST tolerate missing directories, missing optional files, and torn/partial last JSONL lines.
 */
export interface SwarmCollector extends Collector<SwarmGraph[]> {
  readonly name: string;
  collect(context?: SwarmCollectContext): Promise<CollectorOutput<SwarmGraph[]>>;
}

export interface SnapshotHashInput {
  repoPath: string;
  dbPath: string;
  agents: AgentNode[];
  worktrees: WorktreeInfo[];
  conflicts: ConflictAlert[];
  recentFiles?: WorkspaceFileEntry[];
  swarms?: SwarmGraph[];
  repos?: Record<string, RepoGitSnapshot>;
  health: BoardSnapshot["health"];
}

export interface BoardSnapshotCollectors {
  agyCollector?: AgentCollector;
  gitCollector?: WorktreeCollector;
  /** Optional factory for multi-repo Git collection across auto-discovered Swarm repositories */
  createGitCollector?: (repoPath: string) => WorktreeCollector;
  swarmCollector?: SwarmCollector;
  nowMs?: () => number;
}

/**
 * Concrete exports required from `src/collectors/swarm.ts` & re-exported by `src/collectors/index.ts`:
 * - `export class LocalSwarmCollector implements SwarmCollector`
 *     constructor(options: SwarmCollectorOptions)
 * - `export function extractLeadingMentions(text: string, rosterNames: ReadonlySet<string>): string[]`
 *     Parses ONLY leading `@mentions` on line 1 (`/^((?:@[a-z0-9_-]+[\s,;:]*)+)/i`)
 *     validated against `rosterNames` (case-insensitive) or `"all"`, preserving order & deduplicating.
 * - `export function parseBoardEventLine(line: string, rosterNames: ReadonlySet<string>, maxSummaryLength?: number, maxDetailLength?: number): SwarmEvent | null`
 *     Safely parses one NDJSON line from `board.jsonl` (returns `null` on blank/corrupt/partial line),
 *     applies leading-mention target extraction, event-kind precedence (`brief` > `[done]`/`[stall]`/`[blocked]`/`[error]` > `broadcast` > `message`),
 *     `#(\d+)` back-reference extraction, single-line sanitized `summary` truncation (<= `SWARM_SUMMARY_MAX_LENGTH` = 140 chars),
 *     and multi-line `\n`-normalized sanitized `detail` truncation (<= `SWARM_DETAIL_MAX_LENGTH` = 4000 chars).
 * - `export function buildSwarmEdges(events: readonly SwarmEvent[]): SwarmEdge[]`
 *     Aggregates directed `(from -> to)` edges across events with `isPeerHandoff` flag and deterministic sort.
 * - `export function mapSwarmMemberStatus(member: { killed: boolean; phase: string; wakeMode: SwarmWakeMode; lastReadSeq: number; lastNudgedSeq: number }, linkedAgent?: Pick<AgentNode, "status" | "notFullyIdle"> | null): AgentStatus`
 *     Applies killed-first status precedence (killed workers keep stale `wake_mode: "working"`).
 * - Optional helper `correlateSwarmWorktrees(swarms, worktreesByRepo)` (or `SwarmCollectContext.worktreesByRepo`)
 *     to bind each member's `matchedWorktreePath` across all discovered repositories in `BoardSnapshot.repos`.
 *
 * Concrete exports required from `src/collectors/index.ts`:
 * - `export class AgyCollector implements AgentCollector`
 *     constructor(options: AgyCollectorOptions)
 * - `export class GitWorktreeCollector implements WorktreeCollector`
 *     constructor(options: GitWorktreeCollectorOptions)
 * - `export class LocalSwarmCollector implements SwarmCollector`
 *     constructor(options: SwarmCollectorOptions)
 * - `export { extractLeadingMentions, parseBoardEventLine, buildSwarmEdges, mapSwarmMemberStatus }`
 * - `export function scanRecentWorkspaceFiles(repoPath: string, options?: { limit?: number; maxDepth?: number; maxEntries?: number }): WorkspaceFileEntry[]`
 *     Strictly read-only non-git workspace scan using `lstatSync` (never follows symlinks, skips heavy/metadata dirs),
 *     returning top recently modified regular files sorted by `modifiedAtMs` desc, `path` asc.
 * - `export function computeSnapshotHash(input: SnapshotHashInput): string`
 *     (includes `recentFiles`, `swarms`, and `repos` when defined so SSE updates whenever workspace, swarm, or multi-repo git state changes)
 * - `export function collectBoardSnapshot(config: AppConfig, deps?: BoardSnapshotCollectors): Promise<BoardSnapshot>`
 */

// ---------------------------------------------------------------------------
// HTTP & SSE Protocol Contracts
// ---------------------------------------------------------------------------

/**
 * SSE endpoint: `GET /api/events`
 * Response headers:
 * - `Content-Type: text/event-stream; charset=utf-8`
 * - `Cache-Control: no-cache, no-transform`
 * - `Connection: keep-alive`
 * - `X-Accel-Buffering: no`
 *
 * Frame format (pushed immediately on connect and whenever `snapshot.hash` changes):
 *   event: snapshot\n
 *   id: <snapshot.hash>\n
 *   data: <JSON.stringify(snapshot)>\n\n
 *
 * Keep-alive heartbeat (every `config.sseHeartbeatMs`, default 15000ms):
 *   : keep-alive\n\n
 */
export const SSE_EVENT_SNAPSHOT = "snapshot" as const;

export const ALLOWED_IDES = [
  "cursor",
  "vscode",
  "xcode",
  "idea",
  "antigravity",
  "zed",
  "windsurf",
  "webstorm",
] as const;
export type SupportedIde = (typeof ALLOWED_IDES)[number];

/** How a local IDE CLI binary was detected (`"path"` via PATH, `"app"` via macOS .app bundle, or `null` if absent) */
export type IdeDetectionSource = "path" | "app" | null;

/**
 * Local IDE detection entry returned by `GET /api/ides`.
 *
 * Standard PATH commands & macOS `.app` bundle fallback paths:
 * - `cursor` ("Cursor"): PATH `cursor`, `.app`:
 *     `/Applications/Cursor.app/Contents/Resources/app/bin/cursor`,
 *     `~/Applications/Cursor.app/Contents/Resources/app/bin/cursor`
 * - `vscode` ("VS Code"): PATH `code`, `.app`:
 *     `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`,
 *     `~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`,
 *     `/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders`
 * - `xcode` ("Xcode"): **TRUE INSTALL CHECK REQUIRED** — `/usr/bin/xed` is always
 *     present as a macOS CLT stub even without Xcode! Only report `installed: true`
 *     when an actual Xcode bundle exists:
 *     `/Applications/Xcode.app/Contents/Developer/usr/bin/xed`,
 *     `~/Applications/Xcode.app/Contents/Developer/usr/bin/xed`, or
 *     `/Applications/Xcode-beta.app/Contents/Developer/usr/bin/xed`
 *     (or `<xcode-select -p>/usr/bin/xed` pointing inside a `.app` bundle).
 * - `idea` ("IntelliJ IDEA"): PATH `idea`, `.app`/Toolbox:
 *     `/Applications/IntelliJ IDEA.app/Contents/MacOS/idea`,
 *     `/Applications/IntelliJ IDEA CE.app/Contents/MacOS/idea`,
 *     `/Applications/IntelliJ IDEA Ultimate.app/Contents/MacOS/idea`,
 *     `~/Applications/IntelliJ IDEA.app/Contents/MacOS/idea`,
 *     `~/Applications/IntelliJ IDEA CE.app/Contents/MacOS/idea`,
 *     `~/Library/Application Support/JetBrains/Toolbox/scripts/idea`
 * - `antigravity` ("Antigravity"): PATH `antigravity` (NOT `agy`, which is the terminal CLI), `.app`:
 *     `/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity`,
 *     `~/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity`
 * - `zed` ("Zed"): PATH `zed`, `.app`:
 *     `/Applications/Zed.app/Contents/MacOS/cli`,
 *     `~/Applications/Zed.app/Contents/MacOS/cli`,
 *     `/Applications/Zed Preview.app/Contents/MacOS/cli`
 * - `windsurf` ("Windsurf"): PATH `windsurf`, `.app`:
 *     `/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf`,
 *     `~/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf`
 * - `webstorm` ("WebStorm"): PATH `webstorm`, `.app`/Toolbox:
 *     `/Applications/WebStorm.app/Contents/MacOS/webstorm`,
 *     `~/Applications/WebStorm.app/Contents/MacOS/webstorm`,
 *     `~/Library/Application Support/JetBrains/Toolbox/scripts/webstorm`
 */
export interface DetectedIde {
  id: SupportedIde;
  label: string;
  installed: boolean;
  binaryPath: string | null;
  source: IdeDetectionSource;
}

/**
 * Response contract for `GET /api/ides`:
 * - Returns all 8 `ALLOWED_IDES` in canonical priority order with live detection status.
 * - `defaultIde` is the first IDE in `ides` with `installed === true` (or `null` if none).
 */
export interface DetectedIdesResponse {
  ides: DetectedIde[];
  defaultIde: SupportedIde | null;
}

/** Maximum accepted 1-based line number for `POST /api/open` */
export const MAX_OPEN_LINE = 1_000_000;

/**
 * Request contract for `POST /api/open`
 *
 * Security validation rules enforced by server:
 * 1. `ide` MUST strictly match one of `ALLOWED_IDES` -> else HTTP 400 (`INVALID_IDE`).
 * 2. `file` MUST be a non-empty string with no NUL/control chars (`\x00-\x1f`, `\x7f`)
 *    and MUST NOT start with `-` -> else HTTP 400 (`INVALID_PATH`).
 * 3. `line`, when provided, MUST be a safe integer in `[1, MAX_OPEN_LINE]` (default `1`)
 *    -> else HTTP 400 (`INVALID_LINE`).
 * 4. Resolve `file` (absolute or relative to `config.repoPath`), verify it exists as a
 *    regular file (`404 FILE_NOT_FOUND` if missing or not a file), and canonicalize via
 *    `realpathSync` (both target file and allowed roots) to prevent symlink/traversal escape.
 * 5. Canonical target path MUST reside strictly inside an allowed root
 *    (`config.repoPath`, any discovered `WorktreeInfo.path`, or any worktree/repo root
 *    in `BoardSnapshot.repos`) -> else HTTP 403 (`PATH_OUTSIDE_ALLOWED_ROOTS`).
 * 6. `projectRoot` resolution & validation:
 *    - When omitted: server auto-derives the deepest (longest-path) canonical allowed root
 *      containing `canonicalFile`.
 *    - When supplied: MUST be a non-empty string with no NUL/control chars and MUST NOT
 *      start with `-` (`400 INVALID_PATH`), MUST resolve via `realpathSync` to an existing
 *      directory inside `allowedRoots` (`403 PATH_OUTSIDE_ALLOWED_ROOTS` if outside), AND
 *      MUST contain `canonicalFile` (`400 INVALID_PATH` if not an ancestor of `canonicalFile`).
 * 7. Invoke IDE strictly via `Bun.spawn` argv arrays (NEVER shell interpolation), using
 *    detected `binaryPath` (fallback to canonical CLI name):
 *    - `cursor` / `vscode` / `antigravity` / `windsurf` (VS Code family):
 *        with projectRoot:    `[bin, projectRoot, "--goto", `${file}:${line}`]`
 *        without projectRoot: `[bin, "--goto", `${file}:${line}`]`
 *    - `zed`:
 *        with projectRoot:    `[bin, projectRoot, `${file}:${line}`]`
 *        without projectRoot: `[bin, `${file}:${line}`]`
 *    - `idea` / `webstorm` (JetBrains family):
 *        with projectRoot:    `[bin, projectRoot, "--line", String(line), file]`
 *        without projectRoot: `[bin, "--line", String(line), file]`
 *    - `xcode` (`xed`):
 *        with projectRoot:    2-step `commands`:
 *          `[[bin, projectRoot], [bin, "-l", String(line), file]]`
 *          (opens plain directories OR `.xcodeproj`/`.xcworkspace`/`Package.swift` cleanly,
 *          then jumps to `file:line`; `command` returns primary/last `[bin, "-l", String(line), file]`)
 *        without projectRoot: `[bin, "-l", String(line), file]`
 */
export interface OpenFileRequest {
  ide: SupportedIde;
  file: string;
  /** Optional 1-based line number (defaults to 1) */
  line?: number;
  /** Optional project/worktree root folder to open alongside `file` (auto-derived if omitted) */
  projectRoot?: string;
}

export type OpenFileErrorCode =
  | "INVALID_JSON"
  | "INVALID_IDE"
  | "INVALID_PATH"
  | "PATH_OUTSIDE_ALLOWED_ROOTS"
  | "FILE_NOT_FOUND"
  | "INVALID_LINE"
  | "SPAWN_FAILED";

export interface OpenFileSuccessResponse {
  ok: true;
  ide: SupportedIde;
  file: string;
  line: number;
  /** Canonical project/worktree root folder opened with `file` */
  projectRoot?: string;
  /** Primary (or final) argv command executed (kept for backward compatibility) */
  command: string[];
  /** Full ordered list of argv commands executed (e.g. 2-step folder + file jump for Xcode) */
  commands?: string[][];
}

export interface OpenFileErrorResponse {
  ok: false;
  code: OpenFileErrorCode;
  error: string;
}

export type OpenFileResponse = OpenFileSuccessResponse | OpenFileErrorResponse;

/** Response contract for `GET /api/health` */
export interface HealthResponse {
  ok: true;
  uptimeMs: number;
  clients: number;
  lastHash: string | null;
  repoPath: string;
  dbPath: string;
}
