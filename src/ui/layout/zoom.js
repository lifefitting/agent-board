import { MAX_GRAPH_ZOOM, MIN_GRAPH_ZOOM } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { state } from "../core/state.js";

export function syncZoomUI() {
  if (dom.zoomResetBtn) {
    dom.zoomResetBtn.textContent = `${Math.round(state.graphZoom * 100)}%`;
  }
}

export function applySvgZoomDimensions() {
  const svg = dom.graphCanvasScroll ? dom.graphCanvasScroll.querySelector("svg") : null;
  if (!svg || !state.lastGraphLayout.width || !state.lastGraphLayout.height) return;
  const zoom = state.canvasFullscreen ? state.graphZoom : 1;
  svg.setAttribute("width", String(Math.round(state.lastGraphLayout.width * zoom)));
  svg.setAttribute("height", String(Math.round(state.lastGraphLayout.height * zoom)));
}

export function setGraphZoom(nextZoom) {
  const clamped = Math.max(MIN_GRAPH_ZOOM, Math.min(MAX_GRAPH_ZOOM, Number(nextZoom) || 1));
  state.graphZoom = Math.round(clamped * 100) / 100;
  syncZoomUI();
  applySvgZoomDimensions();
}

export function fitGraphZoom() {
  const lw = state.lastGraphLayout.width;
  const lh = state.lastGraphLayout.height;
  if (!lw || !lh) { setGraphZoom(1); return; }
  const availW = Math.max(320, ((dom.graphCanvasScroll && dom.graphCanvasScroll.clientWidth) || (window.innerWidth || 1200)) - 28);
  const availH = Math.max(240, ((dom.graphCanvasScroll && dom.graphCanvasScroll.clientHeight) || ((window.innerHeight || 820) - 140)) - 28);
  const fit = Math.min(availW / lw, availH / lh);
  setGraphZoom(fit);
}

export function syncRefZoomUI() {
  if (dom.refZoomResetBtn) {
    dom.refZoomResetBtn.textContent = `${Math.round(state.refGraphZoom * 100)}%`;
  }
}

export function applyRefSvgZoomDimensions() {
  const svg = dom.refGraphScroll ? dom.refGraphScroll.querySelector("svg") : null;
  if (!svg || !state.lastRefGraphLayout || !state.lastRefGraphLayout.width || !state.lastRefGraphLayout.height) return;
  const zoom = state.timelineFullscreen ? state.refGraphZoom : 1;
  svg.setAttribute("width", String(Math.round(state.lastRefGraphLayout.width * zoom)));
  svg.setAttribute("height", String(Math.round(state.lastRefGraphLayout.height * zoom)));
}

export function setRefGraphZoom(nextZoom) {
  const clamped = Math.max(MIN_GRAPH_ZOOM, Math.min(MAX_GRAPH_ZOOM, Number(nextZoom) || 1));
  state.refGraphZoom = Math.round(clamped * 100) / 100;
  syncRefZoomUI();
  applyRefSvgZoomDimensions();
}

export function fitRefGraphZoom() {
  const lw = state.lastRefGraphLayout ? state.lastRefGraphLayout.width : 0;
  const lh = state.lastRefGraphLayout ? state.lastRefGraphLayout.height : 0;
  if (!lw || !lh) { setRefGraphZoom(1); return; }
  const availW = Math.max(320, ((dom.refGraphScroll && dom.refGraphScroll.clientWidth) || (window.innerWidth || 1200)) - 28);
  const availH = Math.max(220, ((dom.refGraphScroll && dom.refGraphScroll.clientHeight) || ((window.innerHeight || 820) - 120)) - 28);
  const fit = Math.min(availW / lw, availH / lh);
  setRefGraphZoom(fit);
}
