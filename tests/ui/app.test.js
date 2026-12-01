// Boots the real frontend on the fake DOM and drives it the way a user would:
// snapshots arrive over SSE, everything else is clicks and key presses.

import { beforeEach, describe, expect, test } from "bun:test";

import { bootApp, readUiFile } from "./helpers/app.js";
import { FakeEvent, FakeEventSource } from "./helpers/fake-dom.js";
import { makeBoardSnapshot } from "../fixtures/board-snapshot.ts";

const app = await bootApp();
const { dom } = await import("../../src/ui/core/dom.js");
const { resolveActiveSwarm } = await import("../../src/ui/core/selectors.js");
const { I18N } = await import("../../src/ui/i18n/messages.js");
const { fetchDetectedIdes, openInIde } = await import("../../src/ui/features/ide.js");
const { copyEventText, eventMatchesKindFilter } = await import("../../src/ui/features/timeline.js");
const { fitRefGraphZoom } = await import("../../src/ui/layout/zoom.js");

const texts = (selector) => app.queryAll(selector).map((node) => node.textContent);
const pressed = (selector) => app.queryAll(selector).map((node) => node.getAttribute("aria-pressed"));

beforeEach(() => {
  app.reset();
});

describe("boot", () => {
  test("every element the app looks up exists in index.html", () => {
    const missing = Object.entries(dom)
      .filter(([, value]) => value === null || value === undefined || (typeof value.length === "number" && value.length === 0))
      .map(([key]) => key);
    expect(missing).toEqual([]);
  });

  test("asks the server for IDEs and a snapshot, and opens one event stream", () => {
    expect(app.requests.slice(0, 2).map((request) => request.url).sort()).toEqual(["/api/ides", "/api/snapshot"]);
    expect(FakeEventSource.instances.map((stream) => stream.url)).toContain("/api/events");
    expect(app.window.intervals.map((entry) => entry.delay)).toEqual([1000]);
  });

  test("index.html loads only same-origin /ui/ assets", () => {
    const urls = [
      ...app.queryAll("link").map((node) => node.getAttribute("href")),
      ...app.queryAll("script").map((node) => node.getAttribute("src")),
    ];
    expect(urls.length).toBeGreaterThan(1);
    expect(urls.filter((url) => !url || !url.startsWith("/ui/"))).toEqual([]);
    expect(app.queryAll("script").map((node) => node.textContent.trim())).toEqual([""]);
  });
});

describe("rendering a snapshot", () => {
  test("header, graph, timeline and worktrees all reflect the data", () => {
    expect(app.byId("conn-pill").dataset.state).toBe("connected");
    expect(app.byId("kpi-working").textContent).toBe("1");
    expect(app.byId("kpi-waiting").textContent).toBe("1");
    expect(app.byId("kpi-dirty").textContent).toBe("2/2");
    expect(app.byId("repo-path").textContent).toBe("/tmp/demo-repo");

    expect(app.queryAll(".svg-node").map((node) => node.getAttribute("data-node-name")).sort())
      .toEqual(["builder", "coordinator", "reviewer"]);
    expect(app.queryAll("#timeline-list .event-row").map((row) => row.getAttribute("data-event-seq")))
      .toEqual(["4", "3", "2", "1"]);
    expect(app.queryAll(".wt-card").map((card) => card.getAttribute("data-wt-path")))
      .toEqual(["/tmp/demo-repo", "/tmp/demo-repo-wt/feature-auth"]);
  });

  test("shows the workflow graph when there is a swarm and the agent tree when there is none", () => {
    expect(app.isRendered("#workflow-view")).toBe(true);
    expect(app.isRendered("#tree-view")).toBe(false);
    expect(pressed(".view-btn")).toEqual(["true", "false"]);

    app.pushSnapshot(makeBoardSnapshot({ swarms: 0 }));
    expect(app.isRendered("#workflow-view")).toBe(false);
    expect(app.isRendered("#tree-view")).toBe(true);
    expect(app.byId("agent-tree-container").textContent).toContain("builder");
  });

  test("switches between swarms with the tab bar", () => {
    app.pushSnapshot(makeBoardSnapshot({ swarms: 2 }));
    const tabs = app.queryAll("#swarm-selector-bar .swarm-tab");
    expect(tabs.map((tab) => tab.getAttribute("data-swarm-id"))).toEqual(["alpha", "swarm-2"]);

    app.click(tabs[1]);
    expect(app.state.selectedSwarmId).toBe("swarm-2");
    expect(app.queryAll("#swarm-selector-bar .swarm-tab").map((tab) => tab.getAttribute("aria-selected")))
      .toEqual(["false", "true"]);
  });

  test("renders hostile board text as text, never as markup", () => {
    const snapshot = makeBoardSnapshot();
    const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const swarm = snapshot.swarms[0];
    swarm.title = payload;
    swarm.goal = { title: payload, line: payload };
    swarm.members[1].task = payload;
    swarm.events[3].summary = payload;
    swarm.events[3].detail = payload;
    snapshot.worktrees[0].branch = payload;
    snapshot.worktrees[0].changes[0].path = payload;
    app.pushSnapshot(snapshot);
    app.click('#timeline-list [data-event-seq="4"]');

    expect(app.byId("event-detail-pane").textContent).toContain(payload);
    expect(app.queryAll("img")).toEqual([]);
    expect(app.queryAll("script").length).toBe(1);
    expect(app.document.descendants().filter((node) => node.hasAttribute("onerror"))).toEqual([]);
  });

  test("ignores malformed stream payloads and keeps the last good board", () => {
    const stream = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    stream.emit("snapshot", "{not json");
    stream.emit("snapshot", "");
    stream.emit("snapshot", "null");
    expect(app.queryAll(".svg-node").length).toBe(3);
  });
});

