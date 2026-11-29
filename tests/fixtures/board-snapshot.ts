import type {
  AgentNode,
  BoardSnapshot,
  ConflictAlert,
  GitFileChange,
  SwarmEvent,
  SwarmGraph,
  SwarmMemberNode,
  WorktreeInfo,
} from "../../src/types.ts";

// Synthetic board data for UI tests. Typed against the server contract so a
// change to `BoardSnapshot` that the fixture does not follow fails `tsc`.

const REPO = "/tmp/demo-repo";
const FEATURE_WORKTREE = "/tmp/demo-repo-wt/feature-auth";
const BASE_MS = Date.UTC(2026, 0, 15, 9, 0, 0);

function member(name: string, overrides: Partial<SwarmMemberNode> = {}): SwarmMemberNode {
  return {
    name,
    conversationId: `conv-${name}`,
    role: "worker",
    status: "idle",
    phase: "RUNNING",
    wakeMode: "mentions",
    workspaceMode: "inherit",
    model: "model-a",
    desiredModel: "model-a",
    killed: false,
    task: `Task for ${name}`,
    threadId: null,
    lastReadSeq: 4,
    lastNudgedSeq: 4,
    waitSince: 4,
    unreadCount: 0,
    workspaces: [REPO],
    matchedWorktreePath: null,
    stepCount: 12,
    updatedAtMs: BASE_MS,
    ...overrides,
  };
}

function event(seq: number, from: string, targets: string[], kind: SwarmEvent["kind"], refs: number[] = []): SwarmEvent {
  return {
    seq,
    from,
    targets,
    kind,
    time: `2026-01-15 09:0${seq}:00`,
    summary: `${kind} #${seq} from ${from}`,
    detail: `Detail body of event ${seq}.`,
    refs,
  };
}

function swarm(swarmId: string, title: string): SwarmGraph {
  return {
    swarmId,
    rootConversationId: `conv-${swarmId}-coordinator`,
    title,
    repoPath: REPO,
    createdAt: "2026-01-15T09:00:00Z",
    boardHead: 4,
    goal: { title: "Ship the login flow", line: "Goal: ship the login flow" },
    threads: [{ id: "t-auth", title: "Auth", goal: "Implement auth", members: ["builder", "reviewer"] }],
    members: [
      member("coordinator", { role: "coordinator", conversationId: `conv-${swarmId}-coordinator`, task: null }),
      member("builder", { status: "working", threadId: "t-auth", matchedWorktreePath: FEATURE_WORKTREE }),
      member("reviewer", { status: "waiting", threadId: "t-auth" }),
    ],
    edges: [
      {
        id: "coordinator->builder", from: "coordinator", to: "builder", count: 1, lastSeq: 1, lastKind: "brief",
        kinds: ["brief"], lastTime: "2026-01-15 09:01:00", lastSummary: "brief #1 from coordinator", isPeerHandoff: false,
      },
      {
        id: "builder->reviewer", from: "builder", to: "reviewer", count: 1, lastSeq: 2, lastKind: "message",
        kinds: ["message"], lastTime: "2026-01-15 09:02:00", lastSummary: "message #2 from builder", isPeerHandoff: true,
      },
      {
        id: "reviewer->builder", from: "reviewer", to: "builder", count: 1, lastSeq: 3, lastKind: "message",
        kinds: ["message"], lastTime: "2026-01-15 09:03:00", lastSummary: "message #3 from reviewer", isPeerHandoff: true,
      },
      {
        id: "builder->coordinator", from: "builder", to: "coordinator", count: 1, lastSeq: 4, lastKind: "done",
        kinds: ["done"], lastTime: "2026-01-15 09:04:00", lastSummary: "done #4 from builder", isPeerHandoff: false,
      },
    ],
    events: [
      event(1, "coordinator", ["builder"], "brief"),
      event(2, "builder", ["reviewer"], "message", [1]),
      event(3, "reviewer", ["builder"], "message", [2]),
      event(4, "builder", ["coordinator"], "done", [3]),
    ],
  };
}

