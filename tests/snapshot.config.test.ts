import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectBoardSnapshot,
  computeBoardSummary,
  computeSnapshotHash,
  correlateSwarmWorktrees,
} from "../src/collectors/index.ts";
import { renderManifest } from "../scripts/gen-ui-manifest.ts";
import {
  DEFAULT_HOST,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_PORT,
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
  DEFAULT_SSE_HEARTBEAT_MS,
  formatUsage,
  loadConfig,
  MAX_LOOKBACK_HOURS,
  MAX_POLL_INTERVAL_MS,
  parseCliArgs,
} from "../src/config.ts";
import { createBoardServer, type BoardServerHandle } from "../src/server.ts";
import type {
  AgentCollector,
  AgentNode,
  AppConfig,
  BoardSnapshot,
  HealthResponse,
  RepoGitSnapshot,
  SnapshotHashInput,
  SwarmCollector,
  SwarmGraph,
  WorktreeCollector,
  WorktreeInfo,
  WorkspaceFileEntry,
} from "../src/types.ts";

const activeServers: BoardServerHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.stop();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function sampleAgentTree(): AgentNode[] {
  return [
    {
      id: "coord-1",
      name: "Root Swarm",
      role: "coordinator",
      status: "waiting",
      rawStatus: "CASCADE_RUN_STATUS_IDLE",
      parentId: null,
      nestingDepth: 0,
      title: "Root Swarm",
      stepCount: 10,
      notFullyIdle: true,
      killed: false,
      workspaces: ["/repo"],
      updatedAt: "2026-11-28T15:00:00.000Z",
      updatedAtMs: 1_795_878_000_000,
      children: [
        {
          id: "w-1",
          name: "worker-a",
          role: "worker",
          status: "working",
          rawStatus: "CASCADE_RUN_STATUS_RUNNING",
          parentId: "coord-1",
          nestingDepth: 1,
          title: "",
          stepCount: 5,
          notFullyIdle: true,
          killed: false,
          workspaces: ["/repo"],
          updatedAt: "2026-11-28T15:01:00.000Z",
          updatedAtMs: 1_795_878_060_000,
          children: [
            {
              id: "h-1",
              name: "helper-a",
              role: "worker",
              status: "idle",
              rawStatus: "CASCADE_RUN_STATUS_IDLE",
              parentId: "w-1",
              nestingDepth: 2,
              title: "",
              stepCount: 2,
              notFullyIdle: false,
              killed: false,
              workspaces: [],
              updatedAt: "2026-11-28T15:00:30.000Z",
              updatedAtMs: 1_795_878_030_000,
              children: [],
            },
          ],
        },
        {
          id: "w-2",
          name: "worker-b",
          role: "worker",
          status: "killed",
          rawStatus: "CASCADE_RUN_STATUS_IDLE",
          parentId: "coord-1",
          nestingDepth: 1,
          title: "",
          stepCount: 1,
          notFullyIdle: false,
          killed: true,
          workspaces: [],
          updatedAt: "2026-11-28T14:59:00.000Z",
          updatedAtMs: 1_795_877_940_000,
          children: [],
        },
      ],
    },
    {
      id: "err-1",
      name: "Failed Task",
      role: "standalone",
      status: "error",
      rawStatus: "CASCADE_RUN_STATUS_ERROR",
      parentId: null,
      nestingDepth: 0,
      title: "Failed Task",
      stepCount: 3,
      notFullyIdle: false,
      killed: false,
      workspaces: [],
      updatedAt: "2026-11-28T14:50:00.000Z",
      updatedAtMs: 1_795_877_400_000,
      children: [],
    },
  ];
}

function sampleWorktrees(): WorktreeInfo[] {
  return [
    {
      path: "/repo",
      name: "repo",
      branch: "main",
      head: "1111111",
      detached: false,
      bare: false,
      isMain: true,
      locked: false,
      prunable: false,
      isDirty: true,
      changes: [
        {
          path: "src/index.ts",
          absolutePath: "/repo/src/index.ts",
          porcelainCode: " M",
          status: "modified",
          staged: false,
          unstaged: true,
        },
      ],
    },
    {
      path: "/repo-wt",
      name: "repo-wt",
      branch: "feat",
      head: "2222222",
      detached: false,
      bare: false,
      isMain: false,
      locked: false,
      prunable: false,
      isDirty: false,
      changes: [],
    },
  ];
}

