import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgyCollector,
  buildAgentForest,
  decodeWorkspaceUris,
  mapAgentStatus,
  parseUtcTimestamp,
} from "../src/collectors/agy.ts";
import type { RawConversationSummaryRow } from "../src/types.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function formatAgyUtc(ms: number): string {
  // Real Antigravity DB format: "YYYY-MM-DD HH:MM:SS.ffffff+00:00"
  const iso = new Date(ms).toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  return iso.replace("T", " ").replace("Z", "123+00:00");
}

function createAgyWalDatabase(dbPath: string): Database {
  const db = new Database(dbPath, { create: true, readwrite: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time DATETIME NOT NULL DEFAULT '',
      workspace_uris TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      not_fully_idle NUMERIC NOT NULL DEFAULT 0,
      killed NUMERIC NOT NULL DEFAULT 0,
      last_user_input_time DATETIME NOT NULL DEFAULT '0001-01-01 00:00:00+00:00',
      app_data_dir TEXT NOT NULL DEFAULT '',
      group_id TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE conversation_parents (
      conversation_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL
    );
  `);
  return db;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("AgyCollector pure helpers", () => {
  test("mapAgentStatus enforces deterministic status mapping rules", () => {
    expect(mapAgentStatus("CASCADE_RUN_STATUS_RUNNING", 1, 0)).toBe("working");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_IDLE", 1, 0)).toBe("waiting");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_IDLE", 0, 0)).toBe("idle");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_RUNNING", 1, 1)).toBe("killed");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_IDLE", 0, true)).toBe("killed");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_ERROR", 0, 0)).toBe("error");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_FAILED", 0, 0)).toBe("error");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_WAITING", 0, 0)).toBe("waiting");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_PENDING", 0, 0)).toBe("waiting");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_CANCELED", 0, 0)).toBe("killed");
    expect(mapAgentStatus("CASCADE_RUN_STATUS_STOPPED", 0, 0)).toBe("killed");
    expect(mapAgentStatus("SOME_OTHER_STATE", 0, 0)).toBe("unknown");
  });

  test("parseUtcTimestamp handles Antigravity microsecond UTC format and ISO-8601", () => {
    const parsed = parseUtcTimestamp("2026-11-28 15:32:40.251428+00:00");
    expect(parsed.updatedAt).toBe("2026-11-28T15:32:40.251Z");
    expect(parsed.updatedAtMs).toBe(Date.parse("2026-11-28T15:32:40.251Z"));

    const invalid = parseUtcTimestamp("not-a-timestamp");
    expect(invalid.updatedAtMs).toBe(0);
  });

  test("decodeWorkspaceUris decodes file:// URIs with spaces and tolerates malformed input", () => {
    expect(
      decodeWorkspaceUris(
        '["file:///Users/dev/my%20repo", "file:///Users/dev/my%20repo", "/plain/path"]',
      ),
    ).toEqual(["/Users/dev/my repo", "/plain/path"]);

    expect(decodeWorkspaceUris("not-json")).toEqual([]);
    expect(decodeWorkspaceUris("{}")).toEqual([]);
  });

  test("buildAgentForest breaks self-loops and multi-node cycles without dropping nodes", () => {
    const baseRow = (
      id: string,
      parentId: string,
      name: string,
    ): RawConversationSummaryRow => ({
      conversation_id: id,
      title: "",
      preview: "",
      step_count: 1,
      last_modified_time: "2026-11-28 15:00:00.000000+00:00",
      workspace_uris: "[]",
      status: "CASCADE_RUN_STATUS_IDLE",
      agent_name: name,
      parent_conversation_id: parentId,
      nesting_depth: 1,
      not_fully_idle: 0,
      killed: 0,
      last_user_input_time: "0001-01-01 00:00:00+00:00",
      app_data_dir: "",
      group_id: "",
    });

    const forest = buildAgentForest([
      baseRow("self-1", "self-1", "self-worker"),
      baseRow("cyc-a", "cyc-b", "cycle-a"),
      baseRow("cyc-b", "cyc-a", "cycle-b"),
    ]);

    const collectIds = (nodes: typeof forest): string[] =>
      nodes.flatMap((n) => [n.id, ...collectIds(n.children)]);

    const ids = collectIds(forest).sort();
    expect(ids).toEqual(["cyc-a", "cyc-b", "self-1"]);
  });
});

describe("AgyCollector (real temporary WAL SQLite database)", () => {
  test("reads WAL DB in read-only mode, applies 24h lookback, reconstructs Swarm tree, and promotes orphans", async () => {
    const dir = createTempDir("agent-board-agy-");
    const dbPath = join(dir, "conversation_summaries.db");
    const now = Date.parse("2026-11-28T16:00:00.000Z");
    const oneHourAgo = now - 1 * 3_600_000;
    const twoHoursAgo = now - 2 * 3_600_000;
    const stale30hAgo = now - 30 * 3_600_000;

    const db = createAgyWalDatabase(dbPath);
    const insertSummary = db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, status, agent_name, parent_conversation_id,
        nesting_depth, not_fully_idle, killed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 1. Active Swarm Coordinator (waiting on workers)
    insertSummary.run(
      "coord-1",
      "Build agent-board",
      "Build agent-board preview",
      18,
      formatAgyUtc(oneHourAgo),
      '["file:///Users/dev/agent-board"]',
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "",
      0,
      1,
      0,
    );

    // 2. Working child worker
    insertSummary.run(
      "worker-1",
      "",
      "",
      12,
      formatAgyUtc(oneHourAgo + 10_000),
      '["file:///Users/dev/agent-board"]',
      "CASCADE_RUN_STATUS_RUNNING",
      "collector-worker",
      "coord-1",
      1,
      1,
      0,
    );

    // 3. Killed child worker
    insertSummary.run(
      "worker-2",
      "",
      "",
      4,
      formatAgyUtc(twoHoursAgo),
      '["file:///Users/dev/agent-board"]',
      "CASCADE_RUN_STATUS_IDLE",
      "legacy-worker",
      "coord-1",
      1,
      0,
      1,
    );

    // 4. Nested depth-2 helper linked via conversation_parents fallback table
    insertSummary.run(
      "helper-1",
      "",
      "",
      3,
      formatAgyUtc(oneHourAgo + 20_000),
      "[]",
      "CASCADE_RUN_STATUS_IDLE",
      "git-helper",
      "",
      2,
      0,
      0,
    );
    db.run(
      "INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)",
      "helper-1",
      "worker-1",
    );

    // 5. Stale coordinator outside 24h lookback window
    insertSummary.run(
      "old-coord",
      "Old Swarm",
      "",
      9,
      formatAgyUtc(stale30hAgo),
      "[]",
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "",
      0,
      0,
      0,
    );

    // 6. Recent orphaned worker whose parent ("old-coord") is outside lookback
    insertSummary.run(
      "orphan-worker",
      "",
      "",
      7,
      formatAgyUtc(twoHoursAgo + 5_000),
      '["file:///Users/dev/other%20repo"]',
      "CASCADE_RUN_STATUS_RUNNING",
      "orphan-verifier",
      "old-coord",
      1,
      1,
      0,
    );

    // 7. Standalone conversation within lookback
    insertSummary.run(
      "solo-1",
      "Quick Refactor",
      "",
      2,
      formatAgyUtc(twoHoursAgo - 5_000),
      "[]",
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "",
      0,
      0,
      0,
    );

    // Keep WAL active (do NOT checkpoint/close until after collecting to prove WAL read-only works)
    const sizeBefore = statSync(dbPath).size;

    try {
      const collector = new AgyCollector({
        dbPath,
        busyTimeoutMs: 1000,
        lookbackHours: 24,
        nowMs: () => now,
      });

      const result = await collector.collect();
      expect(result.health.ok).toBe(true);
      expect(result.health.source).toBe(dbPath);
      expect(statSync(dbPath).size).toBe(sizeBefore);

      // Top-level roots should contain: coord-1, orphan-worker (promoted), solo-1.
      // old-coord MUST be filtered out by the 24h lookback window.
      const roots = result.data;
      expect(roots.map((n) => n.id)).toEqual([
        "coord-1",
        "orphan-worker",
        "solo-1",
      ]);

      const coord = roots[0]!;
      expect(coord).toMatchObject({
        id: "coord-1",
        name: "Build agent-board",
        role: "coordinator",
        status: "waiting",
        parentId: null,
        nestingDepth: 0,
        stepCount: 18,
        workspaces: ["/Users/dev/agent-board"],
      });
      expect(coord.children).toHaveLength(2);

      // Children sorted deterministically by name: collector-worker, legacy-worker
      const collectorWorker = coord.children[0]!;
      expect(collectorWorker).toMatchObject({
        id: "worker-1",
        name: "collector-worker",
        role: "worker",
        status: "working",
        parentId: "coord-1",
        nestingDepth: 1,
      });

      // Nested helper attached via conversation_parents fallback
      expect(collectorWorker.children).toHaveLength(1);
      expect(collectorWorker.children[0]).toMatchObject({
        id: "helper-1",
        name: "git-helper",
        role: "worker",
        status: "idle",
        parentId: "worker-1",
        nestingDepth: 2,
      });

      const legacyWorker = coord.children[1]!;
      expect(legacyWorker).toMatchObject({
        id: "worker-2",
        name: "legacy-worker",
        role: "worker",
        status: "killed",
        killed: true,
      });

      // Orphaned worker promoted to top-level while preserving parentId
      const orphan = roots[1]!;
      expect(orphan).toMatchObject({
        id: "orphan-worker",
        name: "orphan-verifier",
        role: "worker",
        status: "working",
        parentId: "old-coord",
        nestingDepth: 1,
        workspaces: ["/Users/dev/other repo"],
      });

      // Standalone root
      const solo = roots[2]!;
      expect(solo).toMatchObject({
        id: "solo-1",
        name: "Quick Refactor",
        role: "standalone",
        status: "idle",
        parentId: null,
      });
    } finally {
      db.close();
    }
  });

  test("reads closed WAL-mode DB without -shm/-wal files in strict read-only mode (no SQLITE_CANTOPEN)", async () => {
    const dir = createTempDir("agent-board-agy-closed-wal-");
    const dbPath = join(dir, "conversation_summaries.db");
    const now = Date.parse("2026-11-28T16:00:00.000Z");

    const db = createAgyWalDatabase(dbPath);
    db.run(
      `INSERT INTO conversation_summaries (
        conversation_id, title, step_count, last_modified_time,
        workspace_uris, status, agent_name, parent_conversation_id,
        nesting_depth, not_fully_idle, killed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "closed-wal-root",
      "Checkpointed Swarm",
      6,
      formatAgyUtc(now - 60_000),
      '["file:///Users/dev/er-diagram-viewer"]',
      "CASCADE_RUN_STATUS_IDLE",
      "",
      "",
      0,
      0,
      0,
    );
    // Checkpoint and cleanly close the writer, then ensure -wal/-shm are absent
    // so only the WAL-header DB file remains on disk (matching idle agy).
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.close();
    if (existsSync(`${dbPath}-wal`)) unlinkSync(`${dbPath}-wal`);
    if (existsSync(`${dbPath}-shm`)) unlinkSync(`${dbPath}-shm`);

    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);

    const collector = new AgyCollector({
      dbPath,
      busyTimeoutMs: 1000,
      lookbackHours: 24,
      nowMs: () => now,
    });
    const result = await collector.collect();

    expect(result.health.ok).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      id: "closed-wal-root",
      name: "Checkpointed Swarm",
      role: "standalone",
      status: "idle",
      workspaces: ["/Users/dev/er-diagram-viewer"],
    });
    // Strict zero-intrusion guarantee: collector must NOT create -shm/-wal files
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
  });

  test("degrades gracefully when database file does not exist or schema is missing", async () => {
    const dir = createTempDir("agent-board-agy-missing-");
    const missingDbPath = join(dir, "nonexistent.db");

    const missingCollector = new AgyCollector({ dbPath: missingDbPath });
    const missingResult = await missingCollector.collect();
    expect(missingResult.health.ok).toBe(false);
    expect(missingResult.health.source).toBe(missingDbPath);
    expect(missingResult.health.error).toContain("not found");
    expect(missingResult.data).toEqual([]);

    // Existing DB without conversation_summaries table
    const emptyDbPath = join(dir, "empty.db");
    const emptyDb = new Database(emptyDbPath, { create: true, readwrite: true });
    emptyDb.exec("CREATE TABLE unrelated (id TEXT);");
    emptyDb.close();

    const badSchemaCollector = new AgyCollector({ dbPath: emptyDbPath });
    const badSchemaResult = await badSchemaCollector.collect();
    expect(badSchemaResult.health.ok).toBe(false);
    expect(badSchemaResult.health.error).toContain("conversation_summaries");
    expect(badSchemaResult.data).toEqual([]);
  });

  test("merges several data-directory DBs into one forest, skipping missing ones and keeping the newest duplicate", async () => {
    const dir = createTempDir("agent-board-agy-multi-");
    const now = Date.parse("2026-11-28T16:00:00.000Z");
    const insert = `INSERT INTO conversation_summaries (
        conversation_id, title, step_count, last_modified_time, status,
        agent_name, parent_conversation_id, nesting_depth
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

    const appDbPath = join(dir, "app.db");
    const ideDbPath = join(dir, "ide.db");
    const missingDbPath = join(dir, "never-created.db");

    const appDb = createAgyWalDatabase(appDbPath);
    appDb.run(insert, "app-root", "App Swarm", 3, formatAgyUtc(now - 120_000), "CASCADE_RUN_STATUS_RUNNING", "", "", 0);
    // Stale copy of a conversation that also lives (newer) in the IDE DB
    appDb.run(insert, "shared-root", "Stale Copy", 1, formatAgyUtc(now - 600_000), "CASCADE_RUN_STATUS_IDLE", "", "", 0);

    const ideDb = createAgyWalDatabase(ideDbPath);
    ideDb.run(insert, "shared-root", "Fresh Copy", 9, formatAgyUtc(now - 30_000), "CASCADE_RUN_STATUS_RUNNING", "", "", 0);
    ideDb.run(insert, "ide-worker", "", 2, formatAgyUtc(now - 20_000), "CASCADE_RUN_STATUS_RUNNING", "builder", "shared-root", 1);

    try {
      const result = await new AgyCollector({
        dbPath: appDbPath,
        dbPaths: [appDbPath, ideDbPath, missingDbPath],
        lookbackHours: 24,
        nowMs: () => now,
      }).collect();

      // The missing candidate is not an error and is not listed as a source
      expect(result.health).toEqual({
        ok: true,
        source: `${appDbPath}, ${ideDbPath}`,
      });
      expect(result.data.map((a) => a.id)).toEqual(["shared-root", "app-root"]);
      expect(result.data[0]).toMatchObject({
        title: "Fresh Copy",
        stepCount: 9,
        role: "coordinator",
      });
      expect(result.data[0]!.children.map((c) => c.id)).toEqual(["ide-worker"]);
    } finally {
      appDb.close();
      ideDb.close();
    }
  });

  test("keeps data from readable DBs and reports the unreadable one by path", async () => {
    const dir = createTempDir("agent-board-agy-partial-");
    const now = Date.parse("2026-11-28T16:00:00.000Z");

    const goodDbPath = join(dir, "good.db");
    const goodDb = createAgyWalDatabase(goodDbPath);
    goodDb.run(
      `INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, status)
       VALUES (?, ?, ?, ?)`,
      "good-root",
      "Readable",
      formatAgyUtc(now - 60_000),
      "CASCADE_RUN_STATUS_IDLE",
    );

    const badDbPath = join(dir, "bad.db");
    const badDb = new Database(badDbPath, { create: true, readwrite: true });
    badDb.exec("CREATE TABLE unrelated (id TEXT);");
    badDb.close();

    try {
      const result = await new AgyCollector({
        dbPath: goodDbPath,
        dbPaths: [goodDbPath, badDbPath],
        lookbackHours: 24,
        nowMs: () => now,
      }).collect();

      expect(result.data.map((a) => a.id)).toEqual(["good-root"]);
      expect(result.health.ok).toBe(false);
      expect(result.health.source).toBe(`${goodDbPath}, ${badDbPath}`);
      expect(result.health.error).toContain(`${badDbPath}: `);
      expect(result.health.error).toContain("conversation_summaries");
      expect(result.health.error).not.toContain(`${goodDbPath}: `);
    } finally {
      goodDb.close();
    }
  });

  test("allows immutable fallback for 0-byte -wal without -shm, but rejects non-empty -wal without -shm", async () => {
    const dir = createTempDir("agent-board-agy-wal-guard-");
    const dbPath = join(dir, "conversation_summaries.db");
    const now = Date.parse("2026-11-28T16:00:00.000Z");

    const db = createAgyWalDatabase(dbPath);
    db.run(
      `INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, status)
       VALUES (?, ?, ?, ?)`,
      "wal-root",
      "Checkpointed",
      formatAgyUtc(now - 60_000),
      "CASCADE_RUN_STATUS_IDLE",
    );
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.close();
    if (existsSync(`${dbPath}-shm`)) unlinkSync(`${dbPath}-shm`);

    const setMode = (mode: string) => {
      const res = Bun.spawnSync(["chmod", mode, dir], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(res.exitCode).toBe(0);
    };

    // 1. 0-byte -wal with missing -shm in read-only dir (forces SQLITE_CANTOPEN on plain open):
    //    safe to read via immutable=1 without creating -shm
    writeFileSync(`${dbPath}-wal`, "");
    expect(statSync(`${dbPath}-wal`).size).toBe(0);
    const collector = new AgyCollector({
      dbPath,
      busyTimeoutMs: 1000,
      lookbackHours: 24,
      nowMs: () => now,
    });
    setMode("555");
    try {
      const emptyWalRes = await collector.collect();
      expect(emptyWalRes.health.ok).toBe(true);
      expect(emptyWalRes.data.map((n) => n.id)).toEqual(["wal-root"]);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);

      // 2. Non-empty -wal with missing -shm: MUST NOT silently return stale immutable=1 data as ok
      setMode("755");
      writeFileSync(`${dbPath}-wal`, "uncheckpointed-wal-bytes");
      expect(statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);
      setMode("555");
      const staleWalRes = await collector.collect();
      expect(staleWalRes.health.ok).toBe(false);
      expect(staleWalRes.data).toEqual([]);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);
    } finally {
      setMode("755");
    }
  });

  test("returns rows when conversation_summaries omits optional last_modified_time column", async () => {
    const dir = createTempDir("agent-board-agy-no-lmt-");
    const dbPath = join(dir, "minimal.db");

    const db = new Database(dbPath, { create: true, readwrite: true });
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT ''
      );
    `);
    db.run(
      "INSERT INTO conversation_summaries (conversation_id, title, status) VALUES (?, ?, ?)",
      "minimal-1",
      "Minimal Row",
      "CASCADE_RUN_STATUS_RUNNING",
    );
    db.close();

    const result = await new AgyCollector({ dbPath }).collect();
    expect(result.health.ok).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      id: "minimal-1",
      name: "Minimal Row",
      status: "working",
    });
  });
});
