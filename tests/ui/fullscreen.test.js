// Regression tests for the fullscreen / collapse interplay.
//
// The bug this guards against: the Workflow Graph kept its fullscreen entry inside
// the collapsible pane body, so collapsing the pane removed the only way into
// fullscreen, while the Agent Tree had its own button in the header. Both modes now
// share one header button, and these tests pin that down against the real CSS.

import { beforeEach, describe, expect, test } from "bun:test";

import { bootApp } from "./helpers/app.js";
import { makeBoardSnapshot } from "../fixtures/board-snapshot.ts";

const app = await bootApp();

const swarmButton = () => app.byId("toggle-swarm-fullscreen");
const hasClass = (id, name) => app.byId(id).classList.contains(name);
const setViewMode = (mode) => app.click(`.view-btn[data-view-mode="${mode}"]`);

beforeEach(() => {
  app.reset();
});

describe("Swarm pane fullscreen entry", () => {
  test("is a single header button outside every collapsible body", () => {
    const button = swarmButton();
    expect(button.closest(".swarm-pane")).toBe(app.byId("swarm-pane"));
    expect(button.closest("#workflow-view")).toBeNull();
    expect(button.closest("#tree-view")).toBeNull();
    // No second, mode-specific entry hiding in a toolbar.
    const bodyButtons = [...app.queryAll("#graph-section button"), ...app.queryAll("#tree-view button")];
    expect(bodyButtons.length).toBeGreaterThan(0);
    expect(bodyButtons.filter((node) => /fullscreen/i.test(node.id)).map((node) => node.id)).toEqual([]);
  });

  for (const mode of ["graph", "tree"]) {
    test(`stays reachable in ${mode} mode when the pane is collapsed`, () => {
      setViewMode(mode);
      expect(app.isRendered(swarmButton())).toBe(true);

      app.click("#toggle-graph-panel");
      expect(app.byId("toggle-graph-panel").getAttribute("aria-expanded")).toBe("false");
      // The body really is gone, so the header button is the only way in.
      expect(app.isRendered(mode === "graph" ? ".graph-toolbar" : ".sidebar-body")).toBe(false);
      expect(app.isRendered(swarmButton())).toBe(true);
    });

    test(`opens ${mode} fullscreen from a collapsed pane and shows its content`, () => {
      setViewMode(mode);
      app.click("#toggle-graph-panel");
      app.click(swarmButton());

      expect(app.state.fullscreenPane).toBe("graph");
      expect(hasClass("workflow-view", "is-fullscreen")).toBe(mode === "graph");
      expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(mode === "tree");
      expect(app.isRendered(mode === "graph" ? "#graph-canvas-scroll" : ".sidebar-body")).toBe(true);
    });
  }

  test("labels itself for the active view mode", () => {
    expect(swarmButton().textContent).toBe("Focus");
    setViewMode("tree");
    expect(swarmButton().textContent).toBe("Fullscreen");
    setViewMode("graph");
    expect(swarmButton().textContent).toBe("Focus");
  });

  test("works on the agent-tree fallback when there is no swarm", () => {
    app.reset(makeBoardSnapshot({ swarms: 0 }));
    expect(app.isRendered(swarmButton())).toBe(true);
    expect(swarmButton().textContent).toBe("Fullscreen");

    app.click(swarmButton());
    expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(true);
    expect(swarmButton().getAttribute("aria-pressed")).toBe("true");
  });
});

describe("switching view mode while fullscreen", () => {
  test("tree fullscreen becomes graph focus and can still be exited", () => {
    setViewMode("tree");
    app.click(swarmButton());
    expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(true);

    setViewMode("graph");
    expect(app.state.fullscreenPane).toBe("graph");
    expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(false);
    expect(hasClass("workflow-view", "is-fullscreen")).toBe(true);
    expect(app.isRendered("#exit-canvas-fullscreen")).toBe(true);

    app.click("#exit-canvas-fullscreen");
    expect(app.state.fullscreenPane).toBeNull();
    expect(hasClass("workflow-view", "is-fullscreen")).toBe(false);
  });

  test("graph focus becomes tree fullscreen with a visible exit button", () => {
    app.click(swarmButton());
    expect(hasClass("workflow-view", "is-fullscreen")).toBe(true);

    setViewMode("tree");
    expect(hasClass("workflow-view", "is-fullscreen")).toBe(false);
    expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(true);
    expect(app.isRendered(swarmButton())).toBe(true);
    expect(swarmButton().getAttribute("aria-pressed")).toBe("true");
    expect(swarmButton().textContent).toBe("Exit FullscreenEsc");

    app.click(swarmButton());
    expect(app.state.fullscreenPane).toBeNull();
  });

  test("a swarm disappearing mid-focus falls back to tree fullscreen, not a dead end", () => {
    app.click(swarmButton());
    app.pushSnapshot(makeBoardSnapshot({ swarms: 0 }));

    expect(hasClass("workflow-view", "is-fullscreen")).toBe(false);
    expect(hasClass("swarm-pane", "is-tree-fullscreen")).toBe(true);
    expect(app.isRendered(swarmButton())).toBe(true);
  });
});

