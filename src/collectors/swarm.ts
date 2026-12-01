import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LOOKBACK_HOURS } from "../config.ts";
import {
  SWARM_DETAIL_MAX_LENGTH,
  SWARM_MAX_EVENTS,
  SWARM_SUMMARY_MAX_LENGTH,
  type AgentNode,
  type AgentStatus,
  type CollectorOutput,
  type SwarmCollectContext,
  type SwarmCollector,
  type SwarmCollectorOptions,
  type SwarmEdge,
  type SwarmEvent,
  type SwarmEventKind,
  type SwarmGoal,
  type SwarmGraph,
  type SwarmMemberNode,
  type SwarmThread,
  type SwarmWakeMode,
  type SwarmWorkspaceMode,
  type WorktreeInfo,
} from "../types.ts";
import { parseUtcTimestamp } from "./agy.ts";

const LEADING_MENTIONS_REGEX = /^((?:@[a-z0-9_-]+(?=$|[\s,;:])[\s,;:]*)+)/i;
const SINGLE_MENTION_REGEX = /@([a-z0-9_-]+)/gi;
const LEADING_TAG_REGEX = /^\[(done|stall|blocked|error)\](?:[\s:;-]*)/i;
const SEQ_REF_REGEX = /(?:^|[^\w])#(\d+)\b/g;
const SAFE_CONVERSATION_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

function isSafeConversationId(value: string): boolean {
  return (
    value !== "." &&
    value !== ".." &&
    SAFE_CONVERSATION_ID_REGEX.test(value)
  );
}

export interface LocalSwarmCollectorOptions extends SwarmCollectorOptions {
  /** Optional lookback window in hours for filtering inactive swarms (default: 24) */
  lookbackHours?: number;
  /** Optional clock provider for deterministic unit tests */
  nowMs?: () => number;
}

interface RawSwarmMemberRecord {
  conversation_id?: unknown;
  role?: unknown;
  phase?: unknown;
  wake_mode?: unknown;
  workspace_mode?: unknown;
  model?: unknown;
  desired_model?: unknown;
  applied_model?: unknown;
  killed?: unknown;
  wait_since?: unknown;
  last_read_seq?: unknown;
  last_nudged_seq?: unknown;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nonNegativeInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.floor(parsed));
    }
  }
  return 0;
}

function toBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    return lower === "1" || lower === "true";
  }
  return false;
}

function normalizeWakeMode(value: unknown): SwarmWakeMode {
  if (typeof value !== "string") return "unknown";
  const lower = value.trim().toLowerCase();
  if (lower === "working" || lower === "mentions" || lower === "anything") {
    return lower;
  }
  return "unknown";
}

function normalizeWorkspaceMode(value: unknown): SwarmWorkspaceMode {
  if (typeof value !== "string") return "unknown";
  const lower = value.trim().toLowerCase();
  if (lower === "inherit" || lower === "share" || lower === "branch") {
    return lower;
  }
  return "unknown";
}

function decodeWorkspaceUriList(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of items) {
    if (typeof item !== "string") continue;
    const entry = item.trim();
    if (entry.length === 0) continue;

    let decoded = entry;
    if (entry.toLowerCase().startsWith("file://")) {
      try {
        decoded = fileURLToPath(entry);
      } catch {
        try {
          decoded = decodeURIComponent(entry.slice("file://".length));
        } catch {
          decoded = entry.slice("file://".length);
        }
      }
    }

    if (decoded.length > 0 && !seen.has(decoded)) {
      seen.add(decoded);
      result.push(decoded);
    }
  }

  return result;
}

function stripTrailingSeparators(inputPath: string): string {
  const resolved = resolve(inputPath);
  if (resolved.length > 1 && resolved.endsWith(sep)) {
    return resolved.slice(0, -1);
  }
  return resolved;
}