describe("computeSnapshotHash & computeBoardSummary", () => {
  test("produces deterministic SHA-256 hash independent of timestamps and object key order", async () => {
    const inputA: SnapshotHashInput = {
      repoPath: "/repo",
      dbPath: "/db.sqlite",
      agents: sampleAgentTree(),
      worktrees: sampleWorktrees(),
      conflicts: [],
      health: {
        agy: { ok: true, source: "/db.sqlite" },
        git: { ok: true, source: "/repo" },
      },
    };

    const inputReordered: SnapshotHashInput = {
      health: {
        git: { source: "/repo", ok: true },
        agy: { source: "/db.sqlite", ok: true },
      },
      conflicts: [],
      worktrees: sampleWorktrees(),
      agents: sampleAgentTree(),
      dbPath: "/db.sqlite",
      repoPath: "/repo",
    };

    const hashA = computeSnapshotHash(inputA);
    const hashB = computeSnapshotHash(inputReordered);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);

    // Mutating semantic state MUST change the hash
    const mutatedWorktrees = sampleWorktrees();
    mutatedWorktrees[1]!.isDirty = true;
    const hashMutated = computeSnapshotHash({
      ...inputA,
      worktrees: mutatedWorktrees,
    });
    expect(hashMutated).not.toBe(hashA);

    // collectBoardSnapshot at two different timestamps yields the exact same hash
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 4399,
      repoPath: "/repo",
      dbPath: "/db.sqlite",
      pollIntervalMs: 1500,
      sseHeartbeatMs: 15000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };
    const agyCollector: AgentCollector = {
      name: "agy",
      async collect() {
        return {
          data: sampleAgentTree(),
          health: { ok: true, source: "/db.sqlite" },
        };
      },
    };
    const gitCollector: WorktreeCollector = {
      name: "git",
      async collect() {
        return {
          data: { worktrees: sampleWorktrees(), conflicts: [] },
          health: { ok: true, source: "/repo" },
        };
      },
    };

    const snap1 = await collectBoardSnapshot(config, {
      agyCollector,
      gitCollector,
      nowMs: () => 1_795_878_100_000,
    });
    const snap2 = await collectBoardSnapshot(config, {
      agyCollector,
      gitCollector,
      nowMs: () => 1_795_878_999_000,
    });

    expect(snap1.generatedAtMs).not.toBe(snap2.generatedAtMs);
    expect(snap1.hash).toBe(snap2.hash);
  });

  test("recursively summarizes all agent statuses, worktrees, and conflicts", () => {
    const summary = computeBoardSummary(sampleAgentTree(), sampleWorktrees(), []);
    expect(summary).toEqual({
      totalAgents: 5,
      workingAgents: 1,
      waitingAgents: 1,
      idleAgents: 1,
      killedAgents: 1,
      errorAgents: 1,
      totalWorktrees: 2,
      dirtyWorktrees: 1,
      totalConflicts: 0,
    });
  });
});

