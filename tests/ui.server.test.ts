import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listUiAssetPaths, UI_ROOT } from "../scripts/gen-ui-manifest.ts";
import {
  createBoardServer,
  MAX_SSE_CLIENTS,
  type BoardServerHandle,
  type UiBundle,
} from "../src/server.ts";
import type { AppConfig, BoardSnapshot } from "../src/types.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const activeServers: BoardServerHandle[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  const pendingCleanups = cleanups.splice(0, cleanups.length);
  await Promise.all(pendingCleanups.map((fn) => fn()));
  while (activeServers.length > 0) {
    const s = activeServers.pop();
    if (s) {
      await s.stop();
    }
  }
});

interface TestBoard {
  handle: BoardServerHandle;
  /** How many times the board has collected a snapshot so far. */
  collects(): number;
  /** Changes what the next collection reports, so its hash differs. */
  setAgentCount(count: number): void;
}

function startBoard(
  pollIntervalMs: number,
  ui?: UiBundle,
  maxSseClients?: number,
): TestBoard {
  const config: AppConfig = {
    host: "127.0.0.1",
    port: 0,
    repoPath: "/mock/repo",
    dbPath: "/mock/agy.db",
    pollIntervalMs,
    sseHeartbeatMs: 60_000,
    sqliteBusyTimeoutMs: 1000,
    lookbackHours: 24,
  };
  let collects = 0;
  let agentCount = 0;
  const handle = createBoardServer(config, {
    ui,
    maxSseClients,
    collectors: {
      agyCollector: {
        name: "agy",
        async collect() {
          collects += 1;
          const data = Array.from({ length: agentCount }, (_unused, index) => ({
            id: `agent-${index}`,
            name: `agent-${index}`,
            role: "standalone" as const,
            status: "idle" as const,
            rawStatus: "CASCADE_RUN_STATUS_IDLE",
            parentId: null,
            nestingDepth: 0,
            title: "",
            stepCount: 0,
            notFullyIdle: false,
            killed: false,
            workspaces: [],
            updatedAt: "2026-01-15T09:00:00.000Z",
            updatedAtMs: 0,
            children: [],
          }));
          return { data, health: { ok: true, source: "/mock/agy.db" } };
        },
      },
      gitCollector: {
        name: "git",
        async collect() {
          return { data: { worktrees: [], conflicts: [] }, health: { ok: true, source: "/mock/repo" } };
        },
      },
      swarmCollector: {
        name: "swarm",
        async collect() {
          return { data: [], health: { ok: true, source: "/mock/brain" } };
        },
      },
    },
  });
  activeServers.push(handle);
  return {
    handle,
    collects: () => collects,
    setAgentCount(count: number) { agentCount = count; },
  };
}

async function waitFor(condition: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** Resolves once the collection the server runs at startup has finished. */
async function startupCollected(board: TestBoard): Promise<void> {
  await waitFor(() => board.handle.getLatestSnapshot() !== null, "the startup collection");
  expect(board.collects()).toBe(1);
}

/** Resolves once no collection has happened for `quietMs`, returning the final count. */
async function collectionsSettled(board: TestBoard, quietMs: number): Promise<number> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const before = board.collects();
    await Bun.sleep(quietMs);
    if (board.collects() === before) return before;
    if (Date.now() > deadline) throw new Error("Collections never stopped");
  }
}