// One table for every pane: how to get in, what marks it, and where the way out is.
const PANES = [
  { pane: "graph", enter: "#toggle-swarm-fullscreen", exit: "#exit-canvas-fullscreen", host: "#workflow-view", marker: "is-fullscreen" },
  { pane: "timeline", enter: "#toggle-timeline-fullscreen", exit: "#toggle-timeline-fullscreen", host: "#timeline-section", marker: "is-fullscreen" },
  { pane: "right", enter: "#toggle-right-pane-fullscreen", exit: "#toggle-right-pane-fullscreen", host: "#right-pane", marker: "is-fullscreen" },
  { pane: "worktrees", enter: "#toggle-worktrees-fullscreen", exit: "#toggle-worktrees-fullscreen", host: "#worktree-section", marker: "is-fullscreen" },
  { pane: "conflicts", enter: "#toggle-conflicts-fullscreen", exit: "#toggle-conflicts-fullscreen", host: "#conflict-radar-slot", marker: "is-fullscreen" },
  { pane: "detail", enter: "#toggle-detail-fullscreen", exit: "#toggle-detail-fullscreen", host: "#event-detail-pane", marker: "is-fullscreen" },
];

describe("every fullscreen pane", () => {
  beforeEach(() => {
    app.reset(makeBoardSnapshot({ withConflict: true }));
    // The detail pane only exists once an event is selected.
    app.click("#timeline-list > *");
  });

  for (const { pane, enter, exit, host, marker } of PANES) {
    test(`${pane}: entry is visible, exit is visible, Esc leaves`, () => {
      expect(app.isRendered(enter)).toBe(true);
      expect(app.query(enter).getAttribute("aria-pressed")).toBe("false");

      app.click(enter);
      expect(app.state.fullscreenPane).toBe(pane);
      expect(app.query(host).classList.contains(marker)).toBe(true);
      expect(app.isRendered(exit)).toBe(true);
      expect(app.query(enter).getAttribute("aria-pressed")).toBe("true");

      const escape = app.press("Escape");
      expect(escape.defaultPrevented).toBe(true);
      expect(app.state.fullscreenPane).toBeNull();
      expect(app.query(host).classList.contains(marker)).toBe(false);
      expect(app.query(enter).getAttribute("aria-pressed")).toBe("false");
    });

    test(`${pane}: the exit button toggles it back off`, () => {
      app.click(enter);
      app.click(exit);
      expect(app.state.fullscreenPane).toBeNull();
    });
  }

  test("only one pane is fullscreen at a time", () => {
    app.click("#toggle-worktrees-fullscreen");
    app.click("#toggle-swarm-fullscreen");

    expect(app.state.fullscreenPane).toBe("graph");
    expect(hasClass("worktree-section", "is-fullscreen")).toBe(false);
    expect(app.queryAll(".is-fullscreen").map((node) => node.id)).toEqual(["workflow-view"]);
  });

  for (const [panel, toggle, pane, content] of [
    ["timeline", "#toggle-timeline-panel", "#toggle-timeline-fullscreen", ".timeline-body"],
    ["worktrees", "#toggle-worktrees-panel", "#toggle-worktrees-fullscreen", "#worktree-list"],
  ]) {
    test(`${panel}: fullscreen shows the content of a collapsed panel`, () => {
      app.click(toggle);
      expect(app.isRendered(content)).toBe(false);
      expect(app.isRendered(pane)).toBe(true);

      app.click(pane);
      expect(app.isRendered(content)).toBe(true);
    });
  }
});

describe("keyboard", () => {
  test("F toggles Swarm fullscreen, but not while typing in the filter", () => {
    app.press("f");
    expect(app.state.fullscreenPane).toBe("graph");
    app.press("f");
    expect(app.state.fullscreenPane).toBeNull();

    app.byId("worktree-filter").focus();
    app.press("f");
    expect(app.state.fullscreenPane).toBeNull();
  });

  test("timeline fullscreen is refused in tree mode, where the timeline is hidden", () => {
    setViewMode("tree");
    expect(app.isRendered("#toggle-timeline-fullscreen")).toBe(false);
    app.byId("toggle-timeline-fullscreen").click();
    expect(app.state.fullscreenPane).toBeNull();
  });
});
