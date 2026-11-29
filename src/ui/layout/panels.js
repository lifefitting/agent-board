import { syncPanelToggle } from "../components/panel-toggle.js";
import { PANELS_STORAGE_KEY } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { getActiveRepoContext, isNonGitFilesMode, isPanelCollapsed } from "../core/selectors.js";
import { state } from "../core/state.js";
import { renderConflictRadar } from "../features/conflict-radar.js";
import { t } from "../i18n/index.js";
import { applyRightPaneWidthLayout, applyTimelineHeightLayout } from "./resize.js";

export function saveManualPanels() {
  try {
    window.localStorage.setItem(PANELS_STORAGE_KEY, JSON.stringify(state.manualPanelState));
  } catch (_err) {}
}

export function syncPanelStatesForSnapshot(snapshot) {
  const repoCtx = getActiveRepoContext(snapshot);
  const conflictCount = repoCtx.conflicts.length;

  if (conflictCount === 0) {
    state.closedDuringConflict.rightPane = false;
    state.closedDuringConflict.conflicts = false;
  } else if (state.prevConflictCount === 0) {
    if (!state.closedDuringConflict.rightPane && isPanelCollapsed("rightPane", snapshot)) {
      state.manualPanelState.rightPane = null;
    }
    if (!state.closedDuringConflict.conflicts && isPanelCollapsed("conflicts", snapshot)) {
      state.manualPanelState.conflicts = false;
    }
  }
  state.prevConflictCount = conflictCount;
}

export function applyPanelLayout(snapshot) {
  const graphCollapsed = isPanelCollapsed("graph", snapshot);
  const timelineCollapsed = isPanelCollapsed("timeline", snapshot);
  const worktreesCollapsed = isPanelCollapsed("worktrees", snapshot);
  const rightCollapsed = isPanelCollapsed("rightPane", snapshot);

  if (dom.graphSection) dom.graphSection.classList.toggle("is-collapsed", graphCollapsed);
  if (dom.treeView) dom.treeView.classList.toggle("is-collapsed", graphCollapsed);
  syncPanelToggle(dom.toggleGraphPanel, graphCollapsed);

  if (dom.timelineSection) dom.timelineSection.classList.toggle("is-collapsed", timelineCollapsed);
  syncPanelToggle(dom.toggleTimelinePanel, timelineCollapsed);

  applyTimelineHeightLayout(graphCollapsed, timelineCollapsed);

  if (dom.worktreeSection) dom.worktreeSection.classList.toggle("is-collapsed", worktreesCollapsed);
  syncPanelToggle(dom.toggleWorktreesPanel, worktreesCollapsed);

  const repoCtx = getActiveRepoContext(snapshot);
  const nonGitMode = isNonGitFilesMode(repoCtx);
  const worktrees = repoCtx.worktrees;
  const conflicts = repoCtx.conflicts;
  const dirtyCount = worktrees.filter((w) => w && w.isDirty).length;

  if (dom.workspace) dom.workspace.classList.toggle("is-right-collapsed", rightCollapsed);
  applyRightPaneWidthLayout(rightCollapsed);
  if (dom.rightPane) {
    dom.rightPane.classList.toggle("is-collapsed", rightCollapsed);
    dom.rightPane.classList.toggle("has-conflicts", conflicts.length > 0);
  }
  if (dom.rightPaneTitle) {
    dom.rightPaneTitle.textContent = nonGitMode ? t("workspaceFilesPaneTitle") : t("gitAndConflicts");
  }
  if (dom.toggleRightPane) dom.toggleRightPane.setAttribute("aria-expanded", rightCollapsed ? "false" : "true");
  if (dom.railExpandBtn) dom.railExpandBtn.setAttribute("aria-expanded", rightCollapsed ? "false" : "true");
  if (dom.railStatusDot) {
    dom.railStatusDot.className = `rail-dot${conflicts.length > 0 ? " has-conflicts" : (nonGitMode ? " is-files" : (dirtyCount > 0 ? " is-dirty" : ""))}`;
  }

  const railSummary = nonGitMode
    ? t("railFiles", { n: repoCtx.recentFiles.length })
    : (conflicts.length > 0
      ? t(conflicts.length === 1 ? "railDirtyConflict" : "railDirtyConflicts", { dirty: dirtyCount, conflicts: conflicts.length })
      : t("railDirty", { dirty: dirtyCount }));
  if (dom.railStatusLabel) dom.railStatusLabel.textContent = railSummary;

  const pillSummary = nonGitMode
    ? t(repoCtx.recentFiles.length === 1 ? "pillFilesSingle" : "pillFiles", { n: repoCtx.recentFiles.length })
    : (conflicts.length > 0
      ? t(conflicts.length === 1 ? "pillDirtyConflict" : "pillDirtyConflicts", { dirty: dirtyCount, conflicts: conflicts.length })
      : t("pillDirty", { dirty: dirtyCount }));
  if (dom.rightPaneSummaryPill) dom.rightPaneSummaryPill.textContent = pillSummary;
}

export function togglePanel(panelKey) {
  const curCollapsed = isPanelCollapsed(panelKey, state.snapshot);
  const nextCollapsed = !curCollapsed;
  state.manualPanelState[panelKey] = nextCollapsed;

  if (panelKey === "rightPane" && !nextCollapsed && state.manualPanelState.worktrees === null) {
    state.manualPanelState.worktrees = false;
  }

  const repoCtx = getActiveRepoContext(state.snapshot);
  if (repoCtx.conflicts.length > 0 && (panelKey === "rightPane" || panelKey === "conflicts")) {
    state.closedDuringConflict[panelKey] = nextCollapsed;
  }

  saveManualPanels();
  if (state.snapshot) {
    applyPanelLayout(state.snapshot);
    if (panelKey === "conflicts") renderConflictRadar(state.snapshot);
  } else {
    applyPanelLayout(null);
  }
}
