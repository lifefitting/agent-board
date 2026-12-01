import { saveLang } from "./language.js";
import { connectSse } from "./live.js";
import { MIN_RIGHT_PANE_WIDTH_PX, MIN_TIMELINE_HEIGHT_PX } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { normalizeFsPath } from "../core/format.js";
import { collectParentAgentIds, getActiveRepoContext, isPanelCollapsed } from "../core/selectors.js";
import { state } from "../core/state.js";
import { saveRightPaneWidth, saveTimelineHeight } from "../core/storage.js";
import { renderAgentTree } from "../features/agent-tree.js";
import { closeGuideModal, openGuideModal } from "../features/guide.js";
import { setConnState } from "../features/header.js";
import { clearGraphSelection, renderSwarmPane, setAgentScope } from "../features/swarm-pane.js";
import { closeEventDetail } from "../features/timeline.js";
import { renderWorktrees } from "../features/worktrees.js";
import { setFullscreenPane, toggleFullscreenPane } from "../layout/fullscreen.js";
import { applyPanelLayout, togglePanel } from "../layout/panels.js";
import { applyRightPaneWidthLayout, applyTimelineHeightLayout, clampRightPaneWidth, clampTimelineHeight } from "../layout/resize.js";
import { fitGraphZoom, fitRefGraphZoom, setGraphZoom, setRefGraphZoom } from "../layout/zoom.js";

