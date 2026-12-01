import { el } from "../components/element.js";
import { dom } from "../core/dom.js";
import { sanitizeStatus } from "../core/format.js";
import { buildRepoMatchRoots, classifySwarmEdge, findSwarmHubNames, getEffectiveViewMode, getMemberAlertBadge, getScopeRepoContext, getVisibleSwarmEdges, resolveActiveSwarm, swarmMatchesRepo } from "../core/selectors.js";
import { state } from "../core/state.js";
import { renderAgentTree } from "./agent-tree.js";
import { renderConflictRadar } from "./conflict-radar.js";
import { renderHeader } from "./header.js";
import { renderInspectorStrip } from "./inspector.js";
import { renderHandoffTimeline } from "./timeline.js";
import { renderSwarmGraph } from "./workflow-graph/render.js";
import { renderWorktrees } from "./worktrees.js";
import { t } from "../i18n/index.js";
import { setFullscreenPane, syncAllFullscreenUI, syncSwarmFullscreenButton } from "../layout/fullscreen.js";
import { applyPanelLayout, syncPanelStatesForSnapshot } from "../layout/panels.js";

export function syncSwarmPaneControls(snapshot) {
  const { scoped, active } = resolveActiveSwarm(snapshot);
  const mode = getEffectiveViewMode(snapshot);
  const hasSwarms = scoped.length > 0;

  for (const btn of dom.viewButtons) {
    const m = btn.getAttribute("data-view-mode");
    btn.setAttribute("aria-pressed", m === mode ? "true" : "false");
    if (m === "graph") {
      btn.disabled = !hasSwarms;
      btn.title = hasSwarms ? t("viewGraphTitle") : t("viewGraphDisabledTitle");
    }
  }
  dom.agentsExpandAll.hidden = mode !== "tree";
  dom.agentsCollapseAll.hidden = mode !== "tree";
  syncSwarmFullscreenButton(mode);

  if (active) {
    const members = Array.isArray(active.members) ? active.members : [];
    const memberNames = new Set(members.map((m) => m && m.name).filter(Boolean));
    const { counts, effectiveCoord, effectiveMonitor, monitorName } = getVisibleSwarmEdges(active, memberNames);
    const hasMonitor = memberNames.has(monitorName) || counts.monitor > 0;

    dom.graphPeerFlow.textContent = t("peerFlowCount", { n: counts.peer });
    dom.graphPeerFlow.setAttribute("aria-pressed", state.showPeerFlow ? "true" : "false");

    dom.graphShowCoord.textContent = t("plusCoordCount", { n: counts.coordinator });
    dom.graphShowCoord.setAttribute("aria-pressed", effectiveCoord ? "true" : "false");

    dom.graphShowMonitor.hidden = !hasMonitor;
    dom.graphShowMonitor.textContent = t("plusMonitorCount", { n: counts.monitor });
    dom.graphShowMonitor.setAttribute("aria-pressed", effectiveMonitor ? "true" : "false");
  } else {
    dom.graphPeerFlow.textContent = t("peerFlow");
    dom.graphPeerFlow.setAttribute("aria-pressed", state.showPeerFlow ? "true" : "false");
    dom.graphShowCoord.textContent = t("plusCoord");
    dom.graphShowCoord.setAttribute("aria-pressed", state.showCoordEdges ? "true" : "false");
    dom.graphShowMonitor.hidden = true;
  }

  for (const btn of dom.tlFilterButtons) {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-tl-filter") === state.timelineKindFilter ? "true" : "false");
  }
  for (const btn of dom.tlViewButtons) {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-tl-view") === state.timelineViewMode ? "true" : "false");
  }
  dom.timelineOrderBtn.hidden = state.timelineViewMode === "refs";
  dom.timelineOrderBtn.textContent = state.timelineOrder === "desc" ? t("orderNewest") : t("orderOldest");
}

export function clearGraphSelection() {
  if (!state.selectedNodeName && !state.selectedEdgeId) return;
  state.selectedNodeName = null;
  state.selectedEdgeId = null;
  if (state.snapshot) {
    renderSwarmPane(state.snapshot);
    renderWorktrees(state.snapshot);
  }
}

export function selectGraphNode(memberName) {
  if (state.selectedNodeName === memberName) {
    state.selectedNodeName = null;
  } else {
    state.selectedNodeName = memberName;
    state.selectedEdgeId = null;
  }
  if (state.snapshot) {
    renderSwarmPane(state.snapshot);
    renderWorktrees(state.snapshot);
  }
}

