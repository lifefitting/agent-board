import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { getDefaultAgyBrainDir } from "../config.ts";
import type {
  AgentNode,
  AppConfig,
  BoardSnapshot,
  BoardSnapshotCollectors,
  BoardSummary,
  CollectorOutput,
  ConflictAlert,
  GitWorktreeData,
  RepoGitSnapshot,
  SnapshotHashInput,
  SwarmGraph,
  WorktreeCollector,
  WorktreeInfo,
} from "../types.ts";
import {
  AgyCollector,
  buildAgentForest,
  decodeWorkspaceUris,
  mapAgentStatus,
  parseUtcTimestamp,
} from "./agy.ts";
import {
  detectConflicts,
  GitWorktreeCollector,
  parseGitStatusPorcelain,
  parseWorktreeListPorcelain,
  scanRecentWorkspaceFiles,
  type ScanRecentFilesOptions,
} from "./git.ts";
import {
  buildSwarmEdges,
  correlateSwarmWorktrees,
  extractLeadingMentions,
  LocalSwarmCollector,
  mapSwarmMemberStatus,
  parseBoardEventLine,
  type LocalSwarmCollectorOptions,
} from "./swarm.ts";

export {
  AgyCollector,
  buildAgentForest,
  decodeWorkspaceUris,
  mapAgentStatus,
  parseUtcTimestamp,
  GitWorktreeCollector,
  parseWorktreeListPorcelain,
  parseGitStatusPorcelain,
  detectConflicts,
  scanRecentWorkspaceFiles,
  type ScanRecentFilesOptions,
  LocalSwarmCollector,
  correlateSwarmWorktrees,
  extractLeadingMentions,
  parseBoardEventLine,
  buildSwarmEdges,
  mapSwarmMemberStatus,
  type LocalSwarmCollectorOptions,
};