function agent(id: string, name: string, overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id,
    name,
    role: "worker",
    status: "idle",
    rawStatus: "CASCADE_RUN_STATUS_IDLE",
    parentId: "conv-alpha-coordinator",
    nestingDepth: 1,
    title: "",
    stepCount: 12,
    notFullyIdle: false,
    killed: false,
    workspaces: [REPO],
    updatedAt: "2026-01-15T09:00:00.000Z",
    updatedAtMs: BASE_MS,
    children: [],
    ...overrides,
  };
}

function change(worktreePath: string, path: string): GitFileChange {
  return {
    path,
    absolutePath: `${worktreePath}/${path}`,
    porcelainCode: " M",
    status: "modified",
    staged: false,
    unstaged: true,
  };
}

function worktree(path: string, name: string, branch: string, isMain: boolean, changes: GitFileChange[]): WorktreeInfo {
  return {
    path,
    name,
    branch,
    head: "0123456789abcdef0123456789abcdef01234567",
    detached: false,
    bare: false,
    isMain,
    locked: false,
    prunable: false,
    changes,
    isDirty: changes.length > 0,
  };
}

export interface BoardSnapshotOptions {
  /** Number of swarms on the board. 0 gives the agent-tree fallback. Default 1. */
  swarms?: number;
  /** Adds a cross-worktree conflict on `src/auth.ts`. Default false. */
  withConflict?: boolean;
  /** Leaves every worktree clean, which auto-collapses the Git panes. Default false. */
  gitQuiet?: boolean;
}

export function makeBoardSnapshot(options: BoardSnapshotOptions = {}): BoardSnapshot {
  const swarmCount = options.swarms ?? 1;
  const dirty = options.gitQuiet !== true;
  const worktrees = [
    worktree(REPO, "demo-repo", "main", true, dirty ? [change(REPO, "src/auth.ts")] : []),
    worktree(FEATURE_WORKTREE, "feature-auth", "feature/auth", false,
      dirty ? [change(FEATURE_WORKTREE, "src/auth.ts"), change(FEATURE_WORKTREE, "src/server.ts")] : []),
  ];
  const conflicts: ConflictAlert[] = options.withConflict === true && dirty
    ? [{
      file: "src/auth.ts",
      severity: "medium",
      kind: "cross-worktree",
      message: "src/auth.ts is modified in 2 worktrees",
      worktrees: worktrees.map((wt) => ({
        worktreePath: wt.path,
        worktreeName: wt.name,
        branch: wt.branch,
        absolutePath: `${wt.path}/src/auth.ts`,
        porcelainCode: " M",
        status: "modified" as const,
      })),
    }]
    : [];
  const swarms = Array.from({ length: swarmCount }, (_unused, index) =>
    swarm(index === 0 ? "alpha" : `swarm-${index + 1}`, index === 0 ? "Build login flow" : `Swarm ${index + 1}`));
  const agents = [
    agent("conv-alpha-coordinator", "coordinator", {
      role: "coordinator",
      parentId: null,
      nestingDepth: 0,
      title: "Build login flow",
      children: [
        agent("conv-builder", "builder", { status: "working", rawStatus: "CASCADE_RUN_STATUS_RUNNING" }),
        agent("conv-reviewer", "reviewer", { status: "waiting" }),
      ],
    }),
  ];
  const git = { ok: true, source: "git worktree list" };
  return {
    generatedAt: "2026-01-15T09:05:00.000Z",
    generatedAtMs: BASE_MS + 5 * 60_000,
    hash: `fixture-${swarmCount}-${conflicts.length}-${dirty ? "dirty" : "clean"}`,
    repoPath: REPO,
    repoAutoDetected: false,
    dbPath: "/tmp/demo-agy/state.db",
    agents,
    worktrees,
    conflicts,
    recentFiles: [],
    swarms,
    repos: { [REPO]: { repoPath: REPO, worktrees, conflicts, recentFiles: [], health: git } },
    summary: {
      totalAgents: 3,
      workingAgents: 1,
      waitingAgents: 1,
      idleAgents: 1,
      killedAgents: 0,
      errorAgents: 0,
      totalWorktrees: worktrees.length,
      dirtyWorktrees: worktrees.filter((wt) => wt.isDirty).length,
      totalConflicts: conflicts.length,
    },
    health: {
      agy: { ok: true, source: "sqlite" },
      git,
      swarm: { ok: true, source: "brain" },
    },
  };
}