function canonicalizePathSafe(inputPath: string): string {
  const normalized = stripTrailingSeparators(inputPath);
  try {
    return stripTrailingSeparators(realpathSync(normalized));
  } catch {
    return normalized;
  }
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  if (root === sep) return candidate.startsWith(sep);
  return candidate.startsWith(`${root}${sep}`);
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getMtimeMsSafe(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function isDirectorySafe(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function flattenAgentForest(agents: readonly AgentNode[]): Map<string, AgentNode> {
  const map = new Map<string, AgentNode>();
  const walk = (nodes: readonly AgentNode[]): void => {
    for (const node of nodes) {
      if (map.has(node.id)) continue;
      map.set(node.id, node);
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(agents);
  return map;
}

function sanitizeSummary(raw: string, maxLength: number): string {
  const clean = raw
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (maxLength <= 0) {
    return "";
  }
  if (clean.length <= maxLength) {
    return clean;
  }
  if (maxLength === 1) {
    return clean.slice(0, 1);
  }
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

function sanitizeDetail(raw: string, maxLength: number): string {
  const clean = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .trim();

  if (maxLength <= 0) {
    return "";
  }
  if (clean.length <= maxLength) {
    return clean;
  }
  if (maxLength === 1) {
    return clean.slice(0, 1);
  }
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

function extractSeqRefs(text: string, selfSeq: number): number[] {
  const refs = new Set<number>();
  SEQ_REF_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SEQ_REF_REGEX.exec(text)) !== null) {
    const digits = match[1];
    if (!digits) continue;
    const num = Number.parseInt(digits, 10);
    if (Number.isSafeInteger(num) && num > 0 && num !== selfSeq) {
      refs.add(num);
    }
  }
  return Array.from(refs).sort((a, b) => a - b);
}

/**
 * Parses ONLY leading `@mentions` on line 1 (`/^((?:@[a-z0-9_-]+[\s,;:]*)+)/i`)
 * validated against `rosterNames` (case-insensitive) or `"all"`, preserving
 * order and deduplicating. Inline body mentions are strictly ignored.
 */
export function extractLeadingMentions(
  text: string,
  rosterNames: ReadonlySet<string>,
): string[] {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }

  const line1 = (text.split(/\r?\n/, 1)[0] ?? "").trimStart();
  const leadingMatch = LEADING_MENTIONS_REGEX.exec(line1);
  if (!leadingMatch || !leadingMatch[1]) {
    return [];
  }

  const canonicalLookup = new Map<string, string>();
  for (const name of rosterNames) {
    const trimmed = name.trim();
    if (trimmed.length > 0) {
      canonicalLookup.set(trimmed.toLowerCase(), trimmed);
    }
  }
  canonicalLookup.set("all", "all");

  const targets: string[] = [];
  const seen = new Set<string>();
  SINGLE_MENTION_REGEX.lastIndex = 0;
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = SINGLE_MENTION_REGEX.exec(leadingMatch[1])) !== null) {
    const rawName = tokenMatch[1];
    if (!rawName) continue;
    const canonical = canonicalLookup.get(rawName.toLowerCase());
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      targets.push(canonical);
    }
  }

  return targets;
}

/**
 * Safely parses one NDJSON line from `board.jsonl`.
 * Returns `null` on blank, partial, or malformed JSON lines.
 */
export function parseBoardEventLine(
  line: string,
  rosterNames: ReadonlySet<string>,
  maxSummaryLength: number = SWARM_SUMMARY_MAX_LENGTH,
  maxDetailLength: number = SWARM_DETAIL_MAX_LENGTH,
): SwarmEvent | null {
  const trimmedLine = line.trim();
  if (trimmedLine.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmedLine);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    return null;
  }

  const rawSeq = parsed.seq;
  if (
    typeof rawSeq !== "number" ||
    !Number.isFinite(rawSeq) ||
    rawSeq <= 0 ||
    !Number.isInteger(rawSeq)
  ) {
    return null;
  }

  const from = nonEmptyString(parsed.agent);
  if (from === null) {
    return null;
  }

  const rawText = typeof parsed.text === "string" ? parsed.text : null;
  if (rawText === null) {
    return null;
  }

  const time = typeof parsed.time === "string" ? parsed.time.trim() : "";
  const rawKind =
    typeof parsed.kind === "string" ? parsed.kind.trim().toLowerCase() : "";

  const targets = extractLeadingMentions(rawText, rosterNames);

  // Strip validated leading line-1 @mentions before checking for leading [tag]
  // and generating the clean single-line summary.
  let remainder = rawText.trimStart();
  if (targets.length > 0) {
    const lineBreakIdx = remainder.search(/\r?\n/);
    const firstLine =
      lineBreakIdx >= 0 ? remainder.slice(0, lineBreakIdx) : remainder;
    const restLines = lineBreakIdx >= 0 ? remainder.slice(lineBreakIdx) : "";
    const leadingMatch = LEADING_MENTIONS_REGEX.exec(firstLine);
    if (leadingMatch && leadingMatch[1]) {
      remainder = `${firstLine.slice(leadingMatch[1].length)}${restLines}`.trimStart();
    }
  }

  let tagKind: SwarmEventKind | null = null;
  const tagMatch = LEADING_TAG_REGEX.exec(remainder);
  if (tagMatch && tagMatch[1]) {
    const tag = tagMatch[1].toLowerCase();
    if (tag === "done") {
      tagKind = "done";
    } else if (tag === "stall") {
      tagKind = "stall";
    } else if (tag === "blocked" || tag === "error") {
      tagKind = "blocked";
    }
    remainder = remainder.slice(tagMatch[0].length).trimStart();
  }

  let kind: SwarmEventKind;
  if (rawKind === "brief") {
    kind = "brief";
  } else if (tagKind !== null) {
    kind = tagKind;
  } else if (targets.length === 0) {
    kind = "broadcast";
  } else {
    kind = "message";
  }

  const summaryLimit =
    Number.isFinite(maxSummaryLength) && maxSummaryLength > 0
      ? Math.floor(maxSummaryLength)
      : SWARM_SUMMARY_MAX_LENGTH;

  const detailLimit =
    Number.isFinite(maxDetailLength) && maxDetailLength > 0
      ? Math.floor(maxDetailLength)
      : SWARM_DETAIL_MAX_LENGTH;

  return {
    seq: rawSeq,
    from,
    targets,
    kind,
    time,
    summary: sanitizeSummary(remainder, summaryLimit),
    detail: sanitizeDetail(rawText, detailLimit),
    refs: extractSeqRefs(rawText, rawSeq),
  };
}