describe("view mode and timeline controls", () => {
  test("the view switch swaps the pane body and its pressed state", () => {
    app.click('.view-btn[data-view-mode="tree"]');
    expect(pressed(".view-btn")).toEqual(["false", "true"]);
    expect(app.isRendered("#tree-view")).toBe(true);
    expect(app.isRendered("#workflow-view")).toBe(false);

    app.click('.view-btn[data-view-mode="graph"]');
    expect(pressed(".view-btn")).toEqual(["true", "false"]);
    expect(app.isRendered("#workflow-view")).toBe(true);
  });

  test("the order button reverses the timeline", () => {
    app.click("#timeline-order-btn");
    expect(app.queryAll("#timeline-list .event-row").map((row) => row.getAttribute("data-event-seq")))
      .toEqual(["1", "2", "3", "4"]);
  });

  test("selecting an event opens its detail, and Esc closes it", () => {
    expect(app.isRendered("#event-detail-pane")).toBe(false);
    app.click('#timeline-list [data-event-seq="2"]');

    expect(app.state.selectedEventSeq).toBe(2);
    expect(app.isRendered("#event-detail-pane")).toBe(true);
    expect(app.byId("event-detail-pane").textContent).toContain("Detail body of event 2.");
    expect(app.query('#timeline-list [data-event-seq="2"]').getAttribute("aria-pressed")).toBe("true");

    app.press("Escape");
    expect(app.state.selectedEventSeq).toBeNull();
    expect(app.isRendered("#event-detail-pane")).toBe(false);
  });

  test("a selected event survives the next snapshot", () => {
    app.click('#timeline-list [data-event-seq="3"]');
    app.pushSnapshot(makeBoardSnapshot());
    expect(app.state.selectedEventSeq).toBe(3);
    expect(app.isRendered("#toggle-detail-fullscreen")).toBe(true);
  });
});

describe("panels", () => {
  test("collapse state is remembered in localStorage", () => {
    app.click("#toggle-timeline-panel");
    expect(JSON.parse(app.window.localStorage.getItem("agent-board:panels")).timeline).toBe(true);
    expect(app.isRendered(".timeline-body")).toBe(false);

    app.click("#toggle-timeline-panel");
    expect(JSON.parse(app.window.localStorage.getItem("agent-board:panels")).timeline).toBe(false);
    expect(app.isRendered(".timeline-body")).toBe(true);
  });

  test("a quiet Git state folds the right pane to its rail, which expands it again", () => {
    app.reset(makeBoardSnapshot({ gitQuiet: true }));
    expect(app.byId("right-pane").classList.contains("is-collapsed")).toBe(true);
    expect(app.isRendered("#right-pane-rail")).toBe(true);
    expect(app.isRendered("#worktree-list")).toBe(false);

    app.click("#rail-expand-btn");
    expect(app.byId("right-pane").classList.contains("is-collapsed")).toBe(false);
    expect(app.isRendered("#worktree-list")).toBe(true);
  });

  test("a conflict shows the radar with one alert and its own controls", () => {
    app.reset(makeBoardSnapshot({ withConflict: true }));
    expect(app.byId("kpi-conflicts").textContent).toBe("1");
    expect(app.queryAll("#conflict-radar-slot .radar-alert-panel").length).toBe(1);
    expect(app.byId("conflict-radar-slot").textContent).toContain("src/auth.ts");

    const toggle = app.byId("toggle-conflicts-panel");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    app.click(toggle);
    // The radar header is rebuilt on every render, so look the button up again.
    expect(app.byId("toggle-conflicts-panel").getAttribute("aria-expanded")).toBe("false");
    expect(app.isRendered(".radar-alert-list")).toBe(false);
    expect(app.isRendered("#toggle-conflicts-fullscreen")).toBe(true);
  });
});

