import { el } from "../components/element.js";
import { dom } from "../core/dom.js";
import { formatClockTime, formatRelativeTime } from "../core/format.js";
import { getActiveRepoContext, isNonGitFilesMode } from "../core/selectors.js";
import { state } from "../core/state.js";
import { renderGuideModalContent } from "./guide.js";
import { t } from "../i18n/index.js";

export function setConnState(nextState, detail) {
  state.connState = nextState;
  dom.connPill.dataset.state = nextState;
  const labelKeys = {
    connected: "connConnected",
    connecting: "connConnecting",
    reconnecting: "connReconnecting",
    offline: "connOffline"
  };
  const label = t(labelKeys[nextState] || "connOffline");
  dom.connLabel.textContent = label;
  dom.connPill.title = t("connSseDetail", { detail: detail || label });
  if (dom.focusConnDot) {
    dom.focusConnDot.dataset.state = nextState;
    dom.focusConnDot.title = dom.connPill.title;
  }
}

export function refreshRelativeTimes() {
  const nodes = document.querySelectorAll("[data-rel-time]");
  for (const node of nodes) {
    const ms = Number(node.getAttribute("data-rel-time"));
    if (ms > 0) {
      const prefix = node.getAttribute("data-rel-prefix") || "";
      node.textContent = prefix + formatRelativeTime(ms);
    }
  }
}

export function renderHeader(snapshot) {
  const summary = snapshot.summary || {};
  const repoCtx = getActiveRepoContext(snapshot);
  const working = Number(summary.workingAgents || 0);
  const waiting = Number(summary.waitingAgents || 0);
  const totalWt = repoCtx.worktrees.length;
  const dirtyWt = repoCtx.worktrees.filter((w) => w && w.isDirty).length;
  const conflicts = repoCtx.conflicts.length;

  const syncMs = state.lastSyncMs || snapshot.generatedAtMs || Date.now();
  dom.syncTime.textContent = formatClockTime(syncMs);
  dom.syncTime.title = snapshot.generatedAt ? snapshot.generatedAt : "";
  dom.syncAge.setAttribute("data-rel-time", String(syncMs));
  dom.syncAge.setAttribute("data-rel-prefix", "· ");
  dom.syncAge.textContent = "· " + formatRelativeTime(syncMs);

  const fullHash = typeof snapshot.hash === "string" ? snapshot.hash : "";
  dom.snapshotHash.textContent = fullHash ? `#${fullHash.slice(0, 8)}` : "--------";
  dom.snapshotHash.title = fullHash ? `#${fullHash}` : "";

  const repoPath = repoCtx.repoPath || t("unknownRepo");
  dom.repoPath.textContent = repoPath;
  dom.repoPill.title = t("targetRepoTooltip", { path: repoPath });

  if (dom.repoAutoBadge) {
    const showAuto = Boolean(repoCtx.autoDetected);
    dom.repoAutoBadge.hidden = !showAuto;
    dom.repoAutoBadge.textContent = t("autoBadge");
    dom.repoAutoBadge.title = t("autoBadgeTitle");
  }

  if (state.guideOpen) {
    renderGuideModalContent(snapshot);
  }

  dom.kpiWorking.textContent = String(working);
  dom.kpiWaiting.textContent = String(waiting);
  dom.kpiDirty.textContent = `${dirtyWt}/${totalWt}`;
  dom.kpiConflicts.textContent = String(conflicts);
  dom.kpiDirtyPill.classList.toggle("is-dirty", dirtyWt > 0);
  dom.kpiConflictsPill.classList.toggle("has-conflicts", conflicts > 0);

  const agentBreakdown = t("kpiAgentBreakdown", {
    total: summary.totalAgents || 0,
    working,
    waiting,
    idle: summary.idleAgents || 0,
    killed: summary.killedAgents || 0,
    error: summary.errorAgents || 0
  });
  dom.kpiWorking.parentElement.title = agentBreakdown;
  dom.kpiWaiting.parentElement.title = agentBreakdown;

  const health = snapshot.health || {};
  const gitHealth = repoCtx.health || health.git;
  const nonGitMode = isNonGitFilesMode(repoCtx);
  const degraded = [];
  if (health.agy && health.agy.ok === false) {
    degraded.push({ key: "AGY", source: health.agy.source || snapshot.dbPath || "", error: health.agy.error || "Antigravity SQLite error." });
  }
  if (gitHealth && gitHealth.ok === false && !nonGitMode) {
    degraded.push({ key: "GIT", source: gitHealth.source || repoCtx.repoPath || "", error: gitHealth.error || "Git worktree error." });
  }
  if (health.swarm && health.swarm.ok === false) {
    degraded.push({ key: "SWARM", source: health.swarm.source || "", error: health.swarm.error || "Native swarm error." });
  }

  if (degraded.length > 0) {
    dom.collectorWarnBtn.hidden = false;
    dom.collectorWarnLabel.textContent = t("collectorWarning", { keys: degraded.map((d) => d.key).join(", ") });
    dom.collectorWarnBtn.title = degraded.map((d) => `[${d.key}] ${d.error}${d.source ? ` (${d.source})` : ""}`).join("\n");
    dom.healthBannerItems.replaceChildren();
    for (const item of degraded) {
      const row = el("div", "health-banner-item");
      row.appendChild(el("span", "health-banner-tag", t("collectorDegraded", { key: item.key })));
      row.appendChild(el("span", "health-banner-err", item.error));
      if (item.source) row.appendChild(el("span", "health-banner-src mono", `(${item.source})`));
      dom.healthBannerItems.appendChild(row);
    }
    dom.healthBanner.hidden = !state.healthBannerExpanded;
  } else {
    dom.collectorWarnBtn.hidden = true;
    dom.healthBanner.hidden = true;
    dom.healthBannerItems.replaceChildren();
  }
}
