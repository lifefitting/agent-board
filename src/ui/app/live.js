import { el } from "../components/element.js";
import { createCheckRadarSvg } from "../components/icons.js";
import { dom } from "../core/dom.js";
import { state } from "../core/state.js";
import { renderConflictRadar } from "../features/conflict-radar.js";
import { renderHeader, setConnState } from "../features/header.js";
import { renderSwarmPane } from "../features/swarm-pane.js";
import { renderWorktrees } from "../features/worktrees.js";
import { t } from "../i18n/index.js";
import { applyPanelLayout, syncPanelStatesForSnapshot } from "../layout/panels.js";

export function renderLoadingState() {
  dom.agentTreeContainer.replaceChildren();
  const agyLoading = el("div", "state-card");
  agyLoading.appendChild(el("div", "state-card-title", t("loadingSwarmTitle")));
  agyLoading.appendChild(el("div", "state-card-desc", t("loadingSwarmDesc")));
  dom.agentTreeContainer.appendChild(agyLoading);

  dom.conflictRadarSlot.replaceChildren();
  const calm = el("div", "radar-calm");
  const left = el("div", "radar-calm-left");
  left.appendChild(createCheckRadarSvg());
  left.appendChild(el("span", "", t("loadingRadar")));
  calm.appendChild(left);
  dom.conflictRadarSlot.appendChild(calm);

  dom.worktreeList.replaceChildren();
  const wtLoading = el("div", "state-card");
  wtLoading.appendChild(el("div", "state-card-title", t("loadingWtTitle")));
  wtLoading.appendChild(el("div", "state-card-desc", t("loadingWtDesc")));
  dom.worktreeList.appendChild(wtLoading);
}

export function applySnapshot(snapshot, fromSse) {
  if (!snapshot || typeof snapshot !== "object") return;
  if (!fromSse && state.hasSseSnapshot) return;
  if (fromSse) state.hasSseSnapshot = true;

  state.snapshot = snapshot;
  state.lastSyncMs = Date.now();

  syncPanelStatesForSnapshot(snapshot);
  applyPanelLayout(snapshot);
  renderHeader(snapshot);
  renderSwarmPane(snapshot);
  renderConflictRadar(snapshot);
  renderWorktrees(snapshot);
}

export function handleSsePayload(event) {
  if (!event || typeof event.data !== "string" || event.data.trim() === "") return;
  try {
    const parsed = JSON.parse(event.data);
    setConnState("connected", "receiving live snapshots");
    applySnapshot(parsed, true);
  } catch (_err) {}
}

export function connectSse() {
  if (state.reconnectTimer) { window.clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  if (state.eventSource) { try { state.eventSource.close(); } catch (_err) {} state.eventSource = null; }

  setConnState(state.hasSseSnapshot ? "reconnecting" : "connecting");
  const es = new EventSource("/api/events");
  state.eventSource = es;

  es.onopen = () => {
    if (state.eventSource !== es) return;
    setConnState("connected", "stream open");
  };
  const onSseEvent = (event) => {
    if (state.eventSource !== es) return;
    handleSsePayload(event);
  };
  es.addEventListener("snapshot", onSseEvent);
  es.onmessage = onSseEvent;

  es.onerror = () => {
    if (state.eventSource !== es) return;
    if (es.readyState === EventSource.CONNECTING) {
      setConnState("reconnecting", "retrying connection");
    } else if (es.readyState === EventSource.CLOSED) {
      setConnState("offline", "stream closed — scheduling retry");
      if (!state.reconnectTimer) {
        state.reconnectTimer = window.setTimeout(() => { state.reconnectTimer = null; connectSse(); }, 3000);
      }
    } else {
      setConnState("offline", "connection lost");
    }
  };
}

export async function fetchInitialSnapshotFallback() {
  try {
    const resp = await fetch("/api/snapshot", { headers: { Accept: "application/json" } });
    if (!resp.ok) return;
    applySnapshot(await resp.json(), false);
  } catch (_err) {}
}