describe("worktrees", () => {
  test("the filter narrows the file list", () => {
    const filter = app.byId("worktree-filter");
    filter.value = "server";
    filter.dispatchEvent({ type: "input", bubbles: true });
    expect(texts(".file-row .file-base")).toEqual(["server.ts"]);

    filter.value = "";
    filter.dispatchEvent({ type: "input", bubbles: true });
    expect(texts(".file-row .file-base")).toEqual(["auth.ts", "auth.ts", "server.ts"]);
  });

  test("clicking a file asks the server to open it in the detected IDE", async () => {
    app.requests.length = 0;
    app.click('.file-row[data-open-file="/tmp/demo-repo-wt/feature-auth/src/server.ts"]');
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(app.requests.map((request) => [request.method, request.url])).toEqual([["POST", "/api/open"]]);
    expect(JSON.parse(app.requests[0].body)).toMatchObject({
      ide: "cursor",
      file: "/tmp/demo-repo-wt/feature-auth/src/server.ts",
      line: 1,
    });
    expect(app.byId("toast-region").children.map((toast) => toast.className)).toEqual(["toast toast-ok"]);
  });
});

describe("language", () => {
  test("switching to Chinese re-labels static and dynamic UI and is remembered", () => {
    app.click('.lang-btn[data-lang="zh"]');
    expect(app.document.documentElement.lang).toBe("zh-CN");
    expect(app.window.localStorage.getItem("agent-board:lang")).toBe("zh");
    expect(app.byId("toggle-swarm-fullscreen").textContent).toBe(I18N.zh.focusMode);
    expect(app.byId("conn-label").textContent).toBe(I18N.zh.connConnected);
    expect(app.query('.view-btn[data-view-mode="tree"]').textContent).toBe(I18N.zh.viewTree);

    app.click('.lang-btn[data-lang="en"]');
    expect(app.document.documentElement.lang).toBe("en");
    expect(app.byId("toggle-swarm-fullscreen").textContent).toBe(I18N.en.focusMode);
  });

  test("every data-i18n key in index.html exists in both languages", () => {
    const keys = [
      ...app.queryAll("[data-i18n]").map((node) => node.getAttribute("data-i18n")),
      ...app.queryAll("[data-i18n-placeholder]").map((node) => node.getAttribute("data-i18n-placeholder")),
    ];
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((key) => !(key in I18N.en) || !(key in I18N.zh))).toEqual([]);
  });
});

describe("connection state", () => {
  test("a closed stream goes offline and reconnects with a new stream", () => {
    const before = FakeEventSource.instances.length;
    const stream = FakeEventSource.instances[before - 1];
    app.window.timeouts.clear();

    stream.fail(FakeEventSource.CLOSED);
    expect(app.byId("conn-pill").dataset.state).toBe("offline");
    expect([...app.window.timeouts.values()].map((entry) => entry.delay)).toEqual([3000]);

    app.window.runTimeouts();
    expect(FakeEventSource.instances.length).toBe(before + 1);
    expect(app.byId("conn-pill").dataset.state).toBe("reconnecting");

    app.pushSnapshot(makeBoardSnapshot());
    expect(app.byId("conn-pill").dataset.state).toBe("connected");
  });

  test("late error on a replaced EventSource does not clobber connState or schedule reconnect", () => {
    const oldStream = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    app.window.timeouts.clear();

    // Force a reconnect to replace state.eventSource with a new stream.
    oldStream.fail(FakeEventSource.CLOSED);
    app.window.runTimeouts();
    const newStream = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    expect(newStream).not.toBe(oldStream);
    newStream.open();
    expect(app.state.connState).toBe("connected");
    app.window.timeouts.clear();

    // Late error from the stale stream must be ignored.
    oldStream.fail(FakeEventSource.CLOSED);
    expect(app.state.connState).toBe("connected");
    expect(app.window.timeouts.size).toBe(0);
  });
});

