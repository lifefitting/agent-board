import { MIN_RIGHT_PANE_WIDTH_PX, MIN_TIMELINE_HEIGHT_PX } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { state } from "../core/state.js";

export function clampTimelineHeight(rawPx) {
  const viewH = (dom.workflowView && dom.workflowView.clientHeight > 220)
    ? dom.workflowView.clientHeight
    : Math.max(480, (typeof window !== "undefined" && window.innerHeight ? window.innerHeight : 900) - 160);
  const maxH = Math.max(MIN_TIMELINE_HEIGHT_PX + 40, Math.round(viewH * 0.75));
  return Math.round(Math.max(MIN_TIMELINE_HEIGHT_PX, Math.min(maxH, Number(rawPx) || MIN_TIMELINE_HEIGHT_PX)));
}

export function clampRightPaneWidth(rawPx) {
  const containerW = (dom.workspace && dom.workspace.clientWidth > 500)
    ? dom.workspace.clientWidth
    : (typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 1440);
  const maxW = Math.max(MIN_RIGHT_PANE_WIDTH_PX, Math.min(Math.round(containerW * 0.65), containerW - 320));
  return Math.round(Math.max(MIN_RIGHT_PANE_WIDTH_PX, Math.min(maxW, Number(rawPx) || 440)));
}

export function applyRightPaneWidthLayout(rightCollapsed) {
  const hideResizer = Boolean(rightCollapsed || state.fullscreenPane !== null);
  if (dom.rightPaneResizer) {
    dom.rightPaneResizer.hidden = hideResizer;
  }
  if (!dom.workspace) return;
  if (rightCollapsed || state.fullscreenPane !== null || state.rightPaneWidthPx === null) {
    dom.workspace.style.gridTemplateColumns = "";
    return;
  }
  const clamped = clampRightPaneWidth(state.rightPaneWidthPx);
  state.rightPaneWidthPx = clamped;
  dom.workspace.style.gridTemplateColumns = `minmax(320px, 1fr) 10px ${clamped}px`;
}

export function applyTimelineHeightLayout(graphCollapsed, timelineCollapsed) {
  if (dom.timelineResizer) {
    dom.timelineResizer.hidden = Boolean(graphCollapsed || timelineCollapsed || state.fullscreenPane !== null);
  }
  if (!dom.timelineSection || !dom.graphSection) return;
  if (state.fullscreenPane !== null || graphCollapsed || timelineCollapsed || state.timelineHeightPx === null) {
    dom.timelineSection.style.flex = "";
    dom.timelineSection.style.height = "";
    dom.graphSection.style.flex = "";
    return;
  }
  const clamped = clampTimelineHeight(state.timelineHeightPx);
  state.timelineHeightPx = clamped;
  dom.timelineSection.style.flex = `0 0 ${clamped}px`;
  dom.timelineSection.style.height = `${clamped}px`;
  dom.graphSection.style.flex = "1 1 0";
}
