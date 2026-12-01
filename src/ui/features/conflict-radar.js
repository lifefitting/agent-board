import { el } from "../components/element.js";
import { createFullscreenToggleButton } from "../components/fullscreen-button.js";
import { createCheckRadarSvg, createExternalIconSvg } from "../components/icons.js";
import { createPanelToggle } from "../components/panel-toggle.js";
import { dom } from "../core/dom.js";
import { formatPorcelainCode, normalizeFsPath, sanitizeGitStatus, shortBasename } from "../core/format.js";
import { getActiveRepoContext, isNonGitFilesMode, isPanelCollapsed } from "../core/selectors.js";
import { state } from "../core/state.js";
import { getCurrentOpenLabel, ideDisplayName, openInIde } from "./ide.js";
import { t } from "../i18n/index.js";
import { toggleFullscreenPane } from "../layout/fullscreen.js";
import { togglePanel } from "../layout/panels.js";

function createConflictFullscreenButton() {
  return createFullscreenToggleButton({
    id: "toggle-conflicts-fullscreen",
    isActive: state.fullscreenPane === "conflicts",
    onToggle: () => toggleFullscreenPane("conflicts"),
  });
}

function createConflictPanelToggle(collapsed) {
  return createPanelToggle({
    id: "toggle-conflicts-panel",
    collapsed,
    onToggle: () => togglePanel("conflicts"),
  });
}

export function renderConflictRadar(snapshot) {
  const repoCtx = getActiveRepoContext(snapshot);
  const conflicts = repoCtx.conflicts;
  const gitHealth = repoCtx.health;
  dom.conflictRadarSlot.replaceChildren();

  if (conflicts.length === 0) {
    const nonGitMode = isNonGitFilesMode(repoCtx);
    const isDegraded = !nonGitMode && Boolean(gitHealth && gitHealth.ok === false);
    const conflictsCollapsed = isPanelCollapsed("conflicts", snapshot);
    const bar = el("div", `radar-calm${nonGitMode ? " is-nongit" : (isDegraded ? " is-degraded" : "")}`);
    const left = el("div", "radar-calm-left");
    left.appendChild(createConflictPanelToggle(conflictsCollapsed));
    left.appendChild(createCheckRadarSvg());
    left.appendChild(el("span", "", nonGitMode ? t("radarNonGitNote") : (isDegraded ? t("radarDegraded") : t("radarCalm"))));
    bar.appendChild(left);
    const rightWrap = el("div", "radar-header-right");
    if (!conflictsCollapsed) {
      rightWrap.appendChild(el("span", "radar-calm-right mono", nonGitMode ? t("radarNonGitMeta") : (isDegraded ? t("radarGitUnavailable") : t("radarActiveMeta"))));
    }
    rightWrap.appendChild(createConflictFullscreenButton());
    bar.appendChild(rightWrap);
    dom.conflictRadarSlot.appendChild(bar);
    return;
  }

  const conflictsCollapsed = isPanelCollapsed("conflicts", snapshot);
  const panel = el("section", `radar-alert-panel${conflictsCollapsed ? " is-collapsed" : ""}`);
  panel.setAttribute("aria-label", t("radarTitle"));

  const header = el("div", "radar-alert-header");
  const title = el("div", "radar-alert-title");
  title.appendChild(createConflictPanelToggle(conflictsCollapsed));
  title.appendChild(el("span", "radar-pulse-dot"));
  title.appendChild(el("span", "", t("radarTitle")));
  title.appendChild(el("span", "radar-alert-count mono tabular", t(conflicts.length === 1 ? "radarCountSingle" : "radarCountPlural", { n: conflicts.length })));
  header.appendChild(title);

  const unmergedCount = conflicts.filter((c) => c.kind === "git-unmerged").length;
  const crossCount = conflicts.length - unmergedCount;
  const parts = [];
  if (unmergedCount > 0) parts.push(t("radarUnmergedMeta", { n: unmergedCount }));
  if (crossCount > 0) parts.push(t("radarCrossMeta", { n: crossCount }));
  const rightWrap = el("div", "radar-header-right");
  const sumSpan = el("span", "mono", parts.join(" · "));
  sumSpan.style.fontSize = "11px";
  sumSpan.style.color = "#fecaca";
  rightWrap.appendChild(sumSpan);
  rightWrap.appendChild(createConflictFullscreenButton());
  header.appendChild(rightWrap);
  panel.appendChild(header);

  const list = el("div", "radar-alert-list");
  for (const alert of conflicts) {
    const item = el("div", "conflict-item");
    const top = el("div", "conflict-item-top");
    const sev = alert.severity === "high" ? "high" : "medium";
    top.appendChild(el("span", `sev-badge sev-${sev}`, sev === "high" ? t("sevHigh") : t("sevMedium")));
    const isUnmerged = alert.kind === "git-unmerged";
    top.appendChild(el("span", `kind-badge ${isUnmerged ? "kind-git-unmerged" : "kind-cross-worktree"}`, isUnmerged ? t("kindGitUnmerged") : t("kindCrossWorktree")));
    top.appendChild(el("span", "conflict-file-path mono", alert.file));
    item.appendChild(top);

    if (alert.message) item.appendChild(el("div", "conflict-message", alert.message));

    const refs = Array.isArray(alert.worktrees) ? alert.worktrees : [];
    if (refs.length > 0) {
      const actions = el("div", "conflict-wt-actions");
      for (const ref of refs) {
        const btn = el("button", "conflict-open-btn");
        btn.type = "button";
        btn.setAttribute("data-open-file", ref.absolutePath || "");
        btn.title = state.ide ? `${getCurrentOpenLabel()}: ${ref.absolutePath}` : t("noIdeTooltip");

        const codeSpan = el("span", `git-code st-${sanitizeGitStatus(ref.status)} mono`, formatPorcelainCode(ref.porcelainCode));
        codeSpan.style.minWidth = "22px";
        codeSpan.style.height = "17px";
        codeSpan.style.fontSize = "10px";
        btn.appendChild(codeSpan);
        btn.appendChild(el("span", "", ref.worktreeName || shortBasename(ref.worktreePath)));
        btn.appendChild(el("span", "conflict-btn-branch mono", ref.branch ? `(${ref.branch})` : "(DETACHED)"));

        const ideHint = el("span", "conflict-btn-ide", ideDisplayName(state.ide));
        ideHint.setAttribute("data-conflict-ide-hint", "1");
        btn.appendChild(ideHint);
        btn.appendChild(createExternalIconSvg());

        btn.addEventListener("click", () => openInIde(ref.absolutePath, 1, btn, ref.worktreePath));
        actions.appendChild(btn);
      }
      item.appendChild(actions);
    }
    list.appendChild(item);
  }
  panel.appendChild(list);
  dom.conflictRadarSlot.appendChild(panel);
}

export function buildConflictLookup(conflicts) {
  const byFile = new Map();
  const byWorktreePath = new Map();
  if (!Array.isArray(conflicts)) return { byFile, byWorktreePath };
  for (const alert of conflicts) {
    if (!alert || !alert.file) continue;
    byFile.set(alert.file, alert);
    if (Array.isArray(alert.worktrees)) {
      for (const ref of alert.worktrees) {
        if (!ref || !ref.worktreePath) continue;
        const normPath = normalizeFsPath(ref.worktreePath);
        byWorktreePath.set(normPath, (byWorktreePath.get(normPath) || 0) + 1);
      }
    }
  }
  return { byFile, byWorktreePath };
}