/** Opens the event stream and returns a reader for its `snapshot` frames. */
async function openEventStream(url: string): Promise<{ next(): Promise<BoardSnapshot>; close(): Promise<void> }> {
  const abort = new AbortController();
  const response = await fetch(`${url}/api/events`, { signal: abort.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    abort.abort();
    await reader.cancel().catch(() => {});
  };
  cleanups.push(close);
  return {
    close,
    async next(): Promise<BoardSnapshot> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
          if (data !== "") return JSON.parse(data) as BoardSnapshot;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Event stream closed before the next snapshot");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

describe("frontend routes", () => {
  const ui: UiBundle = {
    indexHtml: "<!doctype html><title>test board</title>",
    assets: new Map([
      ["main.js", { body: "export const answer = 42;\n", contentType: "text/javascript; charset=utf-8" }],
      ["styles/base.css", { body: "body { margin: 0; }\n", contentType: "text/css; charset=utf-8" }],
    ]),
  };

  test("serves the page shell and each asset with its content type, uncached", async () => {
    const { handle } = startBoard(60_000, ui);

    const page = await fetch(`${handle.url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toBe(ui.indexHtml);

    for (const [path, asset] of ui.assets) {
      const response = await fetch(`${handle.url}/ui/${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(asset.contentType);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe(asset.body);
    }
  });

  test("answers 404 for anything that is not in the bundle", async () => {
    const { handle } = startBoard(60_000, ui);
    for (const path of [
      "/ui/",
      "/ui/missing.js",
      "/ui/main.js/",
      "/ui/MAIN.JS",
      "/ui/styles",
      "/ui/manifest.ts",
      "/ui/%2e%2e/server.ts",
      "/ui/..%2f..%2fpackage.json",
      "/ui/styles/..%2f..%2f..%2fpackage.json",
    ]) {
      const response = await fetch(`${handle.url}${path}`);
      expect([path, response.status]).toEqual([path, 404]);
      await response.body?.cancel();
    }
  });

  test("allows only GET on assets", async () => {
    const { handle } = startBoard(60_000, ui);
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await fetch(`${handle.url}/ui/main.js`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      await response.body?.cancel();
    }
  });
});

describe("demand-driven polling", () => {
  const POLL_MS = 20;

  test("collects once at startup and then stays idle while nobody is watching", async () => {
    const board = startBoard(POLL_MS);
    await startupCollected(board);

    await Bun.sleep(POLL_MS * 10);
    expect(board.collects()).toBe(1);
  });

  test("polls while a browser is connected and stops when it leaves", async () => {
    const board = startBoard(POLL_MS);
    await startupCollected(board);

    const stream = await openEventStream(board.handle.url);
    await stream.next();
    const whenConnected = board.collects();
    await waitFor(() => board.collects() >= whenConnected + 3, "polling while connected");

    await stream.close();
    // The server notices the disconnect asynchronously, so allow it a moment.
    const settled = await collectionsSettled(board, POLL_MS * 5);
    await Bun.sleep(POLL_MS * 10);
    expect(board.collects()).toBe(settled);
  });

  test("keeps polling until the last of several browsers leaves", async () => {
    const board = startBoard(POLL_MS);
    const first = await openEventStream(board.handle.url);
    const second = await openEventStream(board.handle.url);
    await first.next();
    await second.next();

    await first.close();
    await Bun.sleep(POLL_MS * 5);
    const withOneLeft = board.collects();
    await waitFor(() => board.collects() >= withOneLeft + 3, "polling with one browser left");
  });

  test("a browser connecting after an idle period gets current data, not the stale cache", async () => {
    const board = startBoard(POLL_MS);
    await startupCollected(board);
    expect(board.handle.getLatestSnapshot()?.summary.totalAgents).toBe(0);

    board.setAgentCount(2);
    await Bun.sleep(POLL_MS * 3);
    expect(board.handle.getLatestSnapshot()?.summary.totalAgents).toBe(0);

    const stream = await openEventStream(board.handle.url);
    expect((await stream.next()).summary.totalAgents).toBe(2);
  });

  test("GET /api/snapshot refreshes on demand while idle, at most once per interval", async () => {
    const board = startBoard(250);
    await startupCollected(board);

    // Fresh cache: served without collecting again.
    const cached = (await (await fetch(`${board.handle.url}/api/snapshot`)).json()) as BoardSnapshot;
    expect(cached.summary.totalAgents).toBe(0);
    expect(board.collects()).toBe(1);

    board.setAgentCount(3);
    await Bun.sleep(300);
    expect(board.collects()).toBe(1);

    // Stale cache: concurrent requests share a single collection.
    const responses = await Promise.all([1, 2, 3].map(() => fetch(`${board.handle.url}/api/snapshot`)));
    const snapshots = (await Promise.all(responses.map((response) => response.json()))) as BoardSnapshot[];
    expect(snapshots.map((snapshot) => snapshot.summary.totalAgents)).toEqual([3, 3, 3]);
    expect(board.collects()).toBe(2);
  });

  test("stopping the server ends polling even with a browser attached", async () => {
    const board = startBoard(POLL_MS);
    const stream = await openEventStream(board.handle.url);
    await stream.next();

    await board.handle.stop();
    const atStop = board.collects();
    await Bun.sleep(POLL_MS * 10);
    expect(board.collects()).toBe(atStop);
  });

  test("refreshNow() after stop() does not invoke collectors", async () => {
    const board = startBoard(60_000);
    await startupCollected(board);
    const beforeStop = board.collects();
    const cached = board.handle.getLatestSnapshot();
    expect(cached).not.toBeNull();

    await board.handle.stop();
    const afterStopSnap = await board.handle.refreshNow();
    expect(afterStopSnap).toEqual(cached!);
    expect(board.collects()).toBe(beforeStop);
  });

  test("SSE enforces MAX_SSE_CLIENTS cap with 503", async () => {
    expect(MAX_SSE_CLIENTS).toBe(64);
    const cap = 2;
    const board = startBoard(60_000, undefined, cap);
    await startupCollected(board);

    const first = await openEventStream(board.handle.url);
    await first.next();
    const second = await openEventStream(board.handle.url);
    await second.next();

    const overflow = await fetch(`${board.handle.url}/api/events`);
    expect(overflow.status).toBe(503);
    await overflow.text();

    // Closing one stream frees a slot
    await second.close();
    const deadline = Date.now() + 3000;
    let recovered = false;
    while (Date.now() < deadline) {
      const abort = new AbortController();
      const retry = await fetch(`${board.handle.url}/api/events`, {
        signal: abort.signal,
      });
      if (retry.status === 200) {
        const reader = retry.body!.getReader();
        await reader.read();
        cleanups.push(async () => {
          abort.abort();
          await reader.cancel().catch(() => {});
        });
        recovered = true;
        break;
      }
      await retry.text();
      await Bun.sleep(15);
    }
    expect(recovered).toBe(true);
    await first.close();
    await cleanups.pop()?.();
    // Allow Bun.serve to process the client FINs before server.stop(true).
    await Bun.sleep(50);
  });
});

describe("the agent-board program", () => {
  async function freePort(): Promise<number> {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const port = probe.port;
    await probe.stop(true);
    return port;
  }

  test("serves the embedded frontend exactly as it is on disk", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "agent-board-cli-"));
    cleanups.push(() => rmSync(scratch, { recursive: true, force: true }));
    const port = await freePort();

    // Pointed at an empty scratch directory: it must not read real agy data.
    const child = Bun.spawn(
      [
        process.argv[0]!, join(REPO_ROOT, "src", "server.ts"),
        "--port", String(port),
        "--repo", scratch,
        "--db", join(scratch, "missing.db"),
        "--brain-dir", join(scratch, "brain"),
      ],
      { cwd: scratch, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    cleanups.push(async () => {
      child.kill();
      await child.exited;
    });

    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10_000;
    for (;;) {
      if (child.exitCode !== null) {
        const stderr = await Bun.readableStreamToText(child.stderr as ReadableStream<Uint8Array>);
        throw new Error(`agent-board exited with ${child.exitCode}: ${stderr}`);
      }
      try {
        const health = await fetch(`${base}/api/health`);
        await health.body?.cancel();
        if (health.ok) break;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) throw new Error("agent-board did not start listening in time");
      await Bun.sleep(25);
    }

    const page = await fetch(`${base}/`);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toBe(readFileSync(join(UI_ROOT, "index.html"), "utf8"));

    const assetPaths = listUiAssetPaths();
    expect(assetPaths).toContain("main.js");
    for (const path of assetPaths) {
      const response = await fetch(`${base}/ui/${path}`);
      expect([path, response.status]).toEqual([path, 200]);
      expect(response.headers.get("content-type")).toBe(
        path.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
      );
      expect(await response.text()).toBe(readFileSync(join(UI_ROOT, path), "utf8"));
    }

    // Files that are not frontend assets stay unreachable.
    for (const path of ["/ui/manifest.ts", "/ui/index.html", "/src/server.ts"]) {
      const response = await fetch(`${base}${path}`);
      expect([path, response.status]).toEqual([path, 404]);
      await response.body?.cancel();
    }
  }, 20_000);
});