/**
 * Aggregates directed `(from -> to)` collaboration edges across board events.
 * Skips self-loops (`from === to`) and sorts deterministically by `from`, `to`.
 */
export function buildSwarmEdges(events: readonly SwarmEvent[]): SwarmEdge[] {
  const orderedEvents = [...events].sort((a, b) => a.seq - b.seq);

  interface EdgeAccumulator {
    id: string;
    from: string;
    to: string;
    count: number;
    lastSeq: number;
    lastKind: SwarmEventKind;
    kinds: Set<SwarmEventKind>;
    lastTime: string;
    lastSummary: string;
    isPeerHandoff: boolean;
  }

  const edgeMap = new Map<string, EdgeAccumulator>();

  for (const event of orderedEvents) {
    if (event.targets.length === 0) continue;

    const seenTargets = new Set<string>();
    for (const target of event.targets) {
      if (!target || target === event.from || seenTargets.has(target)) {
        continue;
      }
      seenTargets.add(target);

      const id = `${event.from}->${target}`;
      const existing = edgeMap.get(id);
      if (!existing) {
        edgeMap.set(id, {
          id,
          from: event.from,
          to: target,
          count: 1,
          lastSeq: event.seq,
          lastKind: event.kind,
          kinds: new Set<SwarmEventKind>([event.kind]),
          lastTime: event.time,
          lastSummary: event.summary,
          isPeerHandoff:
            event.from !== "coordinator" &&
            target !== "coordinator" &&
            target !== "all",
        });
      } else {
        existing.count += 1;
        existing.kinds.add(event.kind);
        if (event.seq >= existing.lastSeq) {
          existing.lastSeq = event.seq;
          existing.lastKind = event.kind;
          existing.lastTime = event.time;
          existing.lastSummary = event.summary;
        }
      }
    }
  }

  const edges: SwarmEdge[] = Array.from(edgeMap.values()).map((acc) => ({
    id: acc.id,
    from: acc.from,
    to: acc.to,
    count: acc.count,
    lastSeq: acc.lastSeq,
    lastKind: acc.lastKind,
    kinds: Array.from(acc.kinds).sort(compareStrings),
    lastTime: acc.lastTime,
    lastSummary: acc.lastSummary,
    isPeerHandoff: acc.isPeerHandoff,
  }));

  edges.sort((a, b) => {
    const byFrom = compareStrings(a.from, b.from);
    if (byFrom !== 0) return byFrom;
    return compareStrings(a.to, b.to);
  });

  return edges;
}

/**
 * Maps native swarm member state + optional linked SQLite agent to `AgentStatus`
 * using strict killed-first precedence (killed workers keep stale `wake_mode: "working"`).
 */