describe("regression tests for F2-F8", () => {
  test("F2: Enter/Space keydown on nested .open-ide-chip (git & non-git) and .ev-actor does not trigger row action", async () => {
    app.requests.length = 0;
    const chip = app.query(".file-row .open-ide-chip");
    expect(chip).toBeTruthy();
    chip.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
    chip.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: " " }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(app.requests.filter((r) => r.url === "/api/open")).toEqual([]);

    // Non-git recent files row
    const nonGit = makeBoardSnapshot({ gitQuiet: true });
    nonGit.worktrees = [];
    nonGit.recentFiles = [{
      path: "notes.md",
      absolutePath: "/tmp/demo-repo/notes.md",
      modifiedAtMs: Date.now(),
      sizeBytes: 42,
    }];
    nonGit.repos[nonGit.repoPath] = {
      repoPath: nonGit.repoPath,
      worktrees: [],
      conflicts: [],
      recentFiles: nonGit.recentFiles,
      health: { ok: true, source: "workspace scan" },
    };
    app.pushSnapshot(nonGit);
    app.requests.length = 0;
    const recentChip = app.query(".file-row .open-ide-chip");
    expect(recentChip).toBeTruthy();
    recentChip.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
    recentChip.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: " " }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(app.requests.filter((r) => r.url === "/api/open")).toEqual([]);

    // Nested .ev-actor inside .event-row
    app.reset();
    const actorBtn = app.query('#timeline-list [data-event-seq="2"] .ev-actor');
    expect(actorBtn).toBeTruthy();
    actorBtn.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
    actorBtn.dispatchEvent(new FakeEvent("keydown", { bubbles: true, cancelable: true, key: " " }));
    expect(app.state.selectedEventSeq).toBeNull();
  });

  test("F3: SSE snapshot preserves .line-input focus/value and Guide/timeline/detail scrollTop", () => {
    const lineInput = app.query('.line-input[data-line-file="/tmp/demo-repo-wt/feature-auth/src/server.ts"]');
    expect(lineInput).toBeTruthy();
    lineInput.focus();
    lineInput.value = "42";
    lineInput.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    app.byId("worktree-list").scrollTop = 75;

    app.pushSnapshot(makeBoardSnapshot());

    const refocused = app.query('.line-input[data-line-file="/tmp/demo-repo-wt/feature-auth/src/server.ts"]');
    expect(app.document.activeElement).toBe(refocused);
    expect(refocused.value).toBe("42");
    expect(app.byId("worktree-list").scrollTop).toBe(75);

    // Timeline list & event detail scroll preservation
    app.byId("timeline-list").scrollTop = 64;
    app.click('#timeline-list [data-event-seq="2"]');
    const detailBody = app.query("#event-detail-pane .event-detail-body");
    expect(detailBody).toBeTruthy();
    detailBody.scrollTop = 88;
    app.pushSnapshot(makeBoardSnapshot());
    expect(app.byId("timeline-list").scrollTop).toBe(64);
    expect(app.query("#event-detail-pane .event-detail-body").scrollTop).toBe(88);

    // Guide modal scroll preservation + signature skip
    app.click("#guide-btn");
    expect(app.state.guideOpen).toBe(true);
    const guideBody = app.byId("guide-body");
    const firstSectionBefore = guideBody.children[0];
    guideBody.scrollTop = 120;
    app.pushSnapshot(makeBoardSnapshot());
    expect(guideBody.scrollTop).toBe(120);
    expect(guideBody.children[0]).toBe(firstSectionBefore);
  });

  test("F4: This Repo scope uses active swarm repo context and resolveActiveSwarm stays pure", () => {
    const snap = makeBoardSnapshot({ swarms: 2 });
    const repoB = "/tmp/repo-b";
    snap.swarms[1].repoPath = repoB;
    for (const m of snap.swarms[1].members) {
      m.workspaces = [repoB];
      m.matchedWorktreePath = null;
    }
    snap.repos[repoB] = {
      repoPath: repoB,
      worktrees: [{
        path: repoB,
        name: "repo-b",
        branch: "main",
        head: "fedcba9876543210fedcba9876543210fedcba98",
        detached: false,
        bare: false,
        isMain: true,
        locked: false,
        prunable: false,
        changes: [],
        isDirty: false,
      }],
      conflicts: [],
      recentFiles: [],
      health: { ok: true, source: "git worktree list" },
    };

    app.reset(snap);
    // Pure selector check: resolveActiveSwarm must not mutate selectedSwarmId when null
    expect(app.state.selectedSwarmId).toBeNull();
    const resolved = resolveActiveSwarm(snap);
    expect(resolved.active.swarmId).toBe("alpha");
    expect(app.state.selectedSwarmId).toBeNull();

    // Select Repo B swarm -> toggle "This Repo" -> Repo B remains active, Repo A filtered out
    app.click('#swarm-selector-bar .swarm-tab[data-swarm-id="swarm-2"]');
    expect(app.state.selectedSwarmId).toBe("swarm-2");
    app.click('.scope-btn[data-agent-scope="repo"]');

    expect(app.state.agentScope).toBe("repo");
    expect(app.state.selectedSwarmId).toBe("swarm-2");
    expect(app.byId("repo-path").textContent).toBe(repoB);
    expect(resolveActiveSwarm(snap).scoped.map((s) => s.swarmId)).toEqual(["swarm-2"]);
    expect(app.queryAll("#swarm-selector-bar .swarm-tab").map((tab) => tab.getAttribute("data-swarm-id"))).toEqual(["swarm-2"]);

    // Switch back to "All" -> both swarms appear and Repo B remains selected
    app.click('.scope-btn[data-agent-scope="all"]');
    const tabs = app.queryAll("#swarm-selector-bar .swarm-tab");
    expect(tabs.map((tab) => tab.getAttribute("data-swarm-id"))).toEqual(["alpha", "swarm-2"]);
    expect(app.state.selectedSwarmId).toBe("swarm-2");
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  });

  test("F6: worktree collapses while file filter active, conflict auto-expand keeps null manual state, window blur clears resize", () => {
    // Collapsing worktree header while filter matches files inside it
    const filter = app.byId("worktree-filter");
    filter.value = "server.ts";
    filter.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    const wtCardSelector = '.wt-card[data-wt-path="/tmp/demo-repo-wt/feature-auth"]';
    expect(app.query(wtCardSelector).getAttribute("data-expanded")).toBe("true");

    app.click(`${wtCardSelector} .wt-header`);
    expect(app.query(wtCardSelector).getAttribute("data-expanded")).toBe("false");
    expect(app.query(`${wtCardSelector} .wt-body`).hidden).toBe(true);

    // Conflict auto-expand leaves manualPanelState.conflicts === null
    app.reset(makeBoardSnapshot({ withConflict: false }));
    app.state.manualPanelState.conflicts = true;
    app.pushSnapshot(makeBoardSnapshot({ withConflict: true }));
    expect(app.state.manualPanelState.conflicts).toBeNull();

    // Window blur clears is-resizing-* classes for both resizers
    const rightResizer = app.byId("right-pane-resizer");
    rightResizer.dispatchEvent(new FakeEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 800 }));
    expect(app.document.body.classList.contains("is-resizing-right-pane")).toBe(true);
    app.window.dispatchEvent(new FakeEvent("blur"));
    expect(app.document.body.classList.contains("is-resizing-right-pane")).toBe(false);

    const tlResizer = app.byId("timeline-resizer");
    tlResizer.dispatchEvent(new FakeEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientY: 600 }));
    expect(app.document.body.classList.contains("is-resizing-timeline")).toBe(true);
    app.window.dispatchEvent(new FakeEvent("blur"));
    expect(app.document.body.classList.contains("is-resizing-timeline")).toBe(false);
  });

  test("F7: Ref Graph Prev/Next skips isolated events, empty ref graph clears layout, copy checks execCommand, hub-aware handoff filter", async () => {
    const snap = makeBoardSnapshot();
    // Add an isolated event (#5, no refs, not referenced by anything)
    snap.swarms[0].events.push({
      seq: 5,
      from: "reviewer",
      targets: ["all"],
      kind: "broadcast",
      time: "2026-01-15 09:05:00",
      summary: "isolated broadcast #5",
      detail: "Isolated event detail",
      refs: [],
    });
    app.reset(snap);

    app.click('.tl-view-btn[data-tl-view="refs"]');
    expect(app.state.hideIsolatedRefs).toBe(true);
    expect(app.query('#ref-graph-scroll [data-ref-seq="5"]')).toBeNull();

    // Select #4 (newest visible chained event) and verify Prev/Next never enters isolated #5
    app.click('#ref-graph-scroll [data-ref-seq="4"]');
    expect(app.state.selectedEventSeq).toBe(4);
    const prevBtn = app.queryAll("#event-detail-pane button").find((btn) => btn.textContent === I18N.en.btnPrev);
    const nextBtn = app.queryAll("#event-detail-pane button").find((btn) => btn.textContent === I18N.en.btnNext);
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);
    app.click(nextBtn);
    expect(app.state.selectedEventSeq).toBe(3);
    expect(app.state.hideIsolatedRefs).toBe(true);

    // Empty ref graph clears state.lastRefGraphLayout to null
    app.click('.tl-filter-btn[data-tl-filter="alerts"]');
    expect(app.state.lastRefGraphLayout).toBeNull();

    // copyEventText shows error toast when execCommand("copy") returns false
    app.byId("toast-region").replaceChildren();
    await copyEventText(snap.swarms[0].events[0]);
    expect(app.byId("toast-region").children.map((n) => n.className)).toEqual(["toast toast-err"]);

    // Hub-aware eventMatchesKindFilter("handoffs") with custom coordinator name
    app.state.timelineKindFilter = "handoffs";
    expect(eventMatchesKindFilter({ kind: "message", from: "lead", targets: ["builder"] }, "lead")).toBe(false);
    expect(eventMatchesKindFilter({ kind: "message", from: "builder", targets: ["reviewer"] }, "lead")).toBe(true);
  });

  test("F7: openInIde awaits pending /api/ides and /api/ides error marks IDEs not installed", async () => {
    let resolveIdes;
    const pendingResp = new Promise((resolve) => { resolveIdes = resolve; });
    app.setFetchHandler((url) => {
      if (url === "/api/ides") return pendingResp;
      return undefined;
    });

    app.state.idesLoaded = false;
    app.state.ide = null;
    app.state.detectedIdes = [];
    app.requests.length = 0;

    const idesPromise = fetchDetectedIdes();
    const openPromise = openInIde("/tmp/demo-repo/src/auth.ts", "10", null, "/tmp/demo-repo");

    // /api/open must not have fired yet and no error toast yet
    await Promise.resolve();
    expect(app.requests.filter((r) => r.url === "/api/open")).toEqual([]);

    resolveIdes({
      ok: true,
      status: 200,
      json: async () => ({
        defaultIde: "cursor",
        ides: [{ id: "cursor", label: "Cursor", installed: true, binaryPath: "/usr/local/bin/cursor", source: "path" }],
      }),
    });
    await idesPromise;
    await openPromise;
    expect(app.requests.filter((r) => r.url === "/api/open").length).toBe(1);

    // /api/ides error must NOT claim any IDE is installed
    app.setFetchHandler((url) => {
      if (url === "/api/ides") return Promise.reject(new Error("network down"));
      return undefined;
    });
    app.state.idesLoaded = false;
    await fetchDetectedIdes();
    expect(app.state.idesLoaded).toBe(true);
    expect(app.state.ide).toBeNull();
    expect(app.state.detectedIdes.every((item) => item.installed === false)).toBe(true);
  });

  test("F8: Guide modal restores focus to opener, inspector localizes edge kind in zh, focus-visible styles exist", () => {
    // Guide modal restores focus to opener button (not hardcoded #guide-btn)
    const opener = app.byId("wt-dirty-only");
    opener.focus();
    expect(app.document.activeElement).toBe(opener);
    app.click("#guide-btn");
    expect(app.state.guideOpen).toBe(true);
    expect(app.document.activeElement).toBe(app.byId("guide-close-btn"));
    app.click("#guide-close-btn");
    expect(app.state.guideOpen).toBe(false);
    expect(app.document.activeElement).toBe(opener);

    // Inspector renders localized event kind label in zh
    app.click('.lang-btn[data-lang="zh"]');
    app.click('.svg-edge-group[data-edge-id="builder->reviewer"]');
    expect(app.byId("inspector-strip").hidden).toBe(false);
    expect(app.query("#inspector-strip .ev-kind").textContent).toBe(I18N.zh.evKindMessage);

    // :focus-visible rules exist on .ide-select, .filter-input, .line-input
    expect(readUiFile("styles/header.css")).toContain(".ide-select:focus-visible");
    const gitCss = readUiFile("styles/git.css");
    expect(gitCss).toContain(".filter-input:focus-visible");
    expect(gitCss).toContain(".line-input:focus-visible");
  });
});
