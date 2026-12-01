import { FULLSCREEN_LABELS, renderFullscreenToggleButton } from "../components/fullscreen-button.js";
import { dom } from "../core/dom.js";
import { getEffectiveViewMode } from "../core/selectors.js";
import { state } from "../core/state.js";
import { renderConflictRadar } from "../features/conflict-radar.js";
import { renderSwarmPane } from "../features/swarm-pane.js";
import { resolveFullscreenRequest, resolveFullscreenView } from "./fullscreen-model.js";
import { applyPanelLayout } from "./panels.js";
import { applyRefSvgZoomDimensions, applySvgZoomDimensions, syncRefZoomUI, syncZoomUI } from "./zoom.js";

// The Swarm pane header owns the single fullscreen entry for both view modes, so it
// stays reachable when the pane body (and with it the graph toolbar) is collapsed.
export function syncSwarmFullscreenButton(mode) {
  const { swarmButton } = resolveFullscreenView(state.fullscreenPane, mode);
  renderFullscreenToggleButton(dom.toggleSwarmFullscreen, swarmButton.active, FULLSCREEN_LABELS[swarmButton.labels]);
}

export function syncAllFullscreenUI() {
  const mode = state.snapshot ? getEffectiveViewMode(state.snapshot) : "tree";
  const view = resolveFullscreenView(state.fullscreenPane, mode);
  const isGraphModeFs = view.graphFocus;
  const isTreeModeFs = view.treeFullscreen;
  const isTimelineFs = view.timeline;
  const isDetailFs = view.detail;
  const isRightFs = view.right;
  const isConflictsFs = view.conflicts;
  const isWorktreesFs = view.worktrees;

  state.canvasFullscreen = isGraphModeFs;
  state.timelineFullscreen = isTimelineFs;

  if (dom.workflowView) dom.workflowView.classList.toggle("is-fullscreen", isGraphModeFs);
  if (dom.swarmPane) dom.swarmPane.classList.toggle("is-tree-fullscreen", isTreeModeFs);
  if (dom.timelineSection) {
    dom.timelineSection.classList.toggle("is-fullscreen", isTimelineFs);
    dom.timelineSection.classList.toggle("has-fullscreen-child", isDetailFs);
  }
  if (dom.eventDetailPane) dom.eventDetailPane.classList.toggle("is-fullscreen", isDetailFs);
  if (dom.rightPane) {
    dom.rightPane.classList.toggle("is-fullscreen", isRightFs);
    dom.rightPane.classList.toggle("has-fullscreen-child", isConflictsFs || isWorktreesFs);
  }
  if (dom.conflictRadarSlot) dom.conflictRadarSlot.classList.toggle("is-fullscreen", isConflictsFs);
  if (dom.worktreeSection) dom.worktreeSection.classList.toggle("is-fullscreen", isWorktreesFs);

  syncSwarmFullscreenButton(mode);
  renderFullscreenToggleButton(dom.toggleTimelineFullscreen, isTimelineFs, FULLSCREEN_LABELS.timeline);
  renderFullscreenToggleButton(dom.toggleRightPaneFullscreen, isRightFs);
  renderFullscreenToggleButton(dom.toggleWorktreesFullscreen, isWorktreesFs);
  // These two live in headers that are rebuilt on every render, so look them up fresh.
  renderFullscreenToggleButton(document.getElementById("toggle-detail-fullscreen"), isDetailFs);
  renderFullscreenToggleButton(document.getElementById("toggle-conflicts-fullscreen"), isConflictsFs);

  if (dom.refZoomControls) {
    dom.refZoomControls.hidden = !(isTimelineFs && state.timelineViewMode === "refs");
  }
  if (dom.timelineSwarmChip) {
    dom.timelineSwarmChip.hidden = !isTimelineFs || !dom.timelineSwarmChip.textContent;
  }
  syncZoomUI();
  applySvgZoomDimensions();
  syncRefZoomUI();
  applyRefSvgZoomDimensions();
}

export function setFullscreenPane(paneId, opts = {}) {
  const skipRender = Boolean(opts && opts.skipRender);
  const next = resolveFullscreenRequest(paneId, {
    viewMode: state.snapshot ? getEffectiveViewMode(state.snapshot) : null,
    hasSelectedEvent: state.selectedEventSeq !== null,
  });
  if (next === undefined || state.fullscreenPane === next) return;

  const prev = state.fullscreenPane;
  state.fullscreenPane = next;
  if (next !== "graph") state.graphZoom = 1;
  if (next !== "timeline") state.refGraphZoom = 1;

  syncAllFullscreenUI();
  applyPanelLayout(state.snapshot);
  if (!skipRender && state.snapshot) {
    if (prev === "timeline" || next === "timeline" || prev === "detail" || next === "detail") {
      renderSwarmPane(state.snapshot);
    }
    if (prev === "conflicts" || next === "conflicts") {
      renderConflictRadar(state.snapshot);
    }
  }
}

export function toggleFullscreenPane(paneId) {
  setFullscreenPane(state.fullscreenPane === paneId ? null : paneId);
}