export function mapSwarmMemberStatus(
  member: {
    killed: boolean;
    phase: string;
    wakeMode: SwarmWakeMode;
    lastReadSeq: number;
    lastNudgedSeq: number;
  },
  linkedAgent?: Pick<AgentNode, "status" | "notFullyIdle"> | null,
): AgentStatus {
  const upperPhase = (member.phase ?? "").toUpperCase();

  if (member.killed === true || upperPhase === "KILLED") {
    return "killed";
  }

  if (upperPhase.includes("ERROR") || upperPhase.includes("FAILED")) {
    return "error";
  }

  if (member.wakeMode === "working") {
    return "working";
  }

  if (member.wakeMode === "mentions") {
    if (
      member.lastNudgedSeq > member.lastReadSeq ||
      linkedAgent === undefined ||
      linkedAgent === null ||
      linkedAgent.notFullyIdle === true
    ) {
      return "waiting";
    }
    return "idle";
  }

  if (member.wakeMode === "anything") {
    return "idle";
  }

  return linkedAgent?.status ?? "unknown";
}

interface WorktreeCandidate {
  path: string;
  normalized: string;
  canonical: string;
  repoKey: string | null;
}

function buildWorktreeCandidates(
  worktrees: readonly WorktreeInfo[],
  repoKey: string | null = null,
): WorktreeCandidate[] {
  return worktrees
    .filter((wt) => wt.path.trim().length > 0)
    .map((wt) => ({
      path: wt.path,
      normalized: stripTrailingSeparators(wt.path),
      canonical: canonicalizePathSafe(wt.path),
      repoKey,
    }));
}

function matchBestWorktreeCandidate(
  workspaces: readonly string[],
  candidates: readonly WorktreeCandidate[],
): WorktreeCandidate | null {
  if (workspaces.length === 0 || candidates.length === 0) {
    return null;
  }

  let bestCandidate: WorktreeCandidate | null = null;
  let bestScore = -1;

  for (const ws of workspaces) {
    if (ws.trim().length === 0) continue;
    const wsNorm = stripTrailingSeparators(ws);
    const wsCanon = canonicalizePathSafe(ws);

    for (const candidate of candidates) {
      const matched =
        isPathInsideRoot(wsNorm, candidate.normalized) ||
        isPathInsideRoot(wsCanon, candidate.canonical);
      if (matched) {
        const score = Math.max(
          candidate.normalized.length,
          candidate.canonical.length,
        );
        if (
          score > bestScore ||
          (score === bestScore &&
            bestCandidate !== null &&
            compareStrings(candidate.path, bestCandidate.path) < 0)
        ) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }
    }
  }

  return bestCandidate;
}

function matchBestWorktree(
  workspaces: readonly string[],
  candidates: readonly WorktreeCandidate[],
): string | null {
  return matchBestWorktreeCandidate(workspaces, candidates)?.path ?? null;
}

/**
 * Pure multi-repo worktree correlation helper.
 * For each swarm, prioritizes `worktreesByRepo[swarm.repoPath]` when available
 * and falls back to all worktrees across `worktreesByRepo` using strict
 * path-boundary + `realpathSync` matching. Populates `swarm.repoPath` from the
 * matched repository key if it was previously `null`.
 */
export function correlateSwarmWorktrees(
  swarms: readonly SwarmGraph[],
  worktreesByRepo: Readonly<Record<string, readonly WorktreeInfo[]>>,
): SwarmGraph[] {
  const sortedRepoKeys = Object.keys(worktreesByRepo).sort(compareStrings);
  const candidatesByRepo = new Map<string, WorktreeCandidate[]>();
  const allCandidates: WorktreeCandidate[] = [];

  for (const rawRepoKey of sortedRepoKeys) {
    const wts = worktreesByRepo[rawRepoKey];
    if (!wts || wts.length === 0) continue;
    const normalizedRepoKey = stripTrailingSeparators(rawRepoKey);
    const canonicalRepoKey = canonicalizePathSafe(rawRepoKey);
    const candidates = buildWorktreeCandidates(wts, normalizedRepoKey);
    candidatesByRepo.set(normalizedRepoKey, candidates);
    if (!candidatesByRepo.has(canonicalRepoKey)) {
      candidatesByRepo.set(canonicalRepoKey, candidates);
    }
    for (const candidate of candidates) {
      allCandidates.push(candidate);
    }
  }

  return swarms.map((swarm) => {
    const normalizedSwarmRepo =
      swarm.repoPath !== null && swarm.repoPath.trim().length > 0
        ? stripTrailingSeparators(swarm.repoPath)
        : null;

    const preferredCandidates =
      normalizedSwarmRepo !== null
        ? (candidatesByRepo.get(normalizedSwarmRepo) ??
          candidatesByRepo.get(canonicalizePathSafe(normalizedSwarmRepo)) ??
          null)
        : null;

    let inferredCoordinatorRepo: string | null = null;
    let inferredMemberRepo: string | null = null;

    const updatedMembers: SwarmMemberNode[] = swarm.members.map((member) => {
      const match =
        (preferredCandidates
          ? matchBestWorktreeCandidate(member.workspaces, preferredCandidates)
          : null) ?? matchBestWorktreeCandidate(member.workspaces, allCandidates);

      if (match?.repoKey) {
        if (member.role === "coordinator" && inferredCoordinatorRepo === null) {
          inferredCoordinatorRepo = match.repoKey;
        }
        if (inferredMemberRepo === null) {
          inferredMemberRepo = match.repoKey;
        }
      }

      return {
        ...member,
        matchedWorktreePath: match?.path ?? null,
      };
    });

    const resolvedRepoPath =
      normalizedSwarmRepo ?? inferredCoordinatorRepo ?? inferredMemberRepo;

    return {
      ...swarm,
      repoPath: resolvedRepoPath,
      members: updatedMembers,
    };
  });
}

