import { createActorButton } from "../components/actor-button.js";
import { el } from "../components/element.js";
import { showToast } from "../components/toast.js";
import { dom } from "../core/dom.js";
import { formatBoardTime, sanitizeEventKind } from "../core/format.js";
import { buildMemberLookup, classifySwarmEdge, findSwarmHubNames, isPanelCollapsed, resolveActiveSwarm } from "../core/selectors.js";
import { state } from "../core/state.js";
import { renderEventDetailPane } from "./event-detail.js";
import { renderRefGraph } from "./ref-graph/render.js";
import { renderSwarmPane, selectGraphNode } from "./swarm-pane.js";
import { renderWorktrees } from "./worktrees.js";
import { t } from "../i18n/index.js";
import { setFullscreenPane } from "../layout/fullscreen.js";
import { applyPanelLayout, saveManualPanels } from "../layout/panels.js";

export function selectTimelineEvent(seq, shouldScrollAndFlash) {
  const activeSwarm = state.snapshot ? resolveActiveSwarm(state.snapshot).active : null;
  const allEvents = activeSwarm && Array.isArray(activeSwarm.events) ? activeSwarm.events : [];
  const targetEv = allEvents.find((ev) => ev && ev.seq === seq) || null;
  if (!targetEv) {
    showToast("err", t("toastEventMissingTitle", { seq }), t("toastEventMissingMsg"));
    return;
  }

  state.selectedEventSeq = seq;
  if (isPanelCollapsed("timeline", state.snapshot)) {
    state.manualPanelState.timeline = false;
    saveManualPanels();
    if (state.snapshot) applyPanelLayout(state.snapshot);
  }

  let filtersCleared = false;
  const { coordName } = findSwarmHubNames(activeSwarm);
  const activeEdge = state.selectedEdgeId
    ? (Array.isArray(activeSwarm.edges) ? activeSwarm.edges.find((e) => e.id === state.selectedEdgeId) : null)
    : null;
  const matchesCurrentFilters = (ev) => {
    if (!eventMatchesKindFilter(ev, coordName)) return false;
    if (state.selectedNodeName) {
      const targets = Array.isArray(ev.targets) ? ev.targets : [];
      if (ev.from !== state.selectedNodeName && !targets.includes(state.selectedNodeName)) return false;
    } else if (activeEdge) {
      const targets = Array.isArray(ev.targets) ? ev.targets : [];
      if (ev.from !== activeEdge.from || !targets.includes(activeEdge.to)) return false;
    }
    return true;
  };

  if (!matchesCurrentFilters(targetEv) && (state.timelineKindFilter !== "all" || state.selectedNodeName || state.selectedEdgeId)) {
    state.timelineKindFilter = "all";
    state.selectedNodeName = null;
    state.selectedEdgeId = null;
    filtersCleared = true;
  }

  if (state.timelineViewMode === "refs" && state.hideIsolatedRefs) {
    const filteredForRefs = allEvents.filter((ev) => ev && (filtersCleared || matchesCurrentFilters(ev)));
    const seqSet = new Set(filteredForRefs.map((ev) => ev.seq));
    const hasAnyChain = filteredForRefs.some((ev) => (
      Array.isArray(ev.refs) && ev.refs.some((r) => {
        const rSeq = Number(r);
        return Number.isFinite(rSeq) && rSeq < ev.seq && seqSet.has(rSeq);
      })
    ));
    if (hasAnyChain) {
      const hasOutgoing = Array.isArray(targetEv.refs) && targetEv.refs.some((r) => {
        const rSeq = Number(r);
        return Number.isFinite(rSeq) && rSeq < targetEv.seq && seqSet.has(rSeq);
      });
      const hasIncoming = filteredForRefs.some((other) => (
        other && other.seq > targetEv.seq && Array.isArray(other.refs) && other.refs.some((r) => Number(r) === targetEv.seq)
      ));
      if (!hasOutgoing && !hasIncoming) {
        state.hideIsolatedRefs = false;
      }
    }
  }

  if (state.snapshot) {
    renderSwarmPane(state.snapshot);
    if (filtersCleared) renderWorktrees(state.snapshot);
  }

  if (state.timelineViewMode === "refs" && dom.refGraphScroll) {
    const refNode = dom.refGraphScroll.querySelector(`[data-ref-seq="${seq}"]`);
    if (shouldScrollAndFlash && refNode && typeof refNode.scrollIntoView === "function") {
      refNode.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    }
    return;
  }

  const row = dom.timelineList.querySelector(`[data-event-seq="${seq}"]`);
  if (shouldScrollAndFlash && row) {
    if (typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    row.classList.remove("is-ref-flash");
    void row.offsetWidth;
    row.classList.add("is-ref-flash");
  }
}

export function closeEventDetail() {
  if (state.selectedEventSeq === null) return;
  state.selectedEventSeq = null;
  if (state.fullscreenPane === "detail") {
    setFullscreenPane(null, { skipRender: true });
  }
  if (state.snapshot) renderSwarmPane(state.snapshot);
}

export function focusEventInGraph(ev, swarm) {
  if (!ev || !swarm) return;
  if (state.fullscreenPane === "timeline" || state.fullscreenPane === "detail") {
    setFullscreenPane(null, { skipRender: true });
  }
  if (isPanelCollapsed("graph", state.snapshot)) {
    state.manualPanelState.graph = false;
    saveManualPanels();
    if (state.snapshot) applyPanelLayout(state.snapshot);
  }

  const edges = Array.isArray(swarm.edges) ? swarm.edges : [];
  const targets = Array.isArray(ev.targets) ? ev.targets : [];
  const directTarget = targets.find((tg) => tg && tg !== "all");
  const { coordName, monitorName } = findSwarmHubNames(swarm);

  if (directTarget) {
    const edgeId = `${ev.from}->${directTarget}`;
    const matchedEdge = edges.find((e) => e && e.id === edgeId);
    if (matchedEdge) {
      const cat = classifySwarmEdge(matchedEdge, coordName, monitorName);
      if (cat === "peer") state.showPeerFlow = true;
      else if (cat === "coordinator") state.showCoordEdges = true;
      else if (cat === "monitor") state.showMonitorEdges = true;
      state.selectedNodeName = null;
      state.selectedEdgeId = edgeId;
      if (state.snapshot) {
        renderSwarmPane(state.snapshot);
        renderWorktrees(state.snapshot);
      }
      return;
    }
  }

  if (ev.from) {
    state.selectedEdgeId = null;
    state.selectedNodeName = ev.from;
    if (state.snapshot) {
      renderSwarmPane(state.snapshot);
      renderWorktrees(state.snapshot);
    }
  }
}

export async function copyEventText(ev) {
  const text = (typeof ev.detail === "string" && ev.detail.length > 0) ? ev.detail : (ev.summary || "");
  try {
    if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand("copy");
      ta.remove();
      if (!copied) throw new Error("Clipboard copy failed");
    }
    showToast("ok", t("toastCopiedTitle", { seq: ev.seq }), t("toastCopiedMsg", { n: text.length }));
  } catch (err) {
    showToast("err", t("toastCopyFailed", { seq: ev.seq }), err && err.message ? err.message : "Clipboard unavailable");
  }
}