describe("loadConfig & parseCliArgs", () => {
  test("applies defaults, env vars, and CLI precedence (CLI > env > defaults)", () => {
    const defaults = loadConfig([], {}, "/work/app", "/Users/alice");
    expect(defaults).toEqual({
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      repoPath: "/work/app",
      repoExplicit: false,
      // Primary = unified Antigravity App / 2.6.0+ directory; the IDE-mode and
      // standalone CLI directories are observed alongside it.
      dbPath: "/Users/alice/.gemini/antigravity/conversation_summaries.db",
      dbPaths: [
        "/Users/alice/.gemini/antigravity/conversation_summaries.db",
        "/Users/alice/.gemini/antigravity-ide/conversation_summaries.db",
        "/Users/alice/.gemini/antigravity-cli/conversation_summaries.db",
      ],
      brainDir: "/Users/alice/.gemini/antigravity/brain",
      brainDirs: [
        "/Users/alice/.gemini/antigravity/brain",
        "/Users/alice/.gemini/antigravity-ide/brain",
        "/Users/alice/.gemini/antigravity-cli/brain",
      ],
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      sseHeartbeatMs: DEFAULT_SSE_HEARTBEAT_MS,
      sqliteBusyTimeoutMs: DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
      lookbackHours: DEFAULT_LOOKBACK_HOURS,
    });

    // Whitespace-only TARGET_REPO_PATH keeps repoExplicit: false
    const blankRepoEnv = loadConfig(
      [],
      { TARGET_REPO_PATH: "   " },
      "/work/app",
      "/Users/alice",
    );
    expect(blankRepoEnv.repoExplicit).toBe(false);
    expect(blankRepoEnv.repoPath).toBe("/work/app");

    // When only AGY_DB_PATH is set, brainDir defaults to <dirname(dbPath)>/brain
    const derivedBrain = loadConfig(
      [],
      { AGY_DB_PATH: "~/custom/agy.db" },
      "/work/app",
      "/Users/alice",
    );
    expect(derivedBrain.brainDir).toBe("/Users/alice/custom/brain");
    expect(derivedBrain.repoExplicit).toBe(false);
    // An explicit DB is observed alone, never mixed with the default directories
    expect(derivedBrain.dbPaths).toEqual(["/Users/alice/custom/agy.db"]);
    expect(derivedBrain.brainDirs).toEqual(["/Users/alice/custom/brain"]);

    // An explicit brain dir alone still reads agents from every default DB
    const brainOnly = loadConfig(
      [],
      { AGY_BRAIN_DIR: "~/custom-brain" },
      "/work/app",
      "/Users/alice",
    );
    expect(brainOnly.dbPaths).toEqual(defaults.dbPaths);
    expect(brainOnly.brainDirs).toEqual(["/Users/alice/custom-brain"]);

    const fromEnv = loadConfig(
      [],
      {
        HOST: "0.0.0.0",
        PORT: "5100",
        TARGET_REPO_PATH: "~/projects/demo",
        AGY_DB_PATH: "~/custom/agy.db",
        AGY_BRAIN_DIR: "~/custom-brain",
        POLL_INTERVAL_MS: "2500",
        LOOKBACK_HOURS: "12",
      },
      "/work/app",
      "/Users/alice",
    );
    expect(fromEnv).toMatchObject({
      host: "0.0.0.0",
      port: 5100,
      repoPath: "/Users/alice/projects/demo",
      repoExplicit: true,
      dbPath: "/Users/alice/custom/agy.db",
      brainDir: "/Users/alice/custom-brain",
      pollIntervalMs: 2500,
      lookbackHours: 12,
    });

    const cliOverrides = loadConfig(
      [
        "-p",
        "6200",
        "--repo=./subrepo",
        "--db",
        "/var/db.sqlite",
        "--brain-dir=./override-brain",
        "--host=127.0.0.1",
      ],
      {
        HOST: "0.0.0.0",
        PORT: "5100",
        TARGET_REPO_PATH: "~/ignored",
        AGY_DB_PATH: "~/ignored.db",
        AGY_BRAIN_DIR: "~/ignored-brain",
      },
      "/work/app",
      "/Users/alice",
    );
    expect(cliOverrides).toMatchObject({
      host: "127.0.0.1",
      port: 6200,
      repoPath: "/work/app/subrepo",
      repoExplicit: true,
      dbPath: "/var/db.sqlite",
      brainDir: "/work/app/override-brain",
    });
  });

  test("handles --help and rejects invalid CLI flags or port numbers", () => {
    expect(parseCliArgs(["--help"]).help).toBe(true);
    expect(parseCliArgs(["-h"]).help).toBe(true);
    expect(formatUsage()).toContain("Usage: agent-board");
    expect(formatUsage()).toContain("--brain-dir");
    expect(formatUsage()).toContain("AGY_BRAIN_DIR");
    expect(formatUsage()).toContain("POLL_INTERVAL_MS");
    expect(formatUsage()).toContain("LOOKBACK_HOURS");

    expect(() => loadConfig(["--port", "0"], {}, "/work", "/home")).toThrow(
      /Invalid --port/,
    );
    expect(() => loadConfig(["--port", "70000"], {}, "/work", "/home")).toThrow(
      /Invalid --port/,
    );
    expect(() =>
      loadConfig([], { POLL_INTERVAL_MS: String(MAX_POLL_INTERVAL_MS + 1) }, "/work", "/home"),
    ).toThrow(/Invalid POLL_INTERVAL_MS/);
    expect(() =>
      loadConfig([], { LOOKBACK_HOURS: String(MAX_LOOKBACK_HOURS + 1) }, "/work", "/home"),
    ).toThrow(/Invalid LOOKBACK_HOURS/);
    expect(renderManifest(['dir/quote"file.js'])).toContain(
      'import asset0 from "./dir/quote\\"file.js" with { type: "text" };',
    );
    expect(() => loadConfig(["--unknown"], {}, "/work", "/home")).toThrow(
      /Unknown CLI argument/,
    );
    expect(() => loadConfig(["--repo"], {}, "/work", "/home")).toThrow(
      /Missing value/,
    );
    expect(() => loadConfig(["--brain-dir"], {}, "/work", "/home")).toThrow(
      /Missing value/,
    );
  });
});

