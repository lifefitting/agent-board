// Boots the real frontend (`src/ui/main.js`) against the fake DOM.
//
// ES modules are evaluated once per process and `src/ui/core/dom.js` captures its
// element references at import time, so there is exactly one app instance, shared
// by every UI test file. Tests bring it back to a known state with `resetApp()`.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { cascadedValue, isRendered, parseStylesheets } from "./css.js";
import { createFakeDom, FakeEventSource, keydown } from "./fake-dom.js";
import { makeBoardSnapshot } from "../../fixtures/board-snapshot.ts";

export const UI_ROOT = fileURLToPath(new URL("../../../src/ui/", import.meta.url));

export function readUiFile(relativePath) {
  return readFileSync(`${UI_ROOT}${relativePath}`, "utf8");
}

const DETECTED_IDES = {
  defaultIde: "cursor",
  ides: [
    { id: "cursor", label: "Cursor", installed: true, binaryPath: "/usr/local/bin/cursor", source: "path" },
    { id: "vscode", label: "VS Code", installed: false, binaryPath: null, source: null },
  ],
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function installGlobals(globals, requests, getCustomFetch) {
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  // Same-origin API calls are answered here; anything absolute still reaches the
  // real fetch, which the server tests in this process depend on.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (typeof input !== "string" || !input.startsWith("/")) return realFetch(input, init);
    requests.push({ url: input, method: init?.method ?? "GET", body: init?.body ?? null });
    const custom = getCustomFetch();
    if (custom) {
      const handled = custom(input, init);
      if (handled !== undefined) return handled;
    }
    if (input === "/api/ides") return Promise.resolve(jsonResponse(200, DETECTED_IDES));
    if (input === "/api/open") return Promise.resolve(jsonResponse(200, { ok: true }));
    // No HTTP snapshot: tests feed snapshots through the SSE stream instead.
    return Promise.resolve(jsonResponse(503, { error: "unavailable" }));
  };
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

let appPromise = null;

/** Returns the shared app instance, booting it on first use. */
export function bootApp() {
  appPromise ??= (async () => {
    const indexHtml = readUiFile("index.html");
    const { window, document, globals } = createFakeDom(indexHtml);
    const requests = [];
    let customFetch = null;
    installGlobals(globals, requests, () => customFetch);

    const stylesheets = [...indexHtml.matchAll(/<link rel="stylesheet" href="\/ui\/([^"]+)"/g)].map((m) => m[1]);
    const rules = parseStylesheets(stylesheets.map(readUiFile));

    await import("../../../src/ui/main.js");
    const { state } = await import("../../../src/ui/core/state.js");
    const { setFullscreenPane } = await import("../../../src/ui/layout/fullscreen.js");
    const { applyDetectedIdes } = await import("../../../src/ui/features/ide.js");
    await flush();

    const byId = (id) => {
      const node = document.getElementById(id);
      if (!node) throw new Error(`No element with id "${id}"`);
      return node;
    };
    const app = {
      window,
      document,
      state,
      requests,
      stylesheets,
      byId,
      query: (selector) => document.querySelector(selector),
      queryAll: (selector) => document.querySelectorAll(selector),
      setFetchHandler(fn) {
        customFetch = typeof fn === "function" ? fn : null;
      },
      click(target) {
        const node = typeof target === "string" ? document.querySelector(target) : target;
        if (!node) throw new Error(`Nothing to click for ${target}`);
        node.click();
        return node;
      },
      press: (key, init) => keydown(document, key, init),
      /** Would a browser paint this element, per the real stylesheets? */
      isRendered: (target) => isRendered(typeof target === "string" ? document.querySelector(target) : target, rules),
      displayOf: (target) => cascadedValue(typeof target === "string" ? document.querySelector(target) : target, "display", rules),
      /** Delivers a snapshot the way the server does: over the open SSE stream. */
      pushSnapshot(snapshot) {
        const stream = FakeEventSource.instances[FakeEventSource.instances.length - 1];
        if (stream.readyState === FakeEventSource.CONNECTING) stream.open();
        stream.emit("snapshot", snapshot);
        return snapshot;
      },
      /** Back to a freshly loaded board showing `snapshot` (default: one swarm). */
      reset(snapshot = makeBoardSnapshot()) {
        customFetch = null;
        if (state.guideOpen) keydown(document, "Escape");
        if (state.lang !== "en") document.querySelector('.lang-btn[data-lang="en"]').click();
        setFullscreenPane(null);
        if (state.reconnectTimer) {
          window.clearTimeout(state.reconnectTimer);
          state.reconnectTimer = null;
        }
        Object.assign(state, {
          viewModeOverride: null,
          agentScope: "all",
          selectedSwarmId: null,
          selectedNodeName: null,
          selectedEdgeId: null,
          selectedEventSeq: null,
          timelineKindFilter: "all",
          timelineViewMode: "list",
          timelineOrder: "desc",
          filterQuery: "",
          dirtyOnly: false,
          hideIsolatedRefs: true,
          showPeerFlow: true,
          showCoordEdges: false,
          showMonitorEdges: false,
          manualPanelState: { graph: null, timeline: null, conflicts: null, worktrees: null, rightPane: null },
          timelineHeightPx: null,
          rightPaneWidthPx: null,
          graphZoom: 1,
          refGraphZoom: 1,
          lastRefGraphLayout: { width: 0, height: 0 },
          healthBannerExpanded: true,
          prevConflictCount: 0,
          closedDuringConflict: { rightPane: false, conflicts: false },
        });
        state.collapsedAgentIds.clear();
        state.worktreeExpandOverrides.clear();
        state.fileLineValues.clear();
        const worktreeFilter = document.getElementById("worktree-filter");
        if (worktreeFilter) worktreeFilter.value = "";
        const wtDirtyOnly = document.getElementById("wt-dirty-only");
        if (wtDirtyOnly) wtDirtyOnly.setAttribute("aria-pressed", "false");
        const worktreeList = document.getElementById("worktree-list");
        if (worktreeList) worktreeList.scrollTop = 0;
        const timelineList = document.getElementById("timeline-list");
        if (timelineList) timelineList.scrollTop = 0;
        const guideBody = document.getElementById("guide-body");
        if (guideBody) guideBody.scrollTop = 0;
        const toastRegion = document.getElementById("toast-region");
        if (toastRegion) toastRegion.replaceChildren();
        document.body.classList.remove("is-resizing-right-pane", "is-resizing-timeline");
        const workspace = document.getElementById("workspace");
        if (workspace) workspace.classList.remove("is-resizing-horizontal");
        window.localStorage.clear();
        applyDetectedIdes(DETECTED_IDES);
        document.body.focus();
        return app.pushSnapshot(snapshot);
      },
    };
    return app;
  })();
  return appPromise;
}