export function selectGraphEdge(edgeId) {
  if (state.selectedEdgeId === edgeId) {
    state.selectedEdgeId = null;
  } else {
    state.selectedEdgeId = edgeId;
    state.selectedNodeName = null;
  }
  if (state.snapshot) {
    renderSwarmPane(state.snapshot);
    renderWorktrees(state.snapshot);
  }
}

export function selectSwarmById(swarmId) {
  if (!swarmId || state.selectedSwarmId === swarmId) return;
  state.selectedSwarmId = swarmId;
  state.selectedNodeName = null;
  state.selectedEdgeId = null;
  state.selectedEventSeq = null;
  if (state.fullscreenPane === "detail") {
    setFullscreenPane(null, { skipRender: true });
  }
  if (state.snapshot) {
    syncPanelStatesForSnapshot(state.snapshot);
    applyPanelLayout(state.snapshot);
    renderHeader(state.snapshot);
    renderSwarmPane(state.snapshot);
    renderConflictRadar(state.snapshot);
    renderWorktrees(state.snapshot);
  }
}

export function buildSwarmTabButton(sw, active, roots, compact) {
  const isSelected = sw.swarmId === active.swarmId;
  const btn = el("button", "swarm-tab");
  btn.type = "button";
  btn.setAttribute("role", "tab");
  btn.setAttribute("aria-selected", isSelected ? "true" : "false");
  btn.setAttribute("data-swarm-id", sw.swarmId);
  btn.title = `${sw.title || sw.swarmId}\n#${sw.boardHead || 0}${sw.repoPath ? `\n${sw.repoPath}` : ""}`;

  btn.appendChild(el("span", "swarm-tab-title", sw.title || sw.swarmId.slice(0, 8)));
  btn.appendChild(el("span", "swarm-tab-chip mono tabular", `#${Number(sw.boardHead || 0)}`));

  const members = Array.isArray(sw.members) ? sw.members : [];
  const activeCnt = members.filter((m) => m.status === "working" || m.status === "waiting").length;
  const lagCnt = members.filter((m) => getMemberAlertBadge(m) !== null).length;

  if (activeCnt > 0) {
    btn.appendChild(el("span", "swarm-tab-chip is-live mono tabular", t("tabActive", { n: activeCnt })));
  }
  if (!compact && lagCnt > 0) {
    btn.appendChild(el("span", "swarm-tab-chip is-lag mono tabular", t("tabStalled", { n: lagCnt })));
  }
  if (!compact && state.agentScope === "all" && swarmMatchesRepo(sw, roots)) {
    btn.appendChild(el("span", "swarm-tab-chip is-repo", t("tabRepo")));
  }

  btn.addEventListener("click", () => selectSwarmById(sw.swarmId));
  return btn;
}