describe("Zero-config discovery across Antigravity data directories", () => {
  const now = Date.parse("2026-11-29T12:30:00.000Z");

  /**
   * Lays out `<home>/.gemini/<dirName>/` the way Antigravity does: a
   * `conversation_summaries.db` with one running root conversation plus that
   * root's native swarm files under `brain/`.
   */
  function seedDataDir(
    home: string,
    dirName: string,
    rootId: string,
    repoPath: string,
    modifiedMs: number,
  ): { dbPath: string; brainDir: string } {
    const dataDir = join(home, ".gemini", dirName);
    const brainDir = join(dataDir, "brain");
    const swarmDir = join(brainDir, rootId, ".system_generated", "swarm");
    mkdirSync(swarmDir, { recursive: true });

    const dbPath = join(dataDir, "conversation_summaries.db");
    const db = new Database(dbPath, { create: true, readwrite: true });
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        last_modified_time DATETIME NOT NULL,
        workspace_uris TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT ''
      );
    `);
    db.run(
      `INSERT INTO conversation_summaries
        (conversation_id, title, last_modified_time, workspace_uris, status)
       VALUES (?, ?, ?, ?, ?)`,
      rootId,
      `Swarm in ${dirName}`,
      new Date(modifiedMs).toISOString().replace("T", " ").replace("Z", "000+00:00"),
      JSON.stringify([`file://${repoPath}`]),
      "CASCADE_RUN_STATUS_RUNNING",
    );
    db.close();

    writeFileSync(
      join(swarmDir, "swarm.json"),
      JSON.stringify({
        swarm_id: `swarm-${rootId}`,
        created_at: new Date(modifiedMs).toISOString(),
      }),
    );
    writeFileSync(
      join(swarmDir, "members.json"),
      JSON.stringify({
        title: `Swarm in ${dirName}`,
        members: {
          coordinator: {
            conversation_id: rootId,
            role: "coordinator",
            phase: "RUNNING",
            wake_mode: "working",
          },
        },
      }),
    );

    return { dbPath, brainDir };
  }

  function collectWithDefaults(home: string): Promise<BoardSnapshot> {
    const noGit = (rp: string): WorktreeCollector => ({
      name: "git",
      async collect() {
        return {
          data: { worktrees: [], conflicts: [] },
          health: { ok: true, source: rp },
        };
      },
    });
    // No --db / --brain-dir / env overrides: everything comes from defaults.
    const config = loadConfig([], {}, join(home, "cwd"), home);
    return collectBoardSnapshot(config, {
      gitCollector: noGit(config.repoPath),
      createGitCollector: noGit,
      nowMs: () => now,
    });
  }

  test("finds a swarm launched in Antigravity IDE mode (~/.gemini/antigravity-ide)", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-home-ide-")));
    tempDirs.push(home);
    const repo = join(home, "repo-ide");
    mkdirSync(repo, { recursive: true });
    const ide = seedDataDir(home, "antigravity-ide", "root-ide", repo, now - 60_000);

    const snap = await collectWithDefaults(home);

    expect(snap.health.agy).toEqual({ ok: true, source: ide.dbPath });
    expect(snap.health.swarm).toEqual({ ok: true, source: ide.brainDir });
    expect(snap.agents.map((a) => a.id)).toEqual(["root-ide"]);
    expect(snap.swarms?.map((s) => s.rootConversationId)).toEqual(["root-ide"]);
    expect(snap.swarms?.[0]?.members[0]).toMatchObject({
      name: "coordinator",
      status: "working",
      workspaces: [repo],
    });
    expect(snap.repoPath).toBe(repo);
    expect(snap.repoAutoDetected).toBe(true);
  });

  test("merges the unified ~/.gemini/antigravity directory with the IDE-mode and standalone CLI directories", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-home-all-")));
    tempDirs.push(home);
    const repoApp = join(home, "repo-app");
    const repoIde = join(home, "repo-ide");
    const repoCli = join(home, "repo-cli");
    for (const repo of [repoApp, repoIde, repoCli]) mkdirSync(repo, { recursive: true });

    const app = seedDataDir(home, "antigravity", "root-app", repoApp, now - 120_000);
    const ide = seedDataDir(home, "antigravity-ide", "root-ide", repoIde, now - 60_000);
    const cli = seedDataDir(home, "antigravity-cli", "root-cli", repoCli, now - 180_000);

    const snap = await collectWithDefaults(home);

    expect(snap.health.agy).toEqual({
      ok: true,
      source: [app.dbPath, ide.dbPath, cli.dbPath].join(", "),
    });
    expect(snap.health.swarm).toEqual({
      ok: true,
      source: [app.brainDir, ide.brainDir, cli.brainDir].join(", "),
    });
    // Most recently modified conversation first, whichever directory it lives in
    expect(snap.agents.map((a) => a.id)).toEqual(["root-ide", "root-app", "root-cli"]);
    expect(snap.swarms?.map((s) => s.rootConversationId).sort()).toEqual([
      "root-app",
      "root-cli",
      "root-ide",
    ]);
    expect(Object.keys(snap.repos ?? {}).sort()).toEqual([repoApp, repoCli, repoIde]);
  });

  test("reports every searched location when no Antigravity data directory exists", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-home-none-")));
    tempDirs.push(home);

    const snap = await collectWithDefaults(home);

    expect(snap.agents).toEqual([]);
    expect(snap.swarms).toEqual([]);
    expect(snap.health.agy.ok).toBe(false);
    for (const dirName of ["antigravity", "antigravity-ide", "antigravity-cli"]) {
      const dbPath = join(home, ".gemini", dirName, "conversation_summaries.db");
      expect(snap.health.agy.error).toContain(dbPath);
      expect(snap.health.swarm?.error).toContain(join(home, ".gemini", dirName, "brain"));
    }
  });
});