/**
 * Out-of-band, strictly read-only collector for native Antigravity swarm
 * collaboration graphs under `<brainDir>/<rootId>/.system_generated/swarm/`.
 */
export class LocalSwarmCollector implements SwarmCollector {
  readonly name = "swarm";
  private readonly brainDirs: readonly string[];
  private readonly defaultAgents: readonly AgentNode[];
  private readonly defaultWorktrees: readonly WorktreeInfo[];
  private readonly maxEvents: number;
  private readonly maxSummaryLength: number;
  private readonly maxDetailLength: number;
  private readonly lookbackHours: number;
  private readonly nowMs: () => number;

  constructor(options: LocalSwarmCollectorOptions) {
    this.brainDirs =
      options.brainDirs !== undefined && options.brainDirs.length > 0
        ? Array.from(new Set(options.brainDirs))
        : [options.brainDir];
    this.defaultAgents = options.agents ?? [];
    this.defaultWorktrees = options.worktrees ?? [];
    this.maxEvents =
      options.maxEvents !== undefined &&
      Number.isFinite(options.maxEvents) &&
      options.maxEvents >= 0
        ? Math.floor(options.maxEvents)
        : SWARM_MAX_EVENTS;
    this.maxSummaryLength =
      options.maxSummaryLength !== undefined &&
      Number.isFinite(options.maxSummaryLength) &&
      options.maxSummaryLength > 0
        ? Math.floor(options.maxSummaryLength)
        : SWARM_SUMMARY_MAX_LENGTH;
    this.maxDetailLength =
      options.maxDetailLength !== undefined &&
      Number.isFinite(options.maxDetailLength) &&
      options.maxDetailLength > 0
        ? Math.floor(options.maxDetailLength)
        : SWARM_DETAIL_MAX_LENGTH;
    this.lookbackHours =
      options.lookbackHours !== undefined &&
      Number.isFinite(options.lookbackHours) &&
      options.lookbackHours >= 0
        ? options.lookbackHours
        : DEFAULT_LOOKBACK_HOURS;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private collectSingleSwarm(
    rootConversationId: string,
    rootDir: string,
    agentById: ReadonlyMap<string, AgentNode>,
    worktreeCandidates: readonly WorktreeCandidate[],
    cutoffMs: number,
  ): { graph: SwarmGraph; activityMs: number } | null {
    const sysGenDir = join(rootDir, ".system_generated");
    const swarmDir = join(sysGenDir, "swarm");
    const swarmJsonPath = join(swarmDir, "swarm.json");

    if (!existsSync(swarmJsonPath)) {
      return null;
    }

    const membersJsonPath = join(swarmDir, "members.json");
    const planJsonPath = join(swarmDir, "plan.json");
    const boardJsonlPath = join(swarmDir, "board.jsonl");
    const subagentsDir = join(sysGenDir, "subagents");

    const swarmJson = readJsonObjectSafe(swarmJsonPath);
    const membersJson = readJsonObjectSafe(membersJsonPath);

    const swarmId = nonEmptyString(swarmJson?.swarm_id) ?? rootConversationId;
    const createdAt = nonEmptyString(swarmJson?.created_at) ?? "";
    const createdAtMs = parseUtcTimestamp(createdAt).updatedAtMs;

    // Parse members.json raw entries early so lookback cutoff can short-circuit
    // before reading plan.json, board.jsonl, or subagents/*.json.
    const rawMembersRecord: Record<string, RawSwarmMemberRecord> = {};
    if (membersJson && isPlainObject(membersJson.members)) {
      for (const [name, entry] of Object.entries(membersJson.members)) {
        if (isPlainObject(entry)) {
          rawMembersRecord[name] = entry as RawSwarmMemberRecord;
        }
      }
    }

    const rootAgent = agentById.get(rootConversationId) ?? null;
    let maxLinkedAgentUpdatedAtMs = rootAgent?.updatedAtMs ?? 0;
    for (const [name, raw] of Object.entries(rawMembersRecord)) {
      const isCoord = raw.role === "coordinator" || name === "coordinator";
      const cid =
        nonEmptyString(raw.conversation_id) ??
        (isCoord ? rootConversationId : null);
      if (cid !== null) {
        const linked = agentById.get(cid);
        if (linked && linked.updatedAtMs > maxLinkedAgentUpdatedAtMs) {
          maxLinkedAgentUpdatedAtMs = linked.updatedAtMs;
        }
      }
    }

    // Cheap activity timestamp check across swarm metadata files, created_at,
    // and linked SQLite agents BEFORE reading board.jsonl or subagents/*.json.
    const activityMs = Math.max(
      createdAtMs,
      getMtimeMsSafe(swarmJsonPath),
      getMtimeMsSafe(membersJsonPath),
      getMtimeMsSafe(planJsonPath),
      getMtimeMsSafe(boardJsonlPath),
      maxLinkedAgentUpdatedAtMs,
    );

    if (activityMs < cutoffMs) {
      return null;
    }

    const planJson = readJsonObjectSafe(planJsonPath);

    // Parse optional plan.json (goal, tasks, threads)
    let goal: SwarmGoal | null = null;
    if (planJson && isPlainObject(planJson.goal)) {
      const goalTitle = nonEmptyString(planJson.goal.title) ?? "";
      const goalLine = nonEmptyString(planJson.goal.line) ?? "";
      if (goalTitle.length > 0 || goalLine.length > 0) {
        goal = { title: goalTitle, line: goalLine };
      }
    }

    const tasksMap = new Map<string, string>();
    if (planJson && isPlainObject(planJson.tasks)) {
      for (const [key, val] of Object.entries(planJson.tasks)) {
        const taskText = nonEmptyString(val);
        if (taskText !== null) {
          tasksMap.set(key, taskText);
        }
      }
    }

    const threads: SwarmThread[] = [];
    const memberToThreadId = new Map<string, string>();
    if (planJson && Array.isArray(planJson.threads)) {
      for (let i = 0; i < planJson.threads.length; i += 1) {
        const rawThread = planJson.threads[i];
        if (!isPlainObject(rawThread)) continue;
        const threadId = nonEmptyString(rawThread.id) ?? `thread-${i + 1}`;
        const threadTitle = nonEmptyString(rawThread.title) ?? threadId;
        const threadGoal = nonEmptyString(rawThread.goal) ?? "";
        const rawMemberList = Array.isArray(rawThread.tasks)
          ? rawThread.tasks
          : Array.isArray(rawThread.members)
            ? rawThread.members
            : [];
        const threadMembers: string[] = [];
        const seenThreadMembers = new Set<string>();
        for (const item of rawMemberList) {
          const memberName = nonEmptyString(item);
          if (memberName && !seenThreadMembers.has(memberName)) {
            seenThreadMembers.add(memberName);
            threadMembers.push(memberName);
            if (!memberToThreadId.has(memberName)) {
              memberToThreadId.set(memberName, threadId);
            }
          }
        }
        threads.push({
          id: threadId,
          title: threadTitle,
          goal: threadGoal,
          members: threadMembers,
        });
      }
    }

    // Build roster set for validating leading @mentions in board.jsonl
    const rosterNames = new Set<string>(Object.keys(rawMembersRecord));
    for (const thread of threads) {
      for (const memberName of thread.members) {
        rosterNames.add(memberName);
      }
    }
    if (rosterNames.size === 0) {
      rosterNames.add("coordinator");
    }

    // Parse board.jsonl (tolerating partial/corrupt lines; deduplicating by seq, last valid wins)
    const eventsBySeq = new Map<number, SwarmEvent>();
    if (existsSync(boardJsonlPath)) {
      try {
        const rawBoard = readFileSync(boardJsonlPath, "utf8");
        const lines = rawBoard.split(/\r?\n/);
        for (const line of lines) {
          const event = parseBoardEventLine(
            line,
            rosterNames,
            this.maxSummaryLength,
            this.maxDetailLength,
          );
          if (event !== null) {
            eventsBySeq.set(event.seq, event);
          }
        }
      } catch {
        // Tolerate unreadable/transient board.jsonl
      }
    }

    const allEvents = Array.from(eventsBySeq.values()).sort(
      (a, b) => a.seq - b.seq,
    );
    const boardHead =
      allEvents.length > 0 ? allEvents[allEvents.length - 1]!.seq : 0;

    // Build edges from ALL parsed events, then cap retained events
    const edges = buildSwarmEdges(allEvents);
    const events =
      allEvents.length > this.maxEvents
        ? allEvents.slice(allEvents.length - this.maxEvents)
        : allEvents;

    // Enrich members with SQLite agents, optional subagent descriptors, and worktrees
    const members: SwarmMemberNode[] = [];
    for (const [name, raw] of Object.entries(rawMembersRecord)) {
      const role: "coordinator" | "worker" =
        raw.role === "coordinator" || name === "coordinator"
          ? "coordinator"
          : "worker";

      const conversationId =
        nonEmptyString(raw.conversation_id) ??
        (role === "coordinator" ? rootConversationId : null);

      const linkedAgent =
        conversationId !== null ? (agentById.get(conversationId) ?? null) : null;

      const phase = nonEmptyString(raw.phase) ?? "";
      const wakeMode = normalizeWakeMode(raw.wake_mode);
      const workspaceMode = normalizeWorkspaceMode(raw.workspace_mode);
      const killed =
        toBoolean(raw.killed) ||
        phase.toUpperCase() === "KILLED" ||
        Boolean(linkedAgent?.killed);

      const rawModel = nonEmptyString(raw.model);
      const model = nonEmptyString(raw.applied_model) ?? rawModel ?? "";
      const desiredModel =
        nonEmptyString(raw.desired_model) ?? rawModel ?? model;

      const lastReadSeq = nonNegativeInt(raw.last_read_seq);
      const lastNudgedSeq = nonNegativeInt(raw.last_nudged_seq);
      const waitSince = nonNegativeInt(raw.wait_since);
      const unreadCount = Math.max(0, boardHead - lastReadSeq);

      const status = mapSwarmMemberStatus(
        {
          killed,
          phase,
          wakeMode,
          lastReadSeq,
          lastNudgedSeq,
        },
        linkedAgent,
      );

      // Merge workspaces from linked SQLite agent + optional subagents/<cid>.json
      const workspaceSet = new Set<string>();
      const workspaces: string[] = [];
      const addWorkspaces = (paths: readonly string[]): void => {
        for (const p of paths) {
          const trimmed = p.trim();
          if (trimmed.length > 0 && !workspaceSet.has(trimmed)) {
            workspaceSet.add(trimmed);
            workspaces.push(trimmed);
          }
        }
      };

      if (linkedAgent) {
        addWorkspaces(linkedAgent.workspaces);
      }

      if (conversationId !== null && isSafeConversationId(conversationId)) {
        const subagentJson = readJsonObjectSafe(
          join(subagentsDir, `${conversationId}.json`),
        );
        if (subagentJson && Array.isArray(subagentJson.workspaceUris)) {
          addWorkspaces(decodeWorkspaceUriList(subagentJson.workspaceUris));
        }
      }

      if (workspaces.length === 0 && role === "coordinator" && rootAgent) {
        addWorkspaces(rootAgent.workspaces);
      }

      const matchedWorktreePath = matchBestWorktree(
        workspaces,
        worktreeCandidates,
      );

      members.push({
        name,
        conversationId,
        role,
        status,
        phase,
        wakeMode,
        workspaceMode,
        model,
        desiredModel,
        killed,
        task: tasksMap.get(name) ?? null,
        threadId: memberToThreadId.get(name) ?? null,
        lastReadSeq,
        lastNudgedSeq,
        waitSince,
        unreadCount,
        workspaces,
        matchedWorktreePath,
        stepCount: linkedAgent?.stepCount ?? 0,
        updatedAtMs: linkedAgent?.updatedAtMs ?? 0,
      });
    }

    // Coordinator first, then alphabetical by name
    members.sort((a, b) => {
      if (a.role !== b.role) {
        return a.role === "coordinator" ? -1 : 1;
      }
      return compareStrings(a.name, b.name);
    });

    const title =
      nonEmptyString(membersJson?.title) ??
      nonEmptyString(goal?.title) ??
      nonEmptyString(rootAgent?.title) ??
      rootConversationId.slice(0, 8);

    // Derive primary repoPath from coordinator/member matched worktree or workspace
    const coordinator = members.find((m) => m.role === "coordinator") ?? null;
    let repoPath: string | null =
      coordinator?.matchedWorktreePath ??
      coordinator?.workspaces[0] ??
      rootAgent?.workspaces[0] ??
      null;

    if (repoPath === null) {
      for (const member of members) {
        if (member.matchedWorktreePath !== null) {
          repoPath = member.matchedWorktreePath;
          break;
        }
      }
    }
    if (repoPath === null) {
      for (const member of members) {
        if (member.workspaces.length > 0 && member.workspaces[0]) {
          repoPath = member.workspaces[0];
          break;
        }
      }
    }

    const normalizedRepoPath =
      repoPath !== null && repoPath.trim().length > 0
        ? stripTrailingSeparators(repoPath)
        : null;

    return {
      graph: {
        swarmId,
        rootConversationId,
        title,
        repoPath: normalizedRepoPath,
        createdAt,
        boardHead,
        goal,
        threads,
        members,
        edges,
        events,
      },
      activityMs,
    };
  }

  async collect(
    context?: SwarmCollectContext,
  ): Promise<CollectorOutput<SwarmGraph[]>> {
    // Antigravity keeps one brain directory per launch mode, so a candidate
    // that does not exist is normal as long as another one does.
    const presentBrainDirs = this.brainDirs.filter((dir) => existsSync(dir));
    if (presentBrainDirs.length === 0) {
      const searched = this.brainDirs.join(", ");
      return {
        data: [],
        health: {
          ok: false,
          source: searched,
          error: `Brain directory not found: ${searched}`,
        },
      };
    }

    const agents = context?.agents ?? this.defaultAgents;
    const worktreesByRepo = context?.worktreesByRepo;
    const worktrees = worktreesByRepo
      ? []
      : (context?.worktrees ?? this.defaultWorktrees);
    const agentById = flattenAgentForest(agents);
    const worktreeCandidates = buildWorktreeCandidates(worktrees);
    const cutoffMs = this.nowMs() - this.lookbackHours * 3_600_000;

    // Keyed by root conversation id: a swarm present in several brain
    // directories keeps the copy with the most recent activity.
    const collectedByRoot = new Map<
      string,
      { graph: SwarmGraph; activityMs: number }
    >();
    const failures: string[] = [];

    for (const brainDir of presentBrainDirs) {
      let entries;
      try {
        entries = readdirSync(brainDir, { withFileTypes: true });
      } catch (error) {
        const message = `Failed to read brain directory: ${formatErrorMessage(error)}`;
        failures.push(
          presentBrainDirs.length > 1 ? `${brainDir}: ${message}` : message,
        );
        continue;
      }

      for (const entry of entries) {
        const rootDir = join(brainDir, entry.name);
        const isDir =
          entry.isDirectory() ||
          (entry.isSymbolicLink() && isDirectorySafe(rootDir));
        if (!isDir) continue;

        try {
          const result = this.collectSingleSwarm(
            entry.name,
            rootDir,
            agentById,
            worktreeCandidates,
            cutoffMs,
          );
          if (result !== null) {
            const existing = collectedByRoot.get(entry.name);
            if (!existing || result.activityMs > existing.activityMs) {
              collectedByRoot.set(entry.name, result);
            }
          }
        } catch {
          // Isolate malformed/inaccessible individual swarm folders so other swarms remain visible
        }
      }
    }

    const collected = Array.from(collectedByRoot.values());

    // Newest activity first, tie-break deterministically by rootConversationId
    collected.sort((a, b) => {
      if (a.activityMs !== b.activityMs) {
        return b.activityMs - a.activityMs;
      }
      return compareStrings(
        a.graph.rootConversationId,
        b.graph.rootConversationId,
      );
    });

    const graphs = collected.map((item) => item.graph);
    const finalGraphs = worktreesByRepo
      ? correlateSwarmWorktrees(graphs, worktreesByRepo)
      : graphs;

    const source = presentBrainDirs.join(", ");
    return {
      data: finalGraphs,
      health:
        failures.length === 0
          ? { ok: true, source }
          : { ok: false, source, error: failures.join("; ") },
    };
  }
}
