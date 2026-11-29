import { describe, expect, test } from "bun:test";

import { FULLSCREEN_PANES } from "../../src/ui/core/constants.js";
import { resolveFullscreenRequest, resolveFullscreenView } from "../../src/ui/layout/fullscreen-model.js";

describe("resolveFullscreenView", () => {
  test("nothing is fullscreen without a pane", () => {
    for (const viewMode of ["graph", "tree"]) {
      const view = resolveFullscreenView(null, viewMode);
      const { swarmButton, ...flags } = view;
      expect(Object.values(flags)).toEqual(Object.values(flags).map(() => false));
      expect(swarmButton.active).toBe(false);
    }
  });

  test("the Swarm pane id maps to graph focus or tree fullscreen by view mode", () => {
    expect(resolveFullscreenView("graph", "graph")).toMatchObject({ graphFocus: true, treeFullscreen: false });
    expect(resolveFullscreenView("graph", "tree")).toMatchObject({ graphFocus: false, treeFullscreen: true });
  });

  test("the Swarm button is active in both modes and only its wording differs", () => {
    expect(resolveFullscreenView("graph", "graph").swarmButton).toEqual({ active: true, labels: "focus" });
    expect(resolveFullscreenView("graph", "tree").swarmButton).toEqual({ active: true, labels: "pane" });
    expect(resolveFullscreenView(null, "graph").swarmButton).toEqual({ active: false, labels: "focus" });
    expect(resolveFullscreenView("worktrees", "tree").swarmButton).toEqual({ active: false, labels: "pane" });
  });

  test("exactly one target is active for every pane and view mode", () => {
    for (const pane of FULLSCREEN_PANES) {
      for (const viewMode of ["graph", "tree"]) {
        const { swarmButton: _button, ...flags } = resolveFullscreenView(pane, viewMode);
        expect(Object.values(flags).filter(Boolean).length).toBe(1);
      }
    }
  });
});

describe("resolveFullscreenRequest", () => {
  const graph = { viewMode: "graph", hasSelectedEvent: true };

  test("accepts every known pane and null", () => {
    for (const pane of FULLSCREEN_PANES) expect(resolveFullscreenRequest(pane, graph)).toBe(pane);
    expect(resolveFullscreenRequest(null, graph)).toBeNull();
  });

  test("treats unknown ids as a request to leave fullscreen", () => {
    expect(resolveFullscreenRequest("nope", graph)).toBeNull();
    expect(resolveFullscreenRequest(undefined, graph)).toBeNull();
  });

  test("refuses the detail pane when no event is selected", () => {
    expect(resolveFullscreenRequest("detail", { viewMode: "graph", hasSelectedEvent: false })).toBeUndefined();
  });

  test("refuses the timeline in tree mode, where it is not on screen", () => {
    expect(resolveFullscreenRequest("timeline", { viewMode: "tree", hasSelectedEvent: false })).toBeUndefined();
    expect(resolveFullscreenRequest("timeline", { viewMode: "graph", hasSelectedEvent: false })).toBe("timeline");
  });

  test("always allows the Swarm pane, in either mode", () => {
    expect(resolveFullscreenRequest("graph", { viewMode: "tree", hasSelectedEvent: false })).toBe("graph");
    expect(resolveFullscreenRequest("graph", { viewMode: "graph", hasSelectedEvent: false })).toBe("graph");
  });
});
