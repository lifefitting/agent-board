import { FULLSCREEN_PANES } from "../core/constants.js";

// Pure fullscreen rules, kept free of DOM access so they can be unit-tested.
//
// `pane` is the single fullscreen pane id (or null); `viewMode` is the effective
// Swarm view ("graph" | "tree"; null before the first snapshot, where the tree
// fallback is on screen). The Swarm pane shares one pane id ("graph") across
// both views but fullscreens a different container in each, so every flag here is
// derived from the pair rather than from `pane` alone.
export function resolveFullscreenView(pane, viewMode) {
  const swarmActive = pane === "graph";
  const graphFocus = swarmActive && viewMode === "graph";
  return {
    graphFocus,
    treeFullscreen: swarmActive && !graphFocus,
    timeline: pane === "timeline",
    detail: pane === "detail",
    right: pane === "right",
    conflicts: pane === "conflicts",
    worktrees: pane === "worktrees",
    swarmButton: { active: swarmActive, labels: viewMode === "graph" ? "focus" : "pane" },
  };
}

// Returns the pane that a fullscreen request should land on, or `undefined` when the
// request must be ignored (the pane has nothing to show in the current state).
export function resolveFullscreenRequest(requested, { viewMode, hasSelectedEvent }) {
  const next = requested && FULLSCREEN_PANES.has(requested) ? requested : null;
  if (next === "detail" && !hasSelectedEvent) return undefined;
  if (next === "timeline" && viewMode === "tree") return undefined;
  return next;
}
