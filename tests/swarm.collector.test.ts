import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSwarmEdges,
  collectBoardSnapshot,
  computeSnapshotHash,
  extractLeadingMentions,
  LocalSwarmCollector,
  mapSwarmMemberStatus,
  parseBoardEventLine,
} from "../src/collectors/index.ts";
import {
  SWARM_DETAIL_MAX_LENGTH,
  type AgentNode,
  type AppConfig,
  type SnapshotHashInput,
  type SwarmEvent,
  type SwarmGraph,
  type WorktreeInfo,
} from "../src/types.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("extractLeadingMentions", () => {
  const roster = new Set([
    "coordinator",
    "architect",
    "collector-worker",
    "ui-worker",
    "verifier",
  ]);

  test("extracts validated line-1 leading @mentions in order and deduplicates case-insensitively", () => {
    expect(
      extractLeadingMentions(
        "@collector-worker, @UI-WORKER; @collector-worker: please align on #30",
        roster,
      ),
    ).toEqual(["collector-worker", "ui-worker"]);

    expect(extractLeadingMentions("  @ALL status update", roster)).toEqual([
      "all",
    ]);
  });

  test("ignores inline body mentions, line-2 mentions, and unknown handles", () => {
    expect(
      extractLeadingMentions(
        "Unaddressed note mentioning @verifier and @architect inline\n@ui-worker line 2 should be ignored",
        roster,
      ),
    ).toEqual([]);

    expect(
      extractLeadingMentions("@ghost-agent @verifier hello", roster),
    ).toEqual(["verifier"]);

    expect(
      extractLeadingMentions(
        "@architect ready; cc @ui-worker in body\n@verifier on next line",
        roster,
      ),
    ).toEqual(["architect"]);

    // Mentions attached to file extensions or path segments must NOT match
    expect(
      extractLeadingMentions("@architect.ts has a syntax error", roster),
    ).toEqual([]);
    expect(
      extractLeadingMentions("@architect/foo was updated", roster),
    ).toEqual([]);
  });
});