export function bindControls() {
  for (const btn of dom.langButtons) {
    btn.addEventListener("click", () => {
      const lang = btn.getAttribute("data-lang");
      if (lang) saveLang(lang);
    });
  }

  for (const btn of dom.viewButtons) {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-view-mode");
      if (mode !== "graph" && mode !== "tree") return;
      state.viewModeOverride = mode;
      if (state.snapshot) {
        renderSwarmPane(state.snapshot);
        renderWorktrees(state.snapshot);
      }
    });
  }

  for (const btn of dom.scopeButtons) {
    btn.addEventListener("click", () => {
      const scope = btn.getAttribute("data-agent-scope");
      if (scope) setAgentScope(scope);
    });
  }

  dom.graphPeerFlow.addEventListener("click", () => {
    state.showPeerFlow = !state.showPeerFlow;
    if (state.snapshot) renderSwarmPane(state.snapshot);
  });

  dom.graphShowCoord.addEventListener("click", () => {
    state.showCoordEdges = !state.showCoordEdges;
    if (state.snapshot) renderSwarmPane(state.snapshot);
  });

  dom.graphShowMonitor.addEventListener("click", () => {
    state.showMonitorEdges = !state.showMonitorEdges;
    if (state.snapshot) renderSwarmPane(state.snapshot);
  });

  dom.graphResetFocus.addEventListener("click", () => clearGraphSelection());
  dom.timelineActiveFilterClear.addEventListener("click", () => clearGraphSelection());

  if (dom.toggleSwarmFullscreen) {
    dom.toggleSwarmFullscreen.addEventListener("click", () => toggleFullscreenPane("graph"));
  }
  if (dom.exitCanvasFullscreen) {
    dom.exitCanvasFullscreen.addEventListener("click", () => setFullscreenPane(null));
  }
  if (dom.toggleRightPaneFullscreen) {
    dom.toggleRightPaneFullscreen.addEventListener("click", () => toggleFullscreenPane("right"));
  }
  if (dom.toggleWorktreesFullscreen) {
    dom.toggleWorktreesFullscreen.addEventListener("click", () => toggleFullscreenPane("worktrees"));
  }
  if (dom.zoomOutBtn) dom.zoomOutBtn.addEventListener("click", () => setGraphZoom(state.graphZoom - 0.15));
  if (dom.zoomResetBtn) dom.zoomResetBtn.addEventListener("click", () => setGraphZoom(1));
  if (dom.zoomInBtn) dom.zoomInBtn.addEventListener("click", () => setGraphZoom(state.graphZoom + 0.15));
  if (dom.zoomFitBtn) dom.zoomFitBtn.addEventListener("click", () => fitGraphZoom());

  // Horizontal drag-resize right pane (mouse & pointer unified + double-click reset)
  if (dom.rightPaneResizer) {
    let hDragActive = false;
    let hDragStartX = 0;
    let hDragStartWidth = 440;

    function onRightResizeMove(evt) {
      if (!hDragActive) return;
      const x = typeof evt.clientX === "number" ? evt.clientX : hDragStartX;
      const nextW = clampRightPaneWidth(hDragStartWidth + (hDragStartX - x));
      state.rightPaneWidthPx = nextW;
      applyRightPaneWidthLayout(isPanelCollapsed("rightPane", state.snapshot));
    }

    function onRightResizeEnd() {
      if (!hDragActive) return;
      hDragActive = false;
      dom.rightPaneResizer.classList.remove("is-dragging");
      if (dom.workspace) dom.workspace.classList.remove("is-resizing-horizontal");
      if (document.body && document.body.classList) document.body.classList.remove("is-resizing-right-pane");
      saveRightPaneWidth(state.rightPaneWidthPx);
    }

    function onRightResizeStart(evt) {
      if (hDragActive) return;
      if (typeof evt.button === "number" && evt.button !== 0) return;
      if (evt.preventDefault) evt.preventDefault();
      hDragActive = true;
      hDragStartX = typeof evt.clientX === "number" ? evt.clientX : 0;
      const measured = (dom.rightPane && dom.rightPane.getBoundingClientRect)
        ? dom.rightPane.getBoundingClientRect().width
        : (dom.rightPane && dom.rightPane.clientWidth) || 0;
      hDragStartWidth = state.rightPaneWidthPx !== null
        ? state.rightPaneWidthPx
        : (measured >= MIN_RIGHT_PANE_WIDTH_PX ? Math.round(measured) : 440);
      dom.rightPaneResizer.classList.add("is-dragging");
      if (dom.workspace) dom.workspace.classList.add("is-resizing-horizontal");
      if (document.body && document.body.classList) document.body.classList.add("is-resizing-right-pane");
    }

    const usePointer = typeof window.PointerEvent === "function";
    if (usePointer) {
      dom.rightPaneResizer.addEventListener("pointerdown", onRightResizeStart);
      window.addEventListener("pointermove", onRightResizeMove);
      window.addEventListener("pointerup", onRightResizeEnd);
      window.addEventListener("pointercancel", onRightResizeEnd);
    } else {
      dom.rightPaneResizer.addEventListener("mousedown", onRightResizeStart);
      window.addEventListener("mousemove", onRightResizeMove);
      window.addEventListener("mouseup", onRightResizeEnd);
    }
    window.addEventListener("blur", onRightResizeEnd);

    dom.rightPaneResizer.addEventListener("dblclick", () => {
      state.rightPaneWidthPx = null;
      saveRightPaneWidth(null);
      applyPanelLayout(state.snapshot);
    });
  }

  // Drag-resize bottom timeline panel (mouse & pointer unified + double-click reset)
  if (dom.timelineResizer) {
    let dragActive = false;
    let dragStartY = 0;
    let dragStartHeight = 240;

    function onResizeMove(evt) {
      if (!dragActive) return;
      const y = typeof evt.clientY === "number" ? evt.clientY : dragStartY;
      const nextH = clampTimelineHeight(dragStartHeight + (dragStartY - y));
      state.timelineHeightPx = nextH;
      applyTimelineHeightLayout(
        isPanelCollapsed("graph", state.snapshot),
        isPanelCollapsed("timeline", state.snapshot)
      );
    }

    function onResizeEnd() {
      if (!dragActive) return;
      dragActive = false;
      dom.timelineResizer.classList.remove("is-dragging");
      if (document.body && document.body.classList) document.body.classList.remove("is-resizing-timeline");
      saveTimelineHeight(state.timelineHeightPx);
    }

    function onResizeStart(evt) {
      if (dragActive) return;
      if (typeof evt.button === "number" && evt.button !== 0) return;
      if (evt.preventDefault) evt.preventDefault();
      dragActive = true;
      dragStartY = typeof evt.clientY === "number" ? evt.clientY : 0;
      const measured = (dom.timelineSection && dom.timelineSection.getBoundingClientRect)
        ? dom.timelineSection.getBoundingClientRect().height
        : (dom.timelineSection && dom.timelineSection.clientHeight) || 0;
      dragStartHeight = state.timelineHeightPx !== null
        ? state.timelineHeightPx
        : (measured >= MIN_TIMELINE_HEIGHT_PX ? Math.round(measured) : 240);
      dom.timelineResizer.classList.add("is-dragging");
      if (document.body && document.body.classList) document.body.classList.add("is-resizing-timeline");
    }

    const usePointer = typeof window.PointerEvent === "function";
    if (usePointer) {
      dom.timelineResizer.addEventListener("pointerdown", onResizeStart);
      window.addEventListener("pointermove", onResizeMove);
      window.addEventListener("pointerup", onResizeEnd);
      window.addEventListener("pointercancel", onResizeEnd);
    } else {
      dom.timelineResizer.addEventListener("mousedown", onResizeStart);
      window.addEventListener("mousemove", onResizeMove);
      window.addEventListener("mouseup", onResizeEnd);
    }
    window.addEventListener("blur", onResizeEnd);

    dom.timelineResizer.addEventListener("dblclick", () => {
      state.timelineHeightPx = null;
      saveTimelineHeight(null);
      applyPanelLayout(state.snapshot);
    });
  }

  for (const btn of dom.tlFilterButtons) {
    btn.addEventListener("click", () => {
      const f = btn.getAttribute("data-tl-filter");
      if (f !== "all" && f !== "handoffs" && f !== "alerts") return;
      state.timelineKindFilter = f;
      if (state.snapshot) renderSwarmPane(state.snapshot);
    });
  }

  for (const btn of dom.tlViewButtons) {
    btn.addEventListener("click", () => {
      const v = btn.getAttribute("data-tl-view");
      if (v !== "list" && v !== "refs") return;
      state.timelineViewMode = v;
      if (state.snapshot) renderSwarmPane(state.snapshot);
    });
  }

  if (dom.timelineHideIsolated) {
    dom.timelineHideIsolated.addEventListener("click", () => {
      state.hideIsolatedRefs = !state.hideIsolatedRefs;
      if (state.snapshot) renderSwarmPane(state.snapshot);
    });
  }

  dom.timelineOrderBtn.addEventListener("click", () => {
    state.timelineOrder = state.timelineOrder === "desc" ? "asc" : "desc";
    if (state.snapshot) renderSwarmPane(state.snapshot);
  });

  if (dom.toggleTimelineFullscreen) {
    dom.toggleTimelineFullscreen.addEventListener("click", () => toggleFullscreenPane("timeline"));
  }
  if (dom.refZoomOutBtn) dom.refZoomOutBtn.addEventListener("click", () => setRefGraphZoom(state.refGraphZoom - 0.15));
  if (dom.refZoomResetBtn) dom.refZoomResetBtn.addEventListener("click", () => setRefGraphZoom(1));
  if (dom.refZoomInBtn) dom.refZoomInBtn.addEventListener("click", () => setRefGraphZoom(state.refGraphZoom + 0.15));
  if (dom.refZoomFitBtn) dom.refZoomFitBtn.addEventListener("click", () => fitRefGraphZoom());

  if (dom.toggleGraphPanel) dom.toggleGraphPanel.addEventListener("click", () => togglePanel("graph"));
  if (dom.toggleTimelinePanel) dom.toggleTimelinePanel.addEventListener("click", () => togglePanel("timeline"));
  if (dom.toggleWorktreesPanel) dom.toggleWorktreesPanel.addEventListener("click", () => togglePanel("worktrees"));
  if (dom.toggleRightPane) dom.toggleRightPane.addEventListener("click", () => togglePanel("rightPane"));
  if (dom.railExpandBtn) {
    dom.railExpandBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      togglePanel("rightPane");
    });
  }
  if (dom.rightPaneRail) {
    dom.rightPaneRail.addEventListener("click", () => {
      if (isPanelCollapsed("rightPane", state.snapshot)) togglePanel("rightPane");
    });
  }

  if (dom.guideBtn) dom.guideBtn.addEventListener("click", () => (state.guideOpen ? closeGuideModal() : openGuideModal()));
  if (dom.guideCloseBtn) dom.guideCloseBtn.addEventListener("click", () => closeGuideModal());
  if (dom.guideBackdrop) {
    dom.guideBackdrop.addEventListener("click", (evt) => {
      if (evt.target === dom.guideBackdrop) closeGuideModal();
    });
  }
  document.addEventListener("keydown", (evt) => {
    const tgt = evt.target;
    const tag = tgt && tgt.tagName ? String(tgt.tagName).toUpperCase() : "";
    const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(tgt && tgt.isContentEditable);

    if (evt.key === "Escape") {
      if (state.guideOpen) { evt.preventDefault(); closeGuideModal(); }
      else if (state.fullscreenPane !== null) { evt.preventDefault(); setFullscreenPane(null); }
      else if (state.selectedEventSeq !== null) { evt.preventDefault(); closeEventDetail(); }
      else if (state.selectedNodeName || state.selectedEdgeId) { clearGraphSelection(); }
      return;
    }
    if (isEditable || evt.metaKey || evt.ctrlKey || evt.altKey) return;
    if ((evt.key === "f" || evt.key === "F") && !state.guideOpen && (state.fullscreenPane === null || state.fullscreenPane === "graph")) {
      evt.preventDefault();
      toggleFullscreenPane("graph");
    } else if (state.fullscreenPane === "timeline" && state.timelineViewMode === "refs") {
      if (evt.key === "+" || evt.key === "=") { evt.preventDefault(); setRefGraphZoom(state.refGraphZoom + 0.15); }
      else if (evt.key === "-") { evt.preventDefault(); setRefGraphZoom(state.refGraphZoom - 0.15); }
      else if (evt.key === "0") { evt.preventDefault(); setRefGraphZoom(1); }
    } else if (state.fullscreenPane === "graph" && state.canvasFullscreen) {
      if (evt.key === "+" || evt.key === "=") { evt.preventDefault(); setGraphZoom(state.graphZoom + 0.15); }
      else if (evt.key === "-") { evt.preventDefault(); setGraphZoom(state.graphZoom - 0.15); }
      else if (evt.key === "0") { evt.preventDefault(); setGraphZoom(1); }
    }
  });

  dom.collectorWarnBtn.addEventListener("click", () => {
    state.healthBannerExpanded = !state.healthBannerExpanded;
    dom.healthBanner.hidden = !state.healthBannerExpanded;
  });

  dom.agentsExpandAll.addEventListener("click", () => {
    state.collapsedAgentIds.clear();
    if (state.snapshot) renderAgentTree(state.snapshot);
  });

  dom.agentsCollapseAll.addEventListener("click", () => {
    if (!state.snapshot || !Array.isArray(state.snapshot.agents)) return;
    const ids = [];
    collectParentAgentIds(state.snapshot.agents, ids);
    state.collapsedAgentIds = new Set(ids);
    renderAgentTree(state.snapshot);
  });

  dom.worktreeFilter.addEventListener("input", () => {
    state.filterQuery = dom.worktreeFilter.value;
    if (state.snapshot) renderWorktrees(state.snapshot);
  });

  dom.wtDirtyOnly.addEventListener("click", () => {
    state.dirtyOnly = !state.dirtyOnly;
    dom.wtDirtyOnly.setAttribute("aria-pressed", state.dirtyOnly ? "true" : "false");
    if (state.snapshot) renderWorktrees(state.snapshot);
  });

  dom.wtExpandAll.addEventListener("click", () => {
    if (!state.snapshot) return;
    const worktrees = getActiveRepoContext(state.snapshot).worktrees;
    for (const wt of worktrees) state.worktreeExpandOverrides.set(normalizeFsPath(wt.path), true);
    renderWorktrees(state.snapshot);
  });

  dom.wtCollapseAll.addEventListener("click", () => {
    if (!state.snapshot) return;
    const worktrees = getActiveRepoContext(state.snapshot).worktrees;
    for (const wt of worktrees) state.worktreeExpandOverrides.set(normalizeFsPath(wt.path), false);
    renderWorktrees(state.snapshot);
  });

  window.addEventListener("offline", () => setConnState("offline", "browser offline"));
  window.addEventListener("online", () => { if (state.connState === "offline") connectSse(); });
}