export function eventMatchesKindFilter(ev, coordName = "coordinator") {
  if (state.timelineKindFilter === "all") return true;
  if (state.timelineKindFilter === "alerts") {
    return ev.kind === "stall" || ev.kind === "blocked";
  }
  if (state.timelineKindFilter === "handoffs") {
    if (ev.kind === "done") return true;
    if (ev.kind === "message" && ev.from !== coordName) {
      const targets = Array.isArray(ev.targets) ? ev.targets : [];
      return targets.some((tg) => tg !== coordName && tg !== "all");
    }
    return false;
  }
  return true;
}

export function getEventKindLabel(kind) {
  const keyMap = {
    brief: "evKindBrief",
    done: "evKindDone",
    message: "evKindMessage",
    stall: "evKindStall",
    blocked: "evKindBlocked",
    broadcast: "evKindBroadcast"
  };
  return keyMap[kind] ? t(keyMap[kind]) : String(kind || "").toUpperCase();
}

export function renderHandoffTimeline(swarm) {
  const allEvents = Array.isArray(swarm.events) ? swarm.events : [];
  const { coordName } = findSwarmHubNames(swarm);
  const activeEdge = state.selectedEdgeId
    ? (Array.isArray(swarm.edges) ? swarm.edges.find((e) => e.id === state.selectedEdgeId) : null)
    : null;

  if (state.selectedNodeName) {
    dom.timelineActiveFilter.hidden = false;
    dom.timelineActiveFilterText.textContent = t("filterWorkerPill", { name: state.selectedNodeName });
  } else if (activeEdge) {
    dom.timelineActiveFilter.hidden = false;
    dom.timelineActiveFilterText.textContent = t("filterEdgePill", { from: activeEdge.from, to: activeEdge.to });
  } else {
    dom.timelineActiveFilter.hidden = true;
  }

  const filtered = allEvents.filter((ev) => {
    if (!ev) return false;
    if (!eventMatchesKindFilter(ev, coordName)) return false;
    if (state.selectedNodeName) {
      const targets = Array.isArray(ev.targets) ? ev.targets : [];
      if (ev.from !== state.selectedNodeName && !targets.includes(state.selectedNodeName)) return false;
    } else if (activeEdge) {
      const targets = Array.isArray(ev.targets) ? ev.targets : [];
      if (ev.from !== activeEdge.from || !targets.includes(activeEdge.to)) return false;
    }
    return true;
  });

  const ordered = state.timelineOrder === "desc" ? filtered.slice().reverse() : filtered.slice();
  state.lastRenderedTimelineEvents = ordered;
  dom.timelineCountPill.textContent =
    filtered.length === allEvents.length ? String(allEvents.length) : `${filtered.length}/${allEvents.length}`;

  const isRefsMode = state.timelineViewMode === "refs";
  if (dom.timelineSwarmChip) {
    dom.timelineSwarmChip.textContent = (swarm && (swarm.title || swarm.swarmId)) || "";
    dom.timelineSwarmChip.hidden = !state.timelineFullscreen || !dom.timelineSwarmChip.textContent;
  }
  if (dom.refZoomControls) {
    dom.refZoomControls.hidden = !(state.timelineFullscreen && isRefsMode);
  }
  if (dom.timelineList) dom.timelineList.hidden = isRefsMode;
  if (dom.timelineRefGraph) dom.timelineRefGraph.hidden = !isRefsMode;
  if (dom.timelineHideIsolated && !isRefsMode) dom.timelineHideIsolated.hidden = true;

  if (isRefsMode) {
    const visibleSeqs = renderRefGraph(swarm, filtered);
    const navEvents = visibleSeqs instanceof Set
      ? ordered.filter((ev) => ev && visibleSeqs.has(ev.seq))
      : ordered;
    state.lastRenderedTimelineEvents = navEvents;
    renderEventDetailPane(swarm, navEvents);
    return;
  }

  const prevScrollTop = dom.timelineList.scrollTop;
  dom.timelineList.replaceChildren();
  if (ordered.length === 0) {
    const empty = el("div", "state-card");
    empty.style.margin = "10px 14px";
    empty.appendChild(el("div", "state-card-title", t("noMatchingEventsTitle")));
    empty.appendChild(el("div", "state-card-desc", allEvents.length === 0 ? t("noEventsYetDesc") : t("noFilteredEventsDesc")));
    dom.timelineList.appendChild(empty);
    dom.timelineList.scrollTop = prevScrollTop;
    renderEventDetailPane(swarm, ordered);
    return;
  }

  const memberByName = buildMemberLookup(swarm);
  for (const ev of ordered) {
    const isSelected = state.selectedEventSeq === ev.seq;
    const row = el("div", `event-row tabular${isSelected ? " is-selected" : ""}`);
    row.setAttribute("data-event-seq", String(ev.seq));
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-pressed", isSelected ? "true" : "false");

    row.appendChild(el("span", "ev-seq mono", `#${ev.seq}`));

    const timeSpan = el("span", "ev-time mono", formatBoardTime(ev.time));
    if (ev.time) timeSpan.title = ev.time;
    row.appendChild(timeSpan);

    const kind = sanitizeEventKind(ev.kind);
    row.appendChild(el("span", `ev-kind kind-${kind}`, getEventKindLabel(kind)));

    const route = el("span", "ev-route");
    const fromBtn = createActorButton(ev.from || "?", memberByName, false, (evt) => {
      evt.stopPropagation();
      selectGraphNode(ev.from);
    });
    route.appendChild(fromBtn);

    route.appendChild(el("span", "ev-arrow", "→"));

    const targets = Array.isArray(ev.targets) ? ev.targets : [];
    if (targets.length === 0) {
      route.appendChild(el("span", "ev-time mono", t("boardTarget")));
    } else {
      for (const tg of targets) {
        const tBtn = createActorButton(
          tg,
          memberByName,
          true,
          tg !== "all"
            ? (evt) => {
              evt.stopPropagation();
              selectGraphNode(tg);
            }
            : null
        );
        route.appendChild(tBtn);
      }
    }
    row.appendChild(route);

    const sumEl = el("span", "ev-summary", ev.summary || "");
    sumEl.title = ev.summary || "";
    row.appendChild(sumEl);

    if (Array.isArray(ev.refs) && ev.refs.length > 0) {
      const refsWrap = el("span", "ev-refs");
      for (const refSeq of ev.refs) {
        const refBtn = el("button", "ev-ref-chip", `#${refSeq}`);
        refBtn.type = "button";
        refBtn.addEventListener("click", (evt) => {
          evt.stopPropagation();
          selectTimelineEvent(refSeq, true);
        });
        refsWrap.appendChild(refBtn);
      }
      row.appendChild(refsWrap);
    }

    row.addEventListener("click", () => selectTimelineEvent(ev.seq, false));
    row.addEventListener("keydown", (evt) => {
      if (evt.target && evt.target !== row) return;
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        selectTimelineEvent(ev.seq, false);
      }
    });

    dom.timelineList.appendChild(row);
  }

  dom.timelineList.scrollTop = prevScrollTop;
  renderEventDetailPane(swarm, ordered);
}