describe("parseBoardEventLine", () => {
  const roster = new Set([
    "coordinator",
    "architect",
    "collector-worker",
    "verifier",
    "monitor",
  ]);

  test("enforces event-kind precedence (brief > [done]/[stall]/[blocked]/[error] > broadcast > message)", () => {
    const briefLine = JSON.stringify({
      seq: 1,
      agent: "coordinator",
      kind: "brief",
      time: "2026-11-29 12:00:00",
      text: "@collector-worker [done] ignored tag because brief wins over everything",
    });
    expect(parseBoardEventLine(briefLine, roster)).toMatchObject({
      seq: 1,
      from: "coordinator",
      targets: ["collector-worker"],
      kind: "brief",
      summary: "ignored tag because brief wins over everything",
    });

    const doneLine = JSON.stringify({
      seq: 10,
      agent: "collector-worker",
      time: "2026-11-29 12:05:00",
      text: "@verifier [done] Fixed #9 and #10 and #4 cleanly",
    });
    expect(parseBoardEventLine(doneLine, roster)).toEqual({
      seq: 10,
      from: "collector-worker",
      targets: ["verifier"],
      kind: "done",
      time: "2026-11-29 12:05:00",
      summary: "Fixed #9 and #10 and #4 cleanly",
      detail: "@verifier [done] Fixed #9 and #10 and #4 cleanly",
      refs: [4, 9], // sorted, excludes self seq 10
    });

    const stallLine = JSON.stringify({
      seq: 11,
      agent: "monitor",
      time: "2026-11-29 12:06:00",
      text: "@verifier [stall] Waiting on #10",
    });
    expect(parseBoardEventLine(stallLine, roster)?.kind).toBe("stall");

    const blockedLine = JSON.stringify({
      seq: 12,
      agent: "verifier",
      time: "2026-11-29 12:07:00",
      text: "@collector-worker [error] SQLITE_CANTOPEN on closed WAL",
    });
    expect(parseBoardEventLine(blockedLine, roster)?.kind).toBe("blocked");

    const broadcastLine = JSON.stringify({
      seq: 13,
      agent: "architect",
      time: "2026-11-29 12:08:00",
      text: "Shared schema landed for everyone to read",
    });
    expect(parseBoardEventLine(broadcastLine, roster)).toMatchObject({
      targets: [],
      kind: "broadcast",
    });

    const messageLine = JSON.stringify({
      seq: 14,
      agent: "verifier",
      time: "2026-11-29 12:09:00",
      text: "@collector-worker please patch src/collectors/agy.ts",
    });
    expect(parseBoardEventLine(messageLine, roster)?.kind).toBe("message");
  });

  test("sanitizes newlines/control chars, caps summary at 140 chars, and tolerates corrupt/partial lines", () => {
    const longBody = `Line 1\t\x07with\nnewlines   ${"x".repeat(200)}`;
    const line = JSON.stringify({
      seq: 20,
      agent: "verifier",
      time: "2026-11-29 12:10:00",
      text: `@coordinator [done] ${longBody}`,
    });

    const parsed = parseBoardEventLine(line, roster);
    expect(parsed).not.toBeNull();
    expect(parsed!.summary.length).toBeLessThanOrEqual(140);
    expect(parsed!.summary.endsWith("…")).toBe(true);
    expect(parsed!.summary).not.toMatch(/[\x00-\x1f\x7f]/);

    expect(parseBoardEventLine("", roster)).toBeNull();
    expect(parseBoardEventLine("   ", roster)).toBeNull();
    expect(parseBoardEventLine('{"seq":21,"agent":"verifier","text":"torn', roster)).toBeNull();
    expect(parseBoardEventLine("[]", roster)).toBeNull();
    expect(parseBoardEventLine('{"seq":0,"agent":"verifier","text":"bad seq"}', roster)).toBeNull();
    expect(parseBoardEventLine('{"seq":22,"agent":"","text":"empty agent"}', roster)).toBeNull();
  });

  test("preserves multi-line detail with \\r\\n/\\r normalization, \\n/\\t preservation, control-char stripping, and 4000/custom truncation", () => {
    const rawMultiLine =
      "  @verifier [done] Multi-line report\r\n" +
      "\t- Bullet 1\x00\x07\x1b[31m clean\x7f\r" +
      "\t- Bullet 2\n\n";

    const line = JSON.stringify({
      seq: 30,
      agent: "collector-worker",
      time: "2026-11-29 13:04:00",
      text: rawMultiLine,
    });

    const parsed = parseBoardEventLine(line, roster);
    expect(parsed).not.toBeNull();
    expect(parsed!.detail).toBe(
      "@verifier [done] Multi-line report\n\t- Bullet 1[31m clean\n\t- Bullet 2",
    );
    expect(parsed!.detail).not.toContain("\r");
    expect(parsed!.detail).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/);
    // Single-line summary still collapses newlines & strips leading @mention/[done]
    expect(parsed!.summary).toBe("Multi-line report - Bullet 1 [31m clean - Bullet 2");

    // Leading/trailing blank lines trimmed in detail
    const blankPadded = JSON.stringify({
      seq: 32,
      agent: "architect",
      time: "2026-11-29 13:04:10",
      text: "\n\n  Heading\r\n\t- Item\n\n",
    });
    expect(parseBoardEventLine(blankPadded, roster)?.detail).toBe(
      "Heading\n\t- Item",
    );

    // Default SWARM_DETAIL_MAX_LENGTH (4000) truncation
    const hugeLine = JSON.stringify({
      seq: 31,
      agent: "collector-worker",
      time: "2026-11-29 13:04:05",
      text: `@verifier ${"a".repeat(SWARM_DETAIL_MAX_LENGTH + 500)}`,
    });
    const parsedHuge = parseBoardEventLine(hugeLine, roster);
    expect(parsedHuge).not.toBeNull();
    expect(parsedHuge!.detail).toBeDefined();
    expect(parsedHuge!.detail!.length).toBeLessThanOrEqual(SWARM_DETAIL_MAX_LENGTH);
    expect(parsedHuge!.detail!.endsWith("…")).toBe(true);

    // Custom maxDetailLength via parseBoardEventLine
    const parsedCustom = parseBoardEventLine(line, roster, 140, 25);
    expect(parsedCustom).not.toBeNull();
    expect(parsedCustom!.detail).toBeDefined();
    expect(parsedCustom!.detail!.length).toBeLessThanOrEqual(25);
    expect(parsedCustom!.detail!.endsWith("…")).toBe(true);

    // Leading path-like tokens (@architect.ts / @architect/foo) must NOT strip summary or emit targets
    const fileTokenLine = JSON.stringify({
      seq: 33,
      agent: "verifier",
      time: "2026-11-29 13:05:00",
      text: "@architect.ts needs a fix",
    });
    expect(parseBoardEventLine(fileTokenLine, roster)).toMatchObject({
      targets: [],
      kind: "broadcast",
      summary: "@architect.ts needs a fix",
    });

    const slashTokenLine = JSON.stringify({
      seq: 34,
      agent: "verifier",
      time: "2026-11-29 13:05:05",
      text: "@architect/foo updated",
    });
    expect(parseBoardEventLine(slashTokenLine, roster)).toMatchObject({
      targets: [],
      kind: "broadcast",
      summary: "@architect/foo updated",
    });
  });
});

