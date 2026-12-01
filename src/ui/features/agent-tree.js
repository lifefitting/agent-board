import { el } from "../components/element.js";
import { createChevronSvg } from "../components/icons.js";
import { createRoleIconSvg } from "../components/role-icon.js";
import { dom } from "../core/dom.js";
import { formatRelativeTime, sanitizeRole, sanitizeStatus, shortBasename } from "../core/format.js";
import { buildRepoMatchRoots, getEffectiveViewMode, getScopeRepoContext, pathMatchesRoots } from "../core/selectors.js";
import { state } from "../core/state.js";
import { openGuideModal } from "./guide.js";
import { setAgentScope } from "./swarm-pane.js";
import { t, tRole, tStatus } from "../i18n/index.js";

export function nodeMatchesRepo(node, roots) {
  if (!node || !Array.isArray(node.workspaces) || roots.length === 0) return false;
  return node.workspaces.some((ws) => pathMatchesRoots(ws, roots));
}

export function subtreeMatchesRepo(node, roots) {
  if (nodeMatchesRepo(node, roots)) return true;
  return Array.isArray(node.children) && node.children.some((c) => subtreeMatchesRepo(c, roots));
}

export function filterAgentForestByRepo(nodes, roots) {
  if (!Array.isArray(nodes)) return [];
  return nodes.filter((n) => subtreeMatchesRepo(n, roots));
}

export function countAgentNodes(nodes) {
  if (!Array.isArray(nodes)) return 0;
  let count = 0;
  for (const n of nodes) {
    count += 1;
    if (Array.isArray(n.children) && n.children.length > 0) count += countAgentNodes(n.children);
  }
  return count;
}

export function buildAgentTooltip(node) {
  const lines = [`Name: ${node.name || "(unnamed)"}`];
  if (node.title && node.title !== node.name) lines.push(`Title: ${node.title}`);
  lines.push(`Role: ${node.role}`);
  lines.push(`Status: ${node.status}${node.rawStatus ? ` (${node.rawStatus})` : ""}`);
  lines.push(`Steps: ${Number(node.stepCount || 0)}`);
  if (node.updatedAt) lines.push(`Updated: ${node.updatedAt}`);
  if (node.id) lines.push(`ID: ${node.id}`);
  if (node.parentId) lines.push(`Parent ID: ${node.parentId}`);
  lines.push(Array.isArray(node.workspaces) && node.workspaces.length > 0
    ? `Workspaces:\n  ${node.workspaces.join("\n  ")}`
    : "Workspaces: (none)");
  return lines.join("\n");
}

