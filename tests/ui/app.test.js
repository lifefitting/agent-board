// Boots the real frontend on the fake DOM and drives it the way a user would:
// snapshots arrive over SSE, everything else is clicks and key presses.

import { beforeEach, describe, expect, test } from "bun:test";

import { bootApp } from "./helpers/app.js";
import { FakeEventSource } from "./helpers/fake-dom.js";
import { makeBoardSnapshot } from "../fixtures/board-snapshot.ts";

const app = await bootApp();
const { dom } = await import("../../src/ui/core/dom.js");
const { I18N } = await import("../../src/ui/i18n/messages.js");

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
    expect(app.query('#timeline-list [data-event-seq="2"]').getAttribute("aria-selected")).toBe("true");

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
});