describe("buildSwarmEdges", () => {
  test("aggregates peer and coordinator edges, skips self-loops, and sorts deterministically", () => {
    const events: SwarmEvent[] = [
      {
        seq: 4,
        from: "verifier",
        targets: ["collector-worker"],
        kind: "done",
        time: "12:04:00",
        summary: "re-verified",
        refs: [3],
      },
      {
        seq: 1,
        from: "coordinator",
        targets: ["collector-worker", "verifier"],
        kind: "brief",
        time: "12:01:00",
        summary: "assign tasks",
        refs: [],
      },
      {
        seq: 2,
        from: "collector-worker",
        targets: ["collector-worker", "verifier"], // self-loop must be skipped
        kind: "done",
        time: "12:02:00",
        summary: "collector ready",
        refs: [1],
      },
      {
        seq: 3,
        from: "verifier",
        targets: ["collector-worker"],
        kind: "message",
        time: "12:03:00",
        summary: "found bug",
        refs: [2],
      },
      {
        seq: 5,
        from: "coordinator",
        targets: ["all"],
        kind: "message",
        time: "12:05:00",
        summary: "freeze contract",
        refs: [],
      },
    ];

    const edges = buildSwarmEdges(events);
    expect(edges.map((e) => e.id)).toEqual([
      "collector-worker->verifier",
      "coordinator->all",
      "coordinator->collector-worker",
      "coordinator->verifier",
      "verifier->collector-worker",
    ]);

    const peer = edges.find((e) => e.id === "verifier->collector-worker")!;
    expect(peer).toEqual({
      id: "verifier->collector-worker",
      from: "verifier",
      to: "collector-worker",
      count: 2,
      lastSeq: 4,
      lastKind: "done",
      kinds: ["done", "message"],
      lastTime: "12:04:00",
      lastSummary: "re-verified",
      isPeerHandoff: true,
    });

    const coordToAll = edges.find((e) => e.id === "coordinator->all")!;
    expect(coordToAll.isPeerHandoff).toBe(false);

    const coordToWorker = edges.find((e) => e.id === "coordinator->verifier")!;
    expect(coordToWorker.isPeerHandoff).toBe(false);

    const workerToWorker = edges.find((e) => e.id === "collector-worker->verifier")!;
    expect(workerToWorker.isPeerHandoff).toBe(true);
  });
});

describe("mapSwarmMemberStatus", () => {
  test("enforces strict killed-first precedence over stale wakeMode: working", () => {
    expect(
      mapSwarmMemberStatus(
        {
          killed: true,
          phase: "RUNNING",
          wakeMode: "working",
          lastReadSeq: 5,
          lastNudgedSeq: 5,
        },
        { status: "working", notFullyIdle: true },
      ),
    ).toBe("killed");

    expect(
      mapSwarmMemberStatus({
        killed: false,
        phase: "KILLED",
        wakeMode: "working",
        lastReadSeq: 5,
        lastNudgedSeq: 5,
      }),
    ).toBe("killed");

    expect(
      mapSwarmMemberStatus({
        killed: false,
        phase: "ERROR",
        wakeMode: "working",
        lastReadSeq: 5,
        lastNudgedSeq: 5,
      }),
    ).toBe("error");

    expect(
      mapSwarmMemberStatus({
        killed: false,
        phase: "RUNNING",
        wakeMode: "working",
        lastReadSeq: 5,
        lastNudgedSeq: 5,
      }),
    ).toBe("working");

    expect(
      mapSwarmMemberStatus(
        {
          killed: false,
          phase: "RUNNING",
          wakeMode: "mentions",
          lastReadSeq: 5,
          lastNudgedSeq: 7,
        },
        { status: "idle", notFullyIdle: false },
      ),
    ).toBe("waiting");

    expect(
      mapSwarmMemberStatus(
        {
          killed: false,
          phase: "RUNNING",
          wakeMode: "mentions",
          lastReadSeq: 7,
          lastNudgedSeq: 7,
        },
        { status: "idle", notFullyIdle: false },
      ),
    ).toBe("idle");

    expect(
      mapSwarmMemberStatus({
        killed: false,
        phase: "RUNNING",
        wakeMode: "anything",
        lastReadSeq: 7,
        lastNudgedSeq: 7,
      }),
    ).toBe("idle");

    expect(
      mapSwarmMemberStatus(
        {
          killed: false,
          phase: "RUNNING",
          wakeMode: "unknown",
          lastReadSeq: 0,
          lastNudgedSeq: 0,
        },
        { status: "waiting", notFullyIdle: true },
      ),
    ).toBe("waiting");
  });
});