export function renderAgentBranch(node, depth) {
  const branch = el("div", "agent-branch");
  const status = sanitizeStatus(node.status);
  const role = sanitizeRole(node.role);
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const isCollapsed = hasChildren && state.collapsedAgentIds.has(node.id);
  const isKilled = status === "killed" || Boolean(node.killed);

  const row = el("div", `agent-row${depth === 0 ? " is-root" : ""}${isKilled ? " is-killed" : ""}`);
  row.title = buildAgentTooltip(node);

  if (hasChildren) {
    const toggle = el("button", "tree-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
    toggle.setAttribute("aria-label", `${isCollapsed ? "Expand" : "Collapse"} ${node.name || "agent"} subtree`);
    toggle.appendChild(createChevronSvg());
    toggle.addEventListener("click", (evt) => {
      evt.stopPropagation();
      if (state.collapsedAgentIds.has(node.id)) state.collapsedAgentIds.delete(node.id);
      else state.collapsedAgentIds.add(node.id);
      if (state.snapshot) renderAgentTree(state.snapshot);
    });
    row.appendChild(toggle);
  } else {
    row.appendChild(el("span", "tree-spacer"));
  }

  const dot = el("span", `status-dot status-${status}`);
  dot.setAttribute("aria-hidden", "true");
  row.appendChild(dot);

  const content = el("div", "agent-content");
  const topLine = el("div", "agent-top-line");
  topLine.appendChild(createRoleIconSvg(role, node.name || node.title || "", status, 14));
  topLine.appendChild(el("span", "agent-name", node.name || node.title || (node.id ? node.id.slice(0, 8) : "agent")));
  topLine.appendChild(el("span", `role-pill role-${role}`, tRole(role)));
  topLine.appendChild(el("span", `status-pill status-${status}`, tStatus(status)));
  content.appendChild(topLine);

  const metaLine = el("div", "agent-meta-line tabular");
  const steps = Number(node.stepCount || 0);
  metaLine.appendChild(el("span", "mono", t(steps === 1 ? "stepSingle" : "stepPlural", { n: steps })));
  metaLine.appendChild(el("span", "meta-sep", "·"));

  const relSpan = el("span", "", formatRelativeTime(node.updatedAtMs));
  if (Number.isFinite(node.updatedAtMs) && node.updatedAtMs > 0) relSpan.setAttribute("data-rel-time", String(node.updatedAtMs));
  if (node.updatedAt) relSpan.title = node.updatedAt;
  metaLine.appendChild(relSpan);

  if (Array.isArray(node.workspaces) && node.workspaces.length > 0) {
    metaLine.appendChild(el("span", "meta-sep", "·"));
    const firstWs = shortBasename(node.workspaces[0]) || node.workspaces[0];
    const wsChip = el("span", "agent-ws-chip mono", node.workspaces.length > 1 ? `${firstWs} +${node.workspaces.length - 1}` : firstWs);
    wsChip.title = node.workspaces.join(", ");
    metaLine.appendChild(wsChip);
  }
  if (hasChildren && isCollapsed) {
    metaLine.appendChild(el("span", "meta-sep", "·"));
    metaLine.appendChild(el("span", "mono", t("hiddenChildren", { n: node.children.length })));
  }

  content.appendChild(metaLine);
  row.appendChild(content);
  branch.appendChild(row);

  if (hasChildren && !isCollapsed) {
    const childrenWrap = el("div", "agent-children");
    for (const child of node.children) childrenWrap.appendChild(renderAgentBranch(child, depth + 1));
    branch.appendChild(childrenWrap);
  }
  return branch;
}

export function renderAgentTree(snapshot) {
  const allAgents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const summary = snapshot.summary || {};
  const agyHealth = snapshot.health && snapshot.health.agy;
  const watchedDb = (agyHealth && agyHealth.source) || snapshot.dbPath || "~/.gemini/antigravity-cli/conversation_summaries.db";

  const isRepoScoped = state.agentScope === "repo";
  const scopeRepoCtx = getScopeRepoContext(snapshot);
  const visibleAgents = isRepoScoped
    ? filterAgentForestByRepo(allAgents, buildRepoMatchRoots(snapshot, scopeRepoCtx))
    : allAgents;

  const totalCount = Number(summary.totalAgents || countAgentNodes(allAgents));
  const visibleCount = isRepoScoped ? countAgentNodes(visibleAgents) : totalCount;

  if (getEffectiveViewMode(snapshot) === "tree") {
    dom.agentTotalPill.textContent = isRepoScoped ? `${visibleCount}/${totalCount}` : String(totalCount);
  }

  if (totalCount > 0) {
    dom.agentSummaryBar.hidden = false;
    dom.agentSummaryBar.replaceChildren();
    const items = [
      { key: "working", label: tStatus("working"), val: summary.workingAgents || 0, cls: "status-working" },
      { key: "waiting", label: tStatus("waiting"), val: summary.waitingAgents || 0, cls: "status-waiting" },
      { key: "idle", label: tStatus("idle"), val: summary.idleAgents || 0, cls: "status-idle" },
      { key: "killed", label: tStatus("killed"), val: summary.killedAgents || 0, cls: "status-killed" },
      { key: "error", label: tStatus("error"), val: summary.errorAgents || 0, cls: "status-error" }
    ];
    for (const it of items) {
      if (it.val === 0 && (it.key === "error" || it.key === "killed")) continue;
      const stat = el("span", "mini-stat");
      const dot = el("span", `status-dot ${it.cls}`);
      dot.style.marginTop = "0";
      dot.style.width = "6px";
      dot.style.height = "6px";
      stat.appendChild(dot);
      stat.appendChild(el("span", "mono", String(it.val)));
      stat.appendChild(el("span", "", it.label));
      dom.agentSummaryBar.appendChild(stat);
    }
  } else {
    dom.agentSummaryBar.hidden = true;
  }

  dom.agentTreeContainer.replaceChildren();

  if (agyHealth && agyHealth.ok === false && allAgents.length === 0) {
    const card = el("div", "state-card is-degraded");
    card.appendChild(el("div", "state-card-title", t("agyDegradedTitle")));
    card.appendChild(el("div", "state-card-desc", t("agyDegradedDesc")));
    if (agyHealth.error) card.appendChild(el("div", "state-card-detail mono", agyHealth.error));
    card.appendChild(el("div", "state-card-detail mono", `DB: ${watchedDb}`));
    card.appendChild(el("div", "state-card-detail mono", "./agent-board --db <path>  (AGY_DB_PATH)"));
    const actions = el("div", "state-card-actions");
    const guideBtn = el("button", "ghost-btn", t("btnOpenGuide"));
    guideBtn.type = "button";
    guideBtn.addEventListener("click", () => openGuideModal());
    actions.appendChild(guideBtn);
    card.appendChild(actions);
    dom.agentTreeContainer.appendChild(card);
    return;
  }

  if (allAgents.length === 0) {
    const card = el("div", "state-card");
    card.appendChild(el("div", "state-card-title", t("agyEmptyTitle")));
    card.appendChild(el("div", "state-card-desc", t("agyEmptyDesc")));
    card.appendChild(el("div", "state-card-detail mono", `DB: ${watchedDb}`));
    card.appendChild(el("div", "state-card-detail mono", "--db <path> / AGY_DB_PATH"));
    const actions = el("div", "state-card-actions");
    const guideBtn = el("button", "ghost-btn", t("btnOpenGuide"));
    guideBtn.type = "button";
    guideBtn.addEventListener("click", () => openGuideModal());
    actions.appendChild(guideBtn);
    card.appendChild(actions);
    dom.agentTreeContainer.appendChild(card);
    return;
  }

  if (isRepoScoped && visibleAgents.length === 0) {
    const activeRepoPath = scopeRepoCtx.repoPath;
    const card = el("div", "state-card");
    card.appendChild(el("div", "state-card-title", t("agyNoRepoMatchTitle")));
    card.appendChild(el("div", "state-card-desc", t("agyNoRepoMatchDesc", { total: totalCount })));
    if (activeRepoPath) card.appendChild(el("div", "state-card-detail mono", activeRepoPath));
    const actions = el("div", "state-card-actions");
    const showAllBtn = el("button", "ghost-btn", t("btnShowAllSwarms"));
    showAllBtn.type = "button";
    showAllBtn.addEventListener("click", () => setAgentScope("all"));
    actions.appendChild(showAllBtn);
    card.appendChild(actions);
    dom.agentTreeContainer.appendChild(card);
    return;
  }

  const rootList = el("div", "agent-tree-root");
  for (const rootNode of visibleAgents) rootList.appendChild(renderAgentBranch(rootNode, 0));
  dom.agentTreeContainer.appendChild(rootList);
}