export function renderSwarmSelectorAndGoal(snapshot, scoped, active) {
  dom.swarmSelectorBar.replaceChildren();
  if (dom.focusSwarmTabs) dom.focusSwarmTabs.replaceChildren();
  if (!active || scoped.length === 0) {
    dom.swarmSelectorBar.hidden = true;
    dom.swarmGoalBanner.hidden = true;
    return;
  }

  const roots = buildRepoMatchRoots(snapshot, getScopeRepoContext(snapshot));
  dom.swarmSelectorBar.hidden = false;

  for (const sw of scoped) {
    dom.swarmSelectorBar.appendChild(buildSwarmTabButton(sw, active, roots, false));
    if (dom.focusSwarmTabs) {
      dom.focusSwarmTabs.appendChild(buildSwarmTabButton(sw, active, roots, true));
    }
  }

  // Sync fullscreen focus topbar live working counter
  const activeMembers = Array.isArray(active.members) ? active.members : [];
  const workingCount = activeMembers.filter((m) => sanitizeStatus(m && m.status) === "working").length;
  if (dom.focusWorkingPill && dom.focusWorkingText) {
    dom.focusWorkingPill.classList.toggle("is-live", workingCount > 0);
    dom.focusWorkingText.textContent = t("focusWorkingCount", { n: workingCount });
  }

  // Goal Banner
  dom.swarmGoalBanner.hidden = false;
  const goalTitle = (active.goal && active.goal.title) || active.title || t("goalDefaultTitle");
  const goalLine = (active.goal && active.goal.line) || (active.repoPath ? t("goalWorkspaceLine", { path: active.repoPath }) : t("goalDefaultLine"));
  dom.swarmGoalTitle.textContent = goalTitle;
  dom.swarmGoalLine.textContent = goalLine;
  dom.swarmGoalLine.title = goalLine;

  dom.swarmGoalStats.replaceChildren();
  const members = Array.isArray(active.members) ? active.members : [];
  const edges = Array.isArray(active.edges) ? active.edges : [];
  const { coordName, monitorName } = findSwarmHubNames(active);
  const peerEdges = edges.filter((e) => classifySwarmEdge(e, coordName, monitorName) === "peer");
  const lagMembers = members.filter((m) => getMemberAlertBadge(m) !== null).length;
  const stallEvents = (Array.isArray(active.events) ? active.events : []).filter((ev) => ev.kind === "stall" || ev.kind === "blocked").length;

  const mStat = el("span", "goal-stat");
  mStat.appendChild(el("strong", "mono", String(members.length)));
  mStat.appendChild(el("span", "", t("goalMembers")));
  dom.swarmGoalStats.appendChild(mStat);

  const pStat = el("span", `goal-stat${peerEdges.length > 0 ? " is-peer" : ""}`);
  pStat.appendChild(el("strong", "mono", String(peerEdges.length)));
  pStat.appendChild(el("span", "", t("goalPeerHandoffs")));
  dom.swarmGoalStats.appendChild(pStat);

  const bStat = el("span", "goal-stat");
  bStat.appendChild(el("span", "", t("goalBoard")));
  bStat.appendChild(el("strong", "mono", `#${Number(active.boardHead || 0)}`));
  dom.swarmGoalStats.appendChild(bStat);

  if (lagMembers > 0 || stallEvents > 0) {
    const wStat = el("span", "goal-stat is-warn");
    const parts = [];
    if (lagMembers > 0) parts.push(t("goalStalled", { n: lagMembers }));
    if (stallEvents > 0) parts.push(t("goalAlerts", { n: stallEvents }));
    wStat.appendChild(el("strong", "mono", parts.join(" · ")));
    dom.swarmGoalStats.appendChild(wStat);
  }
}

export function renderSwarmPane(snapshot) {
  const { scoped, active } = resolveActiveSwarm(snapshot);
  const mode = getEffectiveViewMode(snapshot);
  syncSwarmPaneControls(snapshot);
  // Graph focus and tree fullscreen use different containers; re-sync whenever the
  // effective view mode may have changed while the Swarm pane is fullscreen.
  if (state.fullscreenPane === "graph") syncAllFullscreenUI();

  if (mode === "graph" && active) {
    const allSwarmsCount = Array.isArray(snapshot.swarms) ? snapshot.swarms.length : 0;
    dom.agentTotalPill.textContent =
      state.agentScope === "repo" && allSwarmsCount !== scoped.length
        ? t("swarmsCountScoped", { shown: scoped.length, total: allSwarmsCount })
        : t(scoped.length === 1 ? "swarmsCountSingle" : "swarmsCountPlural", { n: scoped.length });

    dom.workflowView.hidden = false;
    dom.treeView.hidden = true;
    renderSwarmSelectorAndGoal(snapshot, scoped, active);
    renderSwarmGraph(snapshot, active);
    renderInspectorStrip(snapshot, active);
    renderHandoffTimeline(active);
  } else {
    if (state.fullscreenPane === "timeline" || state.fullscreenPane === "detail") {
      setFullscreenPane(null, { skipRender: true });
    }
    dom.swarmSelectorBar.hidden = true;
    dom.swarmGoalBanner.hidden = true;
    dom.workflowView.hidden = true;
    dom.treeView.hidden = false;
    renderAgentTree(snapshot);
  }
}

export function syncAgentScopeUI() {
  for (const btn of dom.scopeButtons) {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-agent-scope") === state.agentScope ? "true" : "false");
  }
}

export function setAgentScope(nextScope) {
  if (nextScope !== "all" && nextScope !== "repo") return;
  state.agentScope = nextScope;
  syncAgentScopeUI();
  if (state.snapshot) {
    syncPanelStatesForSnapshot(state.snapshot);
    applyPanelLayout(state.snapshot);
    renderHeader(state.snapshot);
    renderSwarmPane(state.snapshot);
    renderConflictRadar(state.snapshot);
    renderWorktrees(state.snapshot);
  }
}