describe("LocalSwarmCollector & snapshot hash v0.1/v0.2 behavior", () => {
  test("collects full fixture swarm with threads, unreadCount, strict worktree boundary, maxEvents vs full edges", async () => {
    const baseDir = createTempDir("agent-board-swarm-");
    const brainDir = join(baseDir, "brain");
    const repoMain = join(baseDir, "repo");
    const repoWt = join(baseDir, "repo-wt-ui");
    const repoEvil = join(baseDir, "repo-evil");
    mkdirSync(repoMain, { recursive: true });
    mkdirSync(repoWt, { recursive: true });
    mkdirSync(repoEvil, { recursive: true });

    const rootId = "root-swarm-1";
    const swarmDir = join(brainDir, rootId, ".system_generated", "swarm");
    const subagentsDir = join(brainDir, rootId, ".system_generated", "subagents");
    mkdirSync(swarmDir, { recursive: true });
    mkdirSync(subagentsDir, { recursive: true });

    const now = Date.parse("2026-11-29T12:30:00.000Z");

    writeFileSync(
      join(swarmDir, "swarm.json"),
      JSON.stringify({
        version: 1,
        backend: "local",
        swarm_id: "swarm-uuid-1",
        created_at: "2026-11-29T12:00:00Z",
      }),
    );

    writeFileSync(
      join(swarmDir, "members.json"),
      JSON.stringify({
        title: "Build v0.2 Workflow Graph",
        members: {
          coordinator: {
            conversation_id: rootId,
            role: "coordinator",
            phase: "RUNNING",
            wake_mode: "mentions",
            workspace_mode: "inherit",
            model: "gemini-4-neon-xhigh",
            desired_model: "gemini-4-neon-xhigh",
            applied_model: "gemini-4-neon-xhigh",
            killed: false,
            wait_since: 4,
            last_read_seq: 5,
            last_nudged_seq: 5,
          },
          "collector-worker": {
            conversation_id: "cid-collector",
            role: "worker",
            phase: "RUNNING",
            wake_mode: "working",
            workspace_mode: "inherit",
            model: "gemini-4-neon-xhigh",
            desired_model: "claude-opus-5-5-high",
            applied_model: "gemini-4-neon-xhigh",
            killed: false,
            wait_since: 0,
            last_read_seq: 2,
            last_nudged_seq: 5,
          },
          "ui-worker": {
            conversation_id: "cid-ui",
            role: "worker",
            phase: "RUNNING",
            wake_mode: "mentions",
            workspace_mode: "share",
            model: "gemini-4-neon-xhigh",
            desired_model: "gemini-4-neon-xhigh",
            applied_model: "gemini-4-neon-xhigh",
            killed: false,
            wait_since: 5,
            last_read_seq: 5,
            last_nudged_seq: 5,
          },
          "evil-worker": {
            conversation_id: "cid-evil",
            role: "worker",
            phase: "KILLED",
            wake_mode: "working", // stale wake_mode MUST be overridden by KILLED
            workspace_mode: "branch",
            model: "gemini-4-neon-xhigh",
            killed: true,
            wait_since: 0,
            last_read_seq: 1,
            last_nudged_seq: 1,
          },
        },
      }),
    );

    writeFileSync(
      join(swarmDir, "plan.json"),
      JSON.stringify({
        goal: {
          title: "Workflow Visualizer",
          line: "Render live worker handoffs and threads",
        },
        tasks: {
          "collector-worker": "Implement LocalSwarmCollector",
          "ui-worker": "Build interactive SVG workflow graph",
        },
        threads: [
          {
            id: "t-impl",
            title: "Implementation",
            goal: "Ship collector and UI in parallel",
            tasks: ["collector-worker", "ui-worker"],
          },
        ],
      }),
    );

    // Subagent JSON providing workspaceUris for ui-worker (secondary worktree)
    // and evil-worker (sibling prefix-collision directory repo-evil)
    writeFileSync(
      join(subagentsDir, "cid-ui.json"),
      JSON.stringify({
        conversationId: "cid-ui",
        workspaceUris: [`file://${repoWt}`],
      }),
    );
    writeFileSync(
      join(subagentsDir, "cid-evil.json"),
      JSON.stringify({
        conversationId: "cid-evil",
        workspaceUris: [`file://${repoEvil}`],
      }),
    );

    // 5 valid board events + 1 torn trailing line
    const boardLines = [
      JSON.stringify({
        seq: 1,
        agent: "coordinator",
        kind: "brief",
        time: "2026-11-29 12:01:00",
        text: "@collector-worker build swarm.ts",
      }),
      JSON.stringify({
        seq: 2,
        agent: "coordinator",
        kind: "brief",
        time: "2026-11-29 12:01:05",
        text: "@ui-worker build SVG graph",
      }),
      JSON.stringify({
        seq: 3,
        agent: "collector-worker",
        time: "2026-11-29 12:05:00",
        text: "@ui-worker [done] swarm.ts landed per #1",
      }),
      JSON.stringify({
        seq: 4,
        agent: "ui-worker",
        time: "2026-11-29 12:06:00",
        text: "@collector-worker verified #3 payload",
      }),
      JSON.stringify({
        seq: 5,
        agent: "ui-worker",
        time: "2026-11-29 12:08:00",
        text: "@coordinator [done] v0.2 UI complete",
      }),
      '{"seq":6,"agent":"coordinator","text":"partial torn write',
    ];
    writeFileSync(join(swarmDir, "board.jsonl"), boardLines.join("\n"));

    const agents: AgentNode[] = [
      {
        id: rootId,
        name: "Build v0.2 Workflow Graph",
        role: "coordinator",
        status: "waiting",
        rawStatus: "CASCADE_RUN_STATUS_IDLE",
        parentId: null,
        nestingDepth: 0,
        title: "Build v0.2 Workflow Graph",
        stepCount: 20,
        notFullyIdle: true,
        killed: false,
        workspaces: [repoMain],
        updatedAt: "2026-11-29T12:10:00.000Z",
        updatedAtMs: now - 60_000,
        children: [
          {
            id: "cid-collector",
            name: "collector-worker",
            role: "worker",
            status: "working",
            rawStatus: "CASCADE_RUN_STATUS_RUNNING",
            parentId: rootId,
            nestingDepth: 1,
            title: "",
            stepCount: 14,
            notFullyIdle: true,
            killed: false,
            workspaces: [repoMain],
            updatedAt: "2026-11-29T12:09:00.000Z",
            updatedAtMs: now - 120_000,
            children: [],
          },
        ],
      },
    ];

    const worktrees: WorktreeInfo[] = [
      {
        path: repoMain,
        name: "repo",
        branch: "main",
        head: "1111111",
        detached: false,
        bare: false,
        isMain: true,
        locked: false,
        prunable: false,
        isDirty: false,
        changes: [],
      },
      {
        path: repoWt,
        name: "repo-wt-ui",
        branch: "feat/ui",
        head: "2222222",
        detached: false,
        bare: false,
        isMain: false,
        locked: false,
        prunable: false,
        isDirty: true,
        changes: [],
      },
    ];

    // maxEvents: 2 must retain only latest 2 events while aggregating ALL 5 events into edges;
    // maxDetailLength: 24 must cap retained event detail strings cleanly.
    const collector = new LocalSwarmCollector({
      brainDir,
      maxEvents: 2,
      maxDetailLength: 24,
      lookbackHours: 24,
      nowMs: () => now,
    });

    const result = await collector.collect({ agents, worktrees });
    expect(result.health.ok).toBe(true);
    expect(result.data).toHaveLength(1);

    const graph: SwarmGraph = result.data[0]!;
    expect(graph.swarmId).toBe("swarm-uuid-1");
    expect(graph.rootConversationId).toBe(rootId);
    expect(graph.title).toBe("Build v0.2 Workflow Graph");
    expect(graph.repoPath).toBe(repoMain);
    expect(graph.boardHead).toBe(5);
    expect(graph.goal).toEqual({
      title: "Workflow Visualizer",
      line: "Render live worker handoffs and threads",
    });
    expect(graph.threads).toEqual([
      {
        id: "t-impl",
        title: "Implementation",
        goal: "Ship collector and UI in parallel",
        members: ["collector-worker", "ui-worker"],
      },
    ]);

    // Events capped to latest 2 (#4, #5), torn #6 ignored, detail capped to <= 24 chars
    expect(graph.events.map((e) => e.seq)).toEqual([4, 5]);
    for (const ev of graph.events) {
      expect(ev.detail).toBeDefined();
      expect(ev.detail!.length).toBeLessThanOrEqual(24);
      expect(ev.detail!.endsWith("…")).toBe(true);
    }

    // Edges built from ALL 5 events (including #1, #2, #3 outside maxEvents window!)
    expect(graph.edges.map((e) => e.id)).toEqual([
      "collector-worker->ui-worker",
      "coordinator->collector-worker",
      "coordinator->ui-worker",
      "ui-worker->collector-worker",
      "ui-worker->coordinator",
    ]);
    expect(
      graph.edges.find((e) => e.id === "collector-worker->ui-worker"),
    ).toMatchObject({
      isPeerHandoff: true,
      lastKind: "done",
      lastSeq: 3,
    });

    // Coordinator first, then alphabetical workers
    expect(graph.members.map((m) => m.name)).toEqual([
      "coordinator",
      "collector-worker",
      "evil-worker",
      "ui-worker",
    ]);

    const collectorMember = graph.members.find((m) => m.name === "collector-worker")!;
    expect(collectorMember).toMatchObject({
      status: "working",
      unreadCount: 3, // boardHead 5 - lastReadSeq 2
      task: "Implement LocalSwarmCollector",
      threadId: "t-impl",
      model: "gemini-4-neon-xhigh",
      desiredModel: "claude-opus-5-5-high",
      stepCount: 14,
      matchedWorktreePath: repoMain,
    });

    const uiMember = graph.members.find((m) => m.name === "ui-worker")!;
    expect(uiMember).toMatchObject({
      workspaceMode: "share",
      unreadCount: 0,
      threadId: "t-impl",
      matchedWorktreePath: repoWt,
    });

    // Strict path-boundary check: /repo-evil MUST NOT match /repo!
    const evilMember = graph.members.find((m) => m.name === "evil-worker")!;
    expect(evilMember).toMatchObject({
      status: "killed",
      killed: true,
      matchedWorktreePath: null,
      workspaces: [repoEvil],
    });
  });

  test("degrades gracefully when brainDir does not exist and handles empty brainDir", async () => {
    const baseDir = createTempDir("agent-board-swarm-missing-");
    const missingBrain = join(baseDir, "does-not-exist");

    const missingResult = await new LocalSwarmCollector({
      brainDir: missingBrain,
    }).collect();
    expect(missingResult.health.ok).toBe(false);
    expect(missingResult.health.source).toBe(missingBrain);
    expect(missingResult.health.error).toContain("not found");
    expect(missingResult.data).toEqual([]);

    const emptyBrain = join(baseDir, "empty-brain");
    mkdirSync(emptyBrain, { recursive: true });
    const emptyResult = await new LocalSwarmCollector({
      brainDir: emptyBrain,
    }).collect();
    expect(emptyResult.health.ok).toBe(true);
    expect(emptyResult.data).toEqual([]);
  });

  test("merges several brain directories, skipping missing ones and keeping the most recently active duplicate", async () => {
    const baseDir = createTempDir("agent-board-swarm-multi-");
    const now = Date.parse("2026-11-29T12:30:00.000Z");
    const appBrain = join(baseDir, "antigravity", "brain");
    const ideBrain = join(baseDir, "antigravity-ide", "brain");
    const missingBrain = join(baseDir, "antigravity-cli", "brain");

    // Writes a minimal swarm whose only activity signal is `activityMs`
    const seedSwarm = (
      brainDir: string,
      rootId: string,
      title: string,
      activityMs: number,
    ): void => {
      const swarmDir = join(brainDir, rootId, ".system_generated", "swarm");
      mkdirSync(swarmDir, { recursive: true });
      const files = {
        "swarm.json": { swarm_id: `swarm-${rootId}`, created_at: new Date(activityMs).toISOString() },
        "members.json": { title, members: { coordinator: { role: "coordinator", wake_mode: "working" } } },
      };
      for (const [fileName, content] of Object.entries(files)) {
        const filePath = join(swarmDir, fileName);
        writeFileSync(filePath, JSON.stringify(content));
        utimesSync(filePath, activityMs / 1000, activityMs / 1000);
      }
    };

    seedSwarm(appBrain, "root-app", "App Swarm", now - 120_000);
    // Same root conversation in both directories (e.g. after an IDE data migration)
    seedSwarm(appBrain, "root-shared", "Stale Copy", now - 3_600_000);
    seedSwarm(ideBrain, "root-shared", "Fresh Copy", now - 60_000);

    const result = await new LocalSwarmCollector({
      brainDir: appBrain,
      brainDirs: [appBrain, ideBrain, missingBrain],
      lookbackHours: 24,
      nowMs: () => now,
    }).collect();

    // The missing candidate is not an error and is not listed as a source
    expect(result.health).toEqual({
      ok: true,
      source: `${appBrain}, ${ideBrain}`,
    });
    // Newest activity first; the duplicate root appears once, from the fresher directory
    expect(result.data.map((g) => [g.rootConversationId, g.title])).toEqual([
      ["root-shared", "Fresh Copy"],
      ["root-app", "App Swarm"],
    ]);

    // Nothing found anywhere: every searched directory is reported
    const noneResult = await new LocalSwarmCollector({
      brainDir: missingBrain,
      brainDirs: [missingBrain, join(baseDir, "also-missing")],
    }).collect();
    expect(noneResult.health.ok).toBe(false);
    expect(noneResult.health.error).toContain(missingBrain);
    expect(noneResult.health.error).toContain(join(baseDir, "also-missing"));
    expect(noneResult.data).toEqual([]);
  });

  test("skips stale swarms before reading board.jsonl, deduplicates duplicate seq lines, and rejects unsafe conversation_id paths", async () => {
    const baseDir = createTempDir("agent-board-swarm-hardening-");
    const brainDir = join(baseDir, "brain");
    const now = Date.parse("2026-11-29T12:30:00.000Z");
    const staleMs = now - 48 * 3_600_000;

    // 1. Stale swarm outside 24h lookback — all file mtimes are 48h old so
    //    collectSingleSwarm returns null early before reading board.jsonl
    const staleSwarmDir = join(brainDir, "stale-root", ".system_generated", "swarm");
    mkdirSync(staleSwarmDir, { recursive: true });
    const staleSwarmJson = join(staleSwarmDir, "swarm.json");
    const staleMembersJson = join(staleSwarmDir, "members.json");
    const staleBoardPath = join(staleSwarmDir, "board.jsonl");
    writeFileSync(
      staleSwarmJson,
      JSON.stringify({ swarm_id: "stale-swarm", created_at: new Date(staleMs).toISOString() }),
    );
    writeFileSync(
      staleMembersJson,
      JSON.stringify({ title: "Stale Swarm", members: { coordinator: { role: "coordinator" } } }),
    );
    writeFileSync(staleBoardPath, '{"seq":1,"agent":"coordinator","text":"old"}\n');
    for (const p of [staleSwarmJson, staleMembersJson, staleBoardPath]) {
      utimesSync(p, staleMs / 1000, staleMs / 1000);
    }

    // 2. Active swarm with duplicate seq entries and path-traversal conversation_id
    const activeRoot = join(brainDir, "active-root");
    const activeSwarmDir = join(activeRoot, ".system_generated", "swarm");
    const activeSubagentsDir = join(activeRoot, ".system_generated", "subagents");
    mkdirSync(activeSwarmDir, { recursive: true });
    mkdirSync(activeSubagentsDir, { recursive: true });

    // Place a decoy JSON outside subagents/ at `<activeRoot>/secret.json`
    // which `join(subagentsDir, "../../secret.json")` would resolve to if unguarded.
    writeFileSync(
      join(activeRoot, "secret.json"),
      JSON.stringify({ workspaceUris: ["file:///should/never/be/read"] }),
    );

    writeFileSync(
      join(activeSwarmDir, "swarm.json"),
      JSON.stringify({ swarm_id: "active-swarm", created_at: new Date(now - 60_000).toISOString() }),
    );
    writeFileSync(
      join(activeSwarmDir, "members.json"),
      JSON.stringify({
        title: "Active Swarm",
        members: {
          coordinator: { conversation_id: "active-root", role: "coordinator" },
          worker: { conversation_id: "../../secret", role: "worker" },
        },
      }),
    );
    writeFileSync(
      join(activeSwarmDir, "board.jsonl"),
      [
        JSON.stringify({
          seq: 1,
          agent: "coordinator",
          time: "2026-11-29 12:00:00",
          text: "@worker first draft",
        }),
        JSON.stringify({
          seq: 1,
          agent: "coordinator",
          time: "2026-11-29 12:01:00",
          text: "@worker [done] final replacement",
        }),
        JSON.stringify({
          seq: 2,
          agent: "worker",
          time: "2026-11-29 12:02:00",
          text: "@coordinator ack #1",
        }),
      ].join("\n"),
    );

    const collector = new LocalSwarmCollector({
      brainDir,
      lookbackHours: 24,
      nowMs: () => now,
    });
    const result = await collector.collect();

    expect(result.health.ok).toBe(true);
    expect(result.data).toHaveLength(1);

    const graph = result.data[0]!;
    expect(graph.swarmId).toBe("active-swarm");
    // Duplicate seq 1 deduplicated (last valid line wins)
    expect(graph.events).toHaveLength(2);
    expect(graph.events[0]).toMatchObject({
      seq: 1,
      kind: "done",
      summary: "final replacement",
    });
    expect(graph.edges.find((e) => e.id === "coordinator->worker")).toMatchObject({
      count: 1,
      lastKind: "done",
    });
    // Traversal conversation_id MUST NOT load ../../secret.json
    const workerMember = graph.members.find((m) => m.name === "worker")!;
    expect(workerMember.workspaces).toEqual([]);
  });

  test("preserves v0.1 computeSnapshotHash invariance when swarms is undefined and updates hash when swarms mutates", async () => {
    const baseInput: SnapshotHashInput = {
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

    // v0.1 hash (no swarms property) === hash with explicit swarms: undefined
    const v1Hash = computeSnapshotHash(baseInput);
    const v1ExplicitUndefined = computeSnapshotHash({
      ...baseInput,
      swarms: undefined,
    });
    expect(v1ExplicitUndefined).toBe(v1Hash);

    // v0.2 hash with swarms defined differs and changes when swarms mutates
    const emptySwarmHash = computeSnapshotHash({
      ...baseInput,
      swarms: [],
    });
    expect(emptySwarmHash).not.toBe(v1Hash);

    const sampleGraph: SwarmGraph = {
      swarmId: "s-1",
      rootConversationId: "r-1",
      title: "Demo",
      repoPath: "/repo",
      createdAt: "2026-11-29T12:00:00Z",
      boardHead: 1,
      goal: null,
      threads: [],
      members: [],
      edges: [],
      events: [],
    };
    const withSwarmHash = computeSnapshotHash({
      ...baseInput,
      swarms: [sampleGraph],
    });
    const withUpdatedSwarmHash = computeSnapshotHash({
      ...baseInput,
      swarms: [{ ...sampleGraph, boardHead: 2 }],
    });
    expect(withSwarmHash).not.toBe(emptySwarmHash);
    expect(withUpdatedSwarmHash).not.toBe(withSwarmHash);

    // collectBoardSnapshot integrates swarmCollector and attaches swarms + health.swarm
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 4399,
      repoPath: "/repo",
      dbPath: "/db.sqlite",
      brainDir: "/brain",
      pollIntervalMs: 1500,
      sseHeartbeatMs: 15000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };
    const snap = await collectBoardSnapshot(config, {
      agyCollector: {
        name: "agy",
        async collect() {
          return { data: [], health: { ok: true, source: "/db.sqlite" } };
        },
      },
      gitCollector: {
        name: "git",
        async collect() {
          return {
            data: { worktrees: [], conflicts: [] },
            health: { ok: true, source: "/repo" },
          };
        },
      },
      swarmCollector: {
        name: "swarm",
        async collect() {
          return {
            data: [sampleGraph],
            health: { ok: true, source: "/brain" },
          };
        },
      },
      nowMs: () => 1_795_955_000_000,
    });
    expect(snap.swarms).toEqual([sampleGraph]);
    expect(snap.health.swarm).toEqual({ ok: true, source: "/brain" });
  });
});