const MAX_DISCOVERED_REPOS = 12;

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeRepoPath(inputPath: string): string {
  const resolved = resolve(inputPath);
  if (resolved.length > 1 && resolved.endsWith(sep)) {
    return resolved.slice(0, -1);
  }
  return resolved;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(compareStrings);
  const parts: string[] = [];
  for (const key of keys) {
    const val = obj[key];
    if (val === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 content hash over snapshot state,
 * strictly excluding transient timestamp fields (`generatedAt`/`generatedAtMs`).
 * Includes `swarms` and `repos` deterministically when defined while preserving
 * exact v0.1 hashing when both are `undefined`.
 */
export function computeSnapshotHash(input: SnapshotHashInput): string {
  const projected: SnapshotHashInput = {
    repoPath: input.repoPath,
    dbPath: input.dbPath,
    agents: input.agents,
    worktrees: input.worktrees,
    conflicts: input.conflicts,
    health: input.health,
  };
  if (input.recentFiles !== undefined) {
    projected.recentFiles = input.recentFiles;
  }
  if (input.swarms !== undefined) {
    projected.swarms = input.swarms;
  }
  if (input.repos !== undefined) {
    projected.repos = input.repos;
  }
  return createHash("sha256").update(canonicalJson(projected)).digest("hex");
}

/**
 * Computes aggregate KPI counters recursively across the entire Swarm forest,
 * worktree list, and conflict list.
 */
export function computeBoardSummary(
  agents: readonly AgentNode[],
  worktrees: readonly WorktreeInfo[],
  conflicts: readonly ConflictAlert[],
): BoardSummary {
  const summary: BoardSummary = {
    totalAgents: 0,
    workingAgents: 0,
    waitingAgents: 0,
    idleAgents: 0,
    killedAgents: 0,
    errorAgents: 0,
    totalWorktrees: worktrees.length,
    dirtyWorktrees: worktrees.reduce(
      (count, wt) => count + (wt.isDirty ? 1 : 0),
      0,
    ),
    totalConflicts: conflicts.length,
  };

  const visited = new Set<string>();
  const walk = (nodes: readonly AgentNode[]): void => {
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      summary.totalAgents += 1;
      switch (node.status) {
        case "working":
          summary.workingAgents += 1;
          break;
        case "waiting":
          summary.waitingAgents += 1;
          break;
        case "idle":
          summary.idleAgents += 1;
          break;
        case "killed":
          summary.killedAgents += 1;
          break;
        case "error":
          summary.errorAgents += 1;
          break;
        case "unknown":
          break;
      }
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };

  walk(agents);
  return summary;
}

/**
 * Session-first multi-repo board snapshot collector:
 * 1. Collects Antigravity SQLite agent forest (`AgyCollector`), merged across
 *    every observed data directory (`config.dbPaths`).
 * 2. Discovers active native swarms and their repositories (`LocalSwarmCollector`)
 *    across every observed brain directory (`config.brainDirs`).
 * 3. Resolves primary repository (explicit `--repo`/`TARGET_REPO_PATH` wins;
 *    otherwise auto-detects from the newest active Swarm, falling back to `cwd`).
 * 4. Collects Git worktrees & conflicts concurrently across all unique
 *    discovered Swarm repositories (capped at 12).
 * 5. Correlates every Swarm's members against its own repository's worktrees.
 */
export async function collectBoardSnapshot(
  config: AppConfig,
  deps?: BoardSnapshotCollectors,
): Promise<BoardSnapshot> {
  const nowMs = deps?.nowMs ?? (() => Date.now());
  const dbPaths =
    config.dbPaths !== undefined && config.dbPaths.length > 0
      ? config.dbPaths
      : [config.dbPath];
  const brainDirs =
    config.brainDirs !== undefined && config.brainDirs.length > 0
      ? config.brainDirs
      : config.brainDir !== undefined
        ? [config.brainDir]
        : dbPaths.map((dbPath) => getDefaultAgyBrainDir(dbPath));
  const brainDir = brainDirs[0] ?? getDefaultAgyBrainDir(config.dbPath);

  const agyCollector =
    deps?.agyCollector ??
    new AgyCollector({
      dbPath: config.dbPath,
      dbPaths,
      busyTimeoutMs: config.sqliteBusyTimeoutMs,
      lookbackHours: config.lookbackHours,
      nowMs,
    });

  const swarmCollector =
    deps?.swarmCollector ??
    new LocalSwarmCollector({
      brainDir,
      brainDirs,
      lookbackHours: config.lookbackHours,
      nowMs,
    });

  // 1. Collect Antigravity SQLite agents
  let agyResult: CollectorOutput<AgentNode[]>;
  try {
    agyResult = await agyCollector.collect();
  } catch (error) {
    agyResult = {
      data: [],
      health: {
        ok: false,
        source: config.dbPath,
        error: formatErrorMessage(error),
      },
    };
  }
  const agents = agyResult.data;

  // 2. Discover active native swarms and their repository paths
  let swarmResult: CollectorOutput<SwarmGraph[]>;
  try {
    swarmResult = await swarmCollector.collect({ agents });
  } catch (error) {
    swarmResult = {
      data: [],
      health: {
        ok: false,
        source: brainDir,
        error: formatErrorMessage(error),
      },
    };
  }

  // 3. Determine primaryRepo & repoAutoDetected
  const fallbackRepo = normalizeRepoPath(config.repoPath);
  const firstSwarmRepoRaw =
    swarmResult.data.find(
      (s) => s.repoPath !== null && s.repoPath.trim().length > 0,
    )?.repoPath ?? null;
  const firstSwarmRepo =
    firstSwarmRepoRaw !== null ? normalizeRepoPath(firstSwarmRepoRaw) : null;

  let primaryRepo: string;
  let repoAutoDetected: boolean;
  if (config.repoExplicit === true) {
    primaryRepo = fallbackRepo;
    repoAutoDetected = false;
  } else if (firstSwarmRepo !== null) {
    primaryRepo = firstSwarmRepo;
    repoAutoDetected = true;
  } else {
    primaryRepo = fallbackRepo;
    repoAutoDetected = false;
  }

  // 4. Build deduplicated list of unique repo paths (capped at MAX_DISCOVERED_REPOS)
  const uniqueRepoPaths: string[] = [];
  const seenRepos = new Set<string>();
  const addRepoPath = (raw: string | null | undefined): void => {
    if (!raw || raw.trim().length === 0) return;
    if (uniqueRepoPaths.length >= MAX_DISCOVERED_REPOS) return;
    const normalized = normalizeRepoPath(raw);
    if (!seenRepos.has(normalized)) {
      seenRepos.add(normalized);
      uniqueRepoPaths.push(normalized);
    }
  };

  addRepoPath(primaryRepo);
  for (const swarm of swarmResult.data) {
    addRepoPath(swarm.repoPath);
  }
  if (config.repoExplicit === true) {
    addRepoPath(fallbackRepo);
  }

  // 5. Run Git collection concurrently across all unique repositories
  const collectSingleRepo = async (rp: string): Promise<RepoGitSnapshot> => {
    let collector: WorktreeCollector;
    if (
      deps?.gitCollector &&
      (rp === fallbackRepo || (!deps.createGitCollector && rp === primaryRepo))
    ) {
      collector = deps.gitCollector;
    } else if (deps?.createGitCollector) {
      collector = deps.createGitCollector(rp);
    } else {
      collector = new GitWorktreeCollector({ repoPath: rp });
    }

    let gitOut: CollectorOutput<GitWorktreeData>;
    try {
      gitOut = await collector.collect();
    } catch (error) {
      gitOut = {
        data: { worktrees: [], conflicts: [] },
        health: {
          ok: false,
          source: rp,
          error: formatErrorMessage(error),
        },
      };
    }

    const repoSnap: RepoGitSnapshot = {
      repoPath: rp,
      worktrees: gitOut.data.worktrees,
      conflicts: gitOut.data.conflicts,
      health: gitOut.health,
    };
    if (repoSnap.worktrees.length === 0) {
      repoSnap.recentFiles = scanRecentWorkspaceFiles(rp);
    }
    return repoSnap;
  };

  const repoSnapshots = await Promise.all(
    uniqueRepoPaths.map((rp) => collectSingleRepo(rp)),
  );

  // Assemble deterministic sorted maps
  repoSnapshots.sort((a, b) => compareStrings(a.repoPath, b.repoPath));
  const repos: Record<string, RepoGitSnapshot> = {};
  const worktreesByRepo: Record<string, WorktreeInfo[]> = {};
  for (const snap of repoSnapshots) {
    repos[snap.repoPath] = snap;
    worktreesByRepo[snap.repoPath] = snap.worktrees;
  }

  // 6. Correlate every Swarm's members against their own repository's worktrees
  const correlatedSwarms = correlateSwarmWorktrees(
    swarmResult.data,
    worktreesByRepo,
  );

  const primarySnap = repos[primaryRepo] ?? {
    repoPath: primaryRepo,
    worktrees: [],
    conflicts: [],
    health: {
      ok: false,
      source: primaryRepo,
      error: "Primary repository snapshot unavailable",
    },
  };

  const worktrees = primarySnap.worktrees;
  const conflicts = primarySnap.conflicts;
  const recentFiles = primarySnap.recentFiles;
  const health: BoardSnapshot["health"] = {
    agy: agyResult.health,
    git: primarySnap.health,
    swarm: swarmResult.health,
  };

  const generatedAtMs = nowMs();
  const generatedAt = new Date(generatedAtMs).toISOString();
  const summary = computeBoardSummary(agents, worktrees, conflicts);
  const hashInput: SnapshotHashInput = {
    repoPath: primaryRepo,
    dbPath: config.dbPath,
    agents,
    worktrees,
    conflicts,
    swarms: correlatedSwarms,
    repos,
    health,
  };
  if (recentFiles !== undefined) {
    hashInput.recentFiles = recentFiles;
  }
  const hash = computeSnapshotHash(hashInput);

  const snapshot: BoardSnapshot = {
    generatedAt,
    generatedAtMs,
    hash,
    repoPath: primaryRepo,
    repoAutoDetected,
    dbPath: config.dbPath,
    agents,
    worktrees,
    conflicts,
    swarms: correlatedSwarms,
    repos,
    summary,
    health,
  };
  if (recentFiles !== undefined) {
    snapshot.recentFiles = recentFiles;
  }

  return snapshot;
}