describe("Multi-repo session-first collectBoardSnapshot, correlateSwarmWorktrees & hash sensitivity", () => {
  function makeMockSwarm(
    id: string,
    repoPath: string | null,
    memberWorkspaces: Record<string, string[]>,
  ): SwarmGraph {
    return {
      swarmId: `swarm-${id}`,
      rootConversationId: `root-${id}`,
      title: `Swarm ${id}`,
      repoPath,
      createdAt: "2026-11-29T13:00:00Z",
      boardHead: 3,
      goal: null,
      threads: [],
      members: Object.entries(memberWorkspaces).map(([name, workspaces]) => ({
        name,
        conversationId: `cid-${id}-${name}`,
        role: name === "coordinator" ? "coordinator" : "worker",
        status: "working",
        phase: "RUNNING",
        wakeMode: "working",
        workspaceMode: "inherit",
        model: "gemini-4-neon-xhigh",
        desiredModel: "gemini-4-neon-xhigh",
        killed: false,
        task: null,
        threadId: null,
        lastReadSeq: 3,
        lastNudgedSeq: 3,
        waitSince: 0,
        unreadCount: 0,
        workspaces,
        matchedWorktreePath: null,
        stepCount: 1,
        updatedAtMs: 1_795_960_000_000,
      })),
      edges: [],
      events: [],
    };
  }

  function makeMockWorktree(path: string, branch: string, isDirty: boolean): WorktreeInfo {
    return {
      path,
      name: path.split("/").pop() ?? path,
      branch,
      head: "abcdef1",
      detached: false,
      bare: false,
      isMain: true,
      locked: false,
      prunable: false,
      isDirty,
      changes: isDirty
        ? [
            {
              path: "src/index.ts",
              absolutePath: `${path}/src/index.ts`,
              porcelainCode: " M",
              status: "modified",
              staged: false,
              unstaged: true,
            },
          ]
        : [],
    };
  }

  test("zero-config auto-detects primary repo, collects snapshot.repos concurrently, and correlates per-swarm worktrees", async () => {
    const repoA = "/mock/repos/alpha";
    const repoB = "/mock/repos/beta";
    const repoBWt = "/mock/repos/beta-wt-ui";
    const queriedRepos: string[] = [];

    const swarmCollector: SwarmCollector = {
      name: "swarm",
      async collect() {
        return {
          data: [
            makeMockSwarm("A", repoA, {
              coordinator: [repoA],
              "worker-a": [repoA],
              "evil-a": ["/mock/repos/alpha-evil"],
            }),
            makeMockSwarm("B", repoB, {
              coordinator: [repoB],
              "worker-b": [repoBWt],
            }),
          ],
          health: { ok: true, source: "/mock/brain" },
        };
      },
    };

    const config: AppConfig = {
      host: "127.0.0.1",
      port: 4399,
      repoPath: "/tmp/unrelated-cwd",
      repoExplicit: false,
      dbPath: "/mock/agy.db",
      brainDir: "/mock/brain",
      pollIntervalMs: 1500,
      sseHeartbeatMs: 15000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const snap = await collectBoardSnapshot(config, {
      agyCollector: {
        name: "agy",
        async collect() {
          return { data: [], health: { ok: true, source: "/mock/agy.db" } };
        },
      },
      swarmCollector,
      createGitCollector: (rp: string): WorktreeCollector => ({
        name: "git",
        async collect() {
          queriedRepos.push(rp);
          if (rp === repoA) {
            return {
              data: { worktrees: [makeMockWorktree(repoA, "main", false)], conflicts: [] },
              health: { ok: true, source: repoA },
            };
          }
          if (rp === repoB) {
            return {
              data: {
                worktrees: [
                  makeMockWorktree(repoB, "main", false),
                  { ...makeMockWorktree(repoBWt, "feat/ui", true), isMain: false },
                ],
                conflicts: [],
              },
              health: { ok: true, source: repoB },
            };
          }
          return {
            data: { worktrees: [], conflicts: [] },
            health: { ok: false, source: rp, error: "not a git repo" },
          };
        },
      }),
      nowMs: () => 1_795_960_100_000,
    });

    // Zero-config auto-detected newest swarm's repoA and did NOT probe unrelated /tmp/unrelated-cwd
    expect(snap.repoAutoDetected).toBe(true);
    expect(snap.repoPath).toBe(repoA);
    expect(queriedRepos.sort()).toEqual([repoA, repoB]);
    expect(Object.keys(snap.repos ?? {})).toEqual([repoA, repoB]);
    expect(snap.repos?.[repoA]?.worktrees).toHaveLength(1);
    expect(snap.repos?.[repoB]?.worktrees).toHaveLength(2);

    // Per-swarm worktree correlation + strict prefix boundary
    const swarmA = snap.swarms?.find((s) => s.swarmId === "swarm-A")!;
    expect(swarmA.members.find((m) => m.name === "worker-a")?.matchedWorktreePath).toBe(repoA);
    expect(swarmA.members.find((m) => m.name === "evil-a")?.matchedWorktreePath).toBeNull();

    const swarmB = snap.swarms?.find((s) => s.swarmId === "swarm-B")!;
    expect(swarmB.members.find((m) => m.name === "worker-b")?.matchedWorktreePath).toBe(repoBWt);

    // Explicit --repo takes precedence over Swarm auto-detection while still collecting Swarm repos
    const explicitRepo = "/mock/repos/explicit";
    const explicitSnap = await collectBoardSnapshot(
      { ...config, repoPath: explicitRepo, repoExplicit: true },
      {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        swarmCollector,
        createGitCollector: (rp: string): WorktreeCollector => ({
          name: "git",
          async collect() {
            return {
              data: { worktrees: [makeMockWorktree(rp, "main", false)], conflicts: [] },
              health: { ok: true, source: rp },
            };
          },
        }),
        nowMs: () => 1_795_960_200_000,
      },
    );
    expect(explicitSnap.repoAutoDetected).toBe(false);
    expect(explicitSnap.repoPath).toBe(explicitRepo);
    expect(Object.keys(explicitSnap.repos ?? {})).toEqual([repoA, repoB, explicitRepo]);
  });

  test("correlateSwarmWorktrees infers null swarm.repoPath and computeSnapshotHash is sensitive to repos", () => {
    const repoB = "/mock/repos/beta";
    const orphanSwarm = makeMockSwarm("orphan", null, {
      "worker-b": [`${repoB}/subdir`],
    });
    const correlated = correlateSwarmWorktrees([orphanSwarm], {
      [repoB]: [makeMockWorktree(repoB, "main", false)],
    });
    expect(correlated[0]?.repoPath).toBe(repoB);
    expect(correlated[0]?.members[0]?.matchedWorktreePath).toBe(repoB);

    const baseHashInput: SnapshotHashInput = {
      repoPath: "/repo",
      dbPath: "/db.sqlite",
      agents: [],
      worktrees: [],
      conflicts: [],
      health: {
        agy: { ok: true, source: "/db.sqlite" },
        git: { ok: true, source: "/repo" },
      },
    };
    const v1Hash = computeSnapshotHash(baseHashInput);
    const repoSnapA: RepoGitSnapshot = {
      repoPath: "/repo-a",
      worktrees: [makeMockWorktree("/repo-a", "main", false)],
      conflicts: [],
      health: { ok: true, source: "/repo-a" },
    };
    const repoSnapB: RepoGitSnapshot = {
      repoPath: "/repo-b",
      worktrees: [makeMockWorktree("/repo-b", "main", true)],
      conflicts: [],
      health: { ok: true, source: "/repo-b" },
    };

    const withReposOrder1 = computeSnapshotHash({
      ...baseHashInput,
      repos: { "/repo-a": repoSnapA, "/repo-b": repoSnapB },
    });
    const withReposOrder2 = computeSnapshotHash({
      ...baseHashInput,
      repos: { "/repo-b": repoSnapB, "/repo-a": repoSnapA },
    });
    expect(withReposOrder1).not.toBe(v1Hash);
    expect(withReposOrder1).toBe(withReposOrder2);

    const mutatedRepos = computeSnapshotHash({
      ...baseHashInput,
      repos: {
        "/repo-a": repoSnapA,
        "/repo-b": { ...repoSnapB, worktrees: [makeMockWorktree("/repo-b", "main", false)] },
      },
    });
    expect(mutatedRepos).not.toBe(withReposOrder1);
  });

  test("populates recentFiles on non-git repos, omits it on git repos, and hashes recentFiles deterministically", async () => {
    const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-recent-snap-")));
    tempDirs.push(baseDir);

    const nonGitRepo = join(baseDir, "non-git-workspace");
    const gitRepo = join(baseDir, "git-workspace");
    mkdirSync(join(nonGitRepo, "src"), { recursive: true });
    mkdirSync(gitRepo, { recursive: true });
    writeFileSync(join(nonGitRepo, "README.md"), "# non-git\n");
    writeFileSync(join(nonGitRepo, "src", "main.ts"), "export const ok = true;\n");

    const config: AppConfig = {
      host: "127.0.0.1",
      port: 4399,
      repoPath: nonGitRepo,
      repoExplicit: false,
      dbPath: "/mock/agy.db",
      brainDir: "/mock/brain",
      pollIntervalMs: 1500,
      sseHeartbeatMs: 15000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const snap = await collectBoardSnapshot(config, {
      agyCollector: {
        name: "agy",
        async collect() {
          return { data: [], health: { ok: true, source: "/mock/agy.db" } };
        },
      },
      swarmCollector: {
        name: "swarm",
        async collect() {
          return {
            data: [
              makeMockSwarm("non-git", nonGitRepo, { coordinator: [nonGitRepo] }),
              makeMockSwarm("git", gitRepo, { coordinator: [gitRepo] }),
            ],
            health: { ok: true, source: "/mock/brain" },
          };
        },
      },
      createGitCollector: (rp: string): WorktreeCollector => ({
        name: "git",
        async collect() {
          if (rp === gitRepo) {
            return {
              data: { worktrees: [makeMockWorktree(gitRepo, "main", false)], conflicts: [] },
              health: { ok: true, source: gitRepo },
            };
          }
          return {
            data: { worktrees: [], conflicts: [] },
            health: { ok: false, source: rp, error: "not a git repo" },
          };
        },
      }),
      nowMs: () => 1_795_960_500_000,
    });

    // Non-git primary repo populates both snapshot.recentFiles and repos[nonGitRepo].recentFiles
    expect(snap.recentFiles).toBeDefined();
    expect(snap.recentFiles!.map((f) => f.path).sort()).toEqual([
      "README.md",
      "src/main.ts",
    ]);
    expect(snap.repos?.[nonGitRepo]?.recentFiles).toEqual(snap.recentFiles);

    // Git-backed repo with worktrees omits recentFiles
    expect(snap.repos?.[gitRepo]?.worktrees).toHaveLength(1);
    expect(snap.repos?.[gitRepo]?.recentFiles).toBeUndefined();

    // computeSnapshotHash: v0.1 invariance when recentFiles is undefined; changes when recentFiles mutates
    const baseInput: SnapshotHashInput = {
      repoPath: nonGitRepo,
      dbPath: "/mock/agy.db",
      agents: [],
      worktrees: [],
      conflicts: [],
      health: {
        agy: { ok: true, source: "/mock/agy.db" },
        git: { ok: false, source: nonGitRepo, error: "not a git repo" },
      },
    };
    const v1Hash = computeSnapshotHash(baseInput);
    expect(computeSnapshotHash({ ...baseInput, recentFiles: undefined })).toBe(v1Hash);

    const entryA: WorkspaceFileEntry = {
      path: "README.md",
      absolutePath: join(nonGitRepo, "README.md"),
      sizeBytes: 10,
      modifiedAt: "2026-11-29T10:00:00.000Z",
      modifiedAtMs: 1_795_946_400_000,
    };
    const hashWithFiles = computeSnapshotHash({ ...baseInput, recentFiles: [entryA] });
    const hashWithUpdatedMtime = computeSnapshotHash({
      ...baseInput,
      recentFiles: [{ ...entryA, modifiedAtMs: entryA.modifiedAtMs + 1000 }],
    });
    expect(hashWithFiles).not.toBe(v1Hash);
    expect(hashWithUpdatedMtime).not.toBe(hashWithFiles);
  });
});

describe("createBoardServer SSE diff-only push & HTTP routes", () => {
  test("pushes initial snapshot and emits next SSE frame only when snapshot hash changes", async () => {
    let dirtyState = false;
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: "/mock/repo",
      dbPath: "/mock/agy.db",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        gitCollector: {
          name: "git",
          async collect() {
            return {
              data: {
                worktrees: [
                  {
                    path: "/mock/repo",
                    name: "repo",
                    branch: "main",
                    head: "1234567",
                    detached: false,
                    bare: false,
                    isMain: true,
                    locked: false,
                    prunable: false,
                    isDirty: dirtyState,
                    changes: dirtyState
                      ? [
                          {
                            path: "src/changed.ts",
                            absolutePath: "/mock/repo/src/changed.ts",
                            porcelainCode: " M",
                            status: "modified",
                            staged: false,
                            unstaged: true,
                          },
                        ]
                      : [],
                  },
                ],
                conflicts: [],
              },
              health: { ok: true, source: "/mock/repo" },
            };
          },
        },
      },
    });
    activeServers.push(handle);

    // Check GET / and GET /api/health
    const htmlResp = await fetch(`${handle.url}/`);
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("content-type")).toContain("text/html");
    expect(await htmlResp.text()).toContain("agent-board");

    const healthResp = await fetch(`${handle.url}/api/health`);
    expect(healthResp.status).toBe(200);
    const healthJson = (await healthResp.json()) as HealthResponse;
    expect(healthJson.ok).toBe(true);
    expect(healthJson.repoPath).toBe("/mock/repo");

    // Connect to SSE stream
    const ac = new AbortController();
    const sseResp = await fetch(`${handle.url}/api/events`, {
      signal: ac.signal,
    });
    expect(sseResp.status).toBe(200);
    expect(sseResp.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseResp.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const readNextFrame = async (): Promise<{
      event: string;
      id: string;
      data: BoardSnapshot;
    }> => {
      while (true) {
        const sepIdx = buffer.indexOf("\n\n");
        if (sepIdx >= 0) {
          const rawFrame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const lines = rawFrame.split("\n");
          let event = "";
          let id = "";
          let dataRaw = "";
          for (const line of lines) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
          }
          return { event, id, data: JSON.parse(dataRaw) as BoardSnapshot };
        }
        const chunk = await reader.read();
        if (chunk.done) {
          throw new Error("SSE stream closed before expected frame");
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    };

    try {
      const frame1 = await readNextFrame();
      expect(frame1.event).toBe("snapshot");
      expect(frame1.id).toBe(frame1.data.hash);
      expect(frame1.data.summary.dirtyWorktrees).toBe(0);

      // Refresh with identical state -> should NOT emit duplicate frame
      await handle.refreshNow();

      // Mutate state and refresh -> MUST emit new frame with new hash
      dirtyState = true;
      await handle.refreshNow();

      const frame2 = await readNextFrame();
      expect(frame2.event).toBe("snapshot");
      expect(frame2.id).toBe(frame2.data.hash);
      expect(frame2.id).not.toBe(frame1.id);
      expect(frame2.data.summary.dirtyWorktrees).toBe(1);
    } finally {
      ac.abort();
      await reader.cancel().catch(() => {});
    }
  });
});
