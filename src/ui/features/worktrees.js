import { el } from "../components/element.js";
import { createBranchSvg, createChevronSvg, createExternalIconSvg } from "../components/icons.js";
import { MAX_OPEN_LINE } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { formatBytes, formatPorcelainCode, formatRelativeTime, normalizeFsPath, sanitizeGitStatus, shortBasename, splitDirAndBase } from "../core/format.js";
import { getActiveRepoContext, getLinkedWorktreeSelection, isNonGitFilesMode } from "../core/selectors.js";
import { state } from "../core/state.js";
import { buildConflictLookup } from "./conflict-radar.js";
import { getCurrentOpenLabel, openInIde } from "./ide.js";
import { t, tGitStatus } from "../i18n/index.js";

export function isWorktreeExpanded(wt) {
  const key = normalizeFsPath(wt && wt.path);
  if (state.worktreeExpandOverrides.has(key)) return Boolean(state.worktreeExpandOverrides.get(key));
  return Boolean(wt && wt.isDirty);
}

export function buildFileStatusTooltip(change, conflictAlert) {
  const parts = [`${tGitStatus(change.status)} (${change.porcelainCode})`];
  const flags = [];
  if (change.staged) flags.push(t("gitStaged"));
  if (change.unstaged) flags.push(t("gitUnstaged"));
  if (flags.length > 0) parts.push(flags.join(", "));
  if (change.originalPath) parts.push(`${change.originalPath} → ${change.path}`);
  if (conflictAlert) parts.push(conflictAlert.message);
  return parts.join(" · ");
}

export function renderFileRow(change, conflictAlert, worktreePath) {
  const row = el("div", `file-row${conflictAlert ? " is-conflict" : ""}`);
  row.setAttribute("role", "button");
  row.setAttribute("tabindex", "0");
  row.setAttribute("data-open-file", change.absolutePath || "");
  row.title = state.ide ? `${getCurrentOpenLabel()}: ${change.absolutePath}` : t("noIdeTooltip");

  const codeBadge = el("span", `git-code st-${sanitizeGitStatus(change.status)} mono`, formatPorcelainCode(change.porcelainCode));
  codeBadge.title = buildFileStatusTooltip(change, conflictAlert);
  row.appendChild(codeBadge);

  const pathWrap = el("div", "file-path-wrap");
  const pathEl = el("span", "file-path mono");
  if (change.originalPath) {
    pathEl.appendChild(el("span", "file-orig-path", change.originalPath));
    pathEl.appendChild(el("span", "file-rename-arrow", "→"));
  }
  const parts = splitDirAndBase(change.path);
  if (parts.dir) pathEl.appendChild(el("span", "file-dir", parts.dir));
  pathEl.appendChild(el("span", "file-base", parts.base));
  pathWrap.appendChild(pathEl);

  if (conflictAlert) {
    const cTag = el("span", "file-conflict-tag", conflictAlert.kind === "git-unmerged" ? t("tagUnmerged") : t("tagConflict"));
    cTag.title = conflictAlert.message || "";
    pathWrap.appendChild(cTag);
  }
  row.appendChild(pathWrap);

  const actions = el("div", "file-actions");
  const lineInput = el("input", "line-input tabular");
  lineInput.type = "number";
  lineInput.min = "1";
  lineInput.max = String(MAX_OPEN_LINE);
  lineInput.step = "1";
  lineInput.placeholder = ":1";
  lineInput.setAttribute("data-line-file", change.absolutePath || "");
  lineInput.setAttribute("aria-label", `Line number for ${change.path}`);
  if (state.fileLineValues.has(change.absolutePath)) lineInput.value = state.fileLineValues.get(change.absolutePath);

  lineInput.addEventListener("click", (evt) => evt.stopPropagation());
  lineInput.addEventListener("input", () => {
    const val = lineInput.value.trim();
    if (val === "") state.fileLineValues.delete(change.absolutePath);
    else state.fileLineValues.set(change.absolutePath, val);
  });
  lineInput.addEventListener("keydown", (evt) => {
    evt.stopPropagation();
    if (evt.key === "Enter") {
      evt.preventDefault();
      openInIde(change.absolutePath, lineInput.value, openChip, worktreePath);
    }
  });

  const openChip = el("button", "open-ide-chip");
  openChip.type = "button";
  const labelSpan = el("span", "", getCurrentOpenLabel());
  labelSpan.setAttribute("data-ide-label", "1");
  openChip.appendChild(labelSpan);
  openChip.appendChild(createExternalIconSvg());
  openChip.addEventListener("click", (evt) => {
    evt.stopPropagation();
    openInIde(change.absolutePath, lineInput.value, openChip, worktreePath);
  });

  actions.appendChild(lineInput);
  actions.appendChild(openChip);
  row.appendChild(actions);

  row.addEventListener("click", () => openInIde(change.absolutePath, lineInput.value, openChip, worktreePath));
  row.addEventListener("keydown", (evt) => {
    if (evt.target && evt.target !== row) return;
    if (evt.key === "Enter" || evt.key === " ") {
      evt.preventDefault();
      openInIde(change.absolutePath, lineInput.value, openChip, worktreePath);
    }
  });
  return row;
}

export function getFileExtBadge(relPath) {
  const base = shortBasename(relPath);
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    return base.slice(dot + 1, dot + 5).toUpperCase();
  }
  return "FILE";
}

export function renderRecentFileRow(entry, repoPath) {
  const row = el("div", "file-row is-recent-file");
  row.setAttribute("role", "button");
  row.setAttribute("tabindex", "0");
  row.setAttribute("data-open-file", entry.absolutePath || "");
  row.title = state.ide ? `${getCurrentOpenLabel()}: ${entry.absolutePath}` : t("noIdeTooltip");

  const extBadge = el("span", "recent-file-ext mono", getFileExtBadge(entry.path));
  row.appendChild(extBadge);

  const pathWrap = el("div", "file-path-wrap");
  const pathEl = el("span", "file-path mono");
  const parts = splitDirAndBase(entry.path);
  if (parts.dir) pathEl.appendChild(el("span", "file-dir", parts.dir));
  pathEl.appendChild(el("span", "file-base", parts.base));
  pathWrap.appendChild(pathEl);
  row.appendChild(pathWrap);

  const meta = el("div", "recent-file-meta mono tabular");
  if (entry.modifiedAtMs > 0) {
    const timeSpan = el("span", "", formatRelativeTime(entry.modifiedAtMs));
    timeSpan.setAttribute("data-rel-time", String(entry.modifiedAtMs));
    timeSpan.title = entry.modifiedAt || "";
    meta.appendChild(timeSpan);
  }
  meta.appendChild(el("span", "recent-file-size", formatBytes(entry.sizeBytes)));
  row.appendChild(meta);

  const actions = el("div", "file-actions");
  const lineInput = el("input", "line-input tabular");
  lineInput.type = "number";
  lineInput.min = "1";
  lineInput.max = String(MAX_OPEN_LINE);
  lineInput.step = "1";
  lineInput.placeholder = ":1";
  lineInput.setAttribute("data-line-file", entry.absolutePath || "");
  lineInput.setAttribute("aria-label", `Line number for ${entry.path}`);
  if (state.fileLineValues.has(entry.absolutePath)) lineInput.value = state.fileLineValues.get(entry.absolutePath);

  lineInput.addEventListener("click", (evt) => evt.stopPropagation());
  lineInput.addEventListener("input", () => {
    const val = lineInput.value.trim();
    if (val === "") state.fileLineValues.delete(entry.absolutePath);
    else state.fileLineValues.set(entry.absolutePath, val);
  });
  lineInput.addEventListener("keydown", (evt) => {
    evt.stopPropagation();
    if (evt.key === "Enter") {
      evt.preventDefault();
      openInIde(entry.absolutePath, lineInput.value, openChip, repoPath);
    }
  });

  const openChip = el("button", "open-ide-chip");
  openChip.type = "button";
  const labelSpan = el("span", "", getCurrentOpenLabel());
  labelSpan.setAttribute("data-ide-label", "1");
  openChip.appendChild(labelSpan);
  openChip.appendChild(createExternalIconSvg());
  openChip.addEventListener("click", (evt) => {
    evt.stopPropagation();
    openInIde(entry.absolutePath, lineInput.value, openChip, repoPath);
  });

  actions.appendChild(lineInput);
  actions.appendChild(openChip);
  row.appendChild(actions);

  row.addEventListener("click", () => openInIde(entry.absolutePath, lineInput.value, openChip, repoPath));
  row.addEventListener("keydown", (evt) => {
    if (evt.target && evt.target !== row) return;
    if (evt.key === "Enter" || evt.key === " ") {
      evt.preventDefault();
      openInIde(entry.absolutePath, lineInput.value, openChip, repoPath);
    }
  });
  return row;
}

export function renderWorktrees(snapshot) {
  const repoCtx = getActiveRepoContext(snapshot);
  const worktrees = repoCtx.worktrees;
  const recentFiles = repoCtx.recentFiles;
  const gitHealth = repoCtx.health;
  const nonGitMode = isNonGitFilesMode(repoCtx);

  const prevScrollTop = dom.worktreeList.scrollTop;
  let focusedLineFile = null;
  let selectionStart = null;
  let selectionEnd = null;
  const activeEl = document.activeElement;
  if (
    activeEl &&
    dom.worktreeList.contains(activeEl) &&
    activeEl.classList &&
    activeEl.classList.contains("line-input")
  ) {
    focusedLineFile = activeEl.getAttribute("data-line-file");
    if (typeof activeEl.selectionStart === "number") selectionStart = activeEl.selectionStart;
    if (typeof activeEl.selectionEnd === "number") selectionEnd = activeEl.selectionEnd;
  }

  dom.worktreeList.replaceChildren();

  try {
    if (nonGitMode) {
      if (dom.worktreeSectionTitle) dom.worktreeSectionTitle.textContent = t("workspaceChangedFiles");
      dom.worktreeCountPill.textContent = t(
        recentFiles.length === 1 ? "nonGitFilesPillSingle" : "nonGitFilesPill",
        { n: recentFiles.length }
      );
      if (dom.wtDirtyOnly) dom.wtDirtyOnly.hidden = true;
      if (dom.wtExpandAll) dom.wtExpandAll.hidden = true;
      if (dom.wtCollapseAll) dom.wtCollapseAll.hidden = true;
      if (dom.worktreeFilter) dom.worktreeFilter.placeholder = t("filterFilesPlaceholder");

      const q = state.filterQuery.trim().toLowerCase();
      const sorted = [...recentFiles].sort((a, b) => {
        const diff = Number(b.modifiedAtMs || 0) - Number(a.modifiedAtMs || 0);
        if (diff !== 0) return diff;
        return String(a.path || "").localeCompare(String(b.path || ""));
      });
      const filtered = q
        ? sorted.filter((f) => String(f.path || "").toLowerCase().includes(q))
        : sorted;

      if (filtered.length === 0) {
        const card = el("div", "state-card");
        card.appendChild(el("div", "state-card-title", t("recentFilesNoMatchTitle")));
        card.appendChild(el("div", "state-card-desc", t("recentFilesNoMatchDesc")));
        dom.worktreeList.appendChild(card);
        return;
      }

      const card = el("div", "recent-files-card");
      const note = el("div", "recent-files-note");
      note.appendChild(el("span", "", t("recentFilesSortedNote")));
      if (repoCtx.repoPath) note.appendChild(el("span", "mono", shortBasename(repoCtx.repoPath)));
      card.appendChild(note);

      const fileList = el("div", "file-list");
      for (const entry of filtered) {
        fileList.appendChild(renderRecentFileRow(entry, repoCtx.repoPath));
      }
      card.appendChild(fileList);
      dom.worktreeList.appendChild(card);
      return;
    }

    if (dom.worktreeSectionTitle) dom.worktreeSectionTitle.textContent = t("gitWorktrees");
    if (dom.wtDirtyOnly) dom.wtDirtyOnly.hidden = false;
    if (dom.wtExpandAll) dom.wtExpandAll.hidden = false;
    if (dom.wtCollapseAll) dom.wtCollapseAll.hidden = false;
    if (dom.worktreeFilter) dom.worktreeFilter.placeholder = t("filterWorktreesPlaceholder");

    const { byFile: conflictByFile, byWorktreePath: conflictCountByWt } = buildConflictLookup(repoCtx.conflicts);
    const linked = getLinkedWorktreeSelection(snapshot);

    const dirtyCount = worktrees.filter((w) => w.isDirty).length;
    dom.worktreeCountPill.textContent = t("wtCountPill", { total: worktrees.length, dirty: dirtyCount });

    if (gitHealth && gitHealth.ok === false && worktrees.length === 0) {
      const card = el("div", "state-card is-degraded");
      card.appendChild(el("div", "state-card-title", t("wtDegradedTitle")));
      card.appendChild(el("div", "state-card-desc", t("wtDegradedDesc")));
      if (gitHealth.error) card.appendChild(el("div", "state-card-detail mono", gitHealth.error));
      if (gitHealth.source || repoCtx.repoPath) card.appendChild(el("div", "state-card-detail mono", gitHealth.source || repoCtx.repoPath));
      dom.worktreeList.appendChild(card);
      return;
    }

    if (worktrees.length === 0) {
      const card = el("div", "state-card");
      card.appendChild(el("div", "state-card-title", t("wtEmptyTitle")));
      card.appendChild(el("div", "state-card-desc", t("wtEmptyDesc")));
      dom.worktreeList.appendChild(card);
      return;
    }

    const q = state.filterQuery.trim().toLowerCase();
    let visibleCards = 0;

    for (const wt of worktrees) {
      if (state.dirtyOnly && !wt.isDirty) continue;
      const changes = Array.isArray(wt.changes) ? wt.changes : [];
      let filteredChanges = changes;
      let wtMetaMatched = false;

      if (q) {
        const hay = `${wt.name || ""} ${wt.branch || ""} ${wt.path || ""}`.toLowerCase();
        wtMetaMatched = hay.includes(q);
        if (!wtMetaMatched) {
          filteredChanges = changes.filter((c) => `${c.path || ""} ${c.originalPath || ""} ${c.porcelainCode || ""}`.toLowerCase().includes(q));
          if (filteredChanges.length === 0) continue;
        }
      }

      visibleCards += 1;
      const normWtPath = normalizeFsPath(wt.path);
      const wtConflicts = conflictCountByWt.get(normWtPath) || 0;
      const isLinkedWorker = Boolean(linked && linked.worktreePath === normWtPath);
      const hasExplicitOverride = state.worktreeExpandOverrides.has(normWtPath);
      const expanded = hasExplicitOverride
        ? Boolean(state.worktreeExpandOverrides.get(normWtPath))
        : ((q && !wtMetaMatched) ? true : Boolean(wt.isDirty));

      const card = el(
        "article",
        `wt-card${wt.isDirty ? " is-dirty" : ""}${wtConflicts > 0 ? " has-conflict" : ""}${isLinkedWorker ? " is-linked-worker" : ""}`
      );
      card.setAttribute("data-expanded", expanded ? "true" : "false");
      card.setAttribute("data-wt-path", normWtPath);

      const headerBtn = el("button", "wt-header");
      headerBtn.type = "button";
      headerBtn.setAttribute("aria-expanded", expanded ? "true" : "false");

      const row1 = el("div", "wt-header-row1");
      const left = el("div", "wt-header-left");
      const chev = el("span", "wt-chevron");
      chev.appendChild(createChevronSvg());
      left.appendChild(chev);
      left.appendChild(el("span", "wt-name", wt.name || shortBasename(wt.path) || "worktree"));

      const shortHead = wt.head ? wt.head.slice(0, 7) : "";
      const branchBadge = el("span", `branch-badge mono${!wt.branch ? " is-detached" : ""}`);
      branchBadge.appendChild(createBranchSvg());
      if (wt.branch) {
        branchBadge.appendChild(el("span", "", wt.branch));
        branchBadge.title = shortHead ? `${wt.branch} @ ${wt.head}` : wt.branch;
      } else if (wt.detached) {
        branchBadge.appendChild(el("span", "", shortHead ? `DETACHED @ ${shortHead}` : "DETACHED"));
        branchBadge.title = wt.head ? `HEAD ${wt.head}` : "DETACHED";
      } else {
        branchBadge.appendChild(el("span", "", shortHead ? `HEAD @ ${shortHead}` : "UNBORN"));
        branchBadge.title = wt.head ? `HEAD ${wt.head}` : "UNBORN";
      }
      left.appendChild(branchBadge);

      if (wt.branch && shortHead) {
        const shaSpan = el("span", "head-sha mono", shortHead);
        shaSpan.title = `HEAD ${wt.head}`;
        left.appendChild(shaSpan);
      }
      if (wt.isMain) left.appendChild(el("span", "wt-flag flag-main", t("wtMain")));
      if (wt.bare) left.appendChild(el("span", "wt-flag flag-bare", t("wtBare")));
      if (wt.locked) left.appendChild(el("span", "wt-flag flag-locked", t("wtLocked")));
      if (wt.prunable) left.appendChild(el("span", "wt-flag flag-prunable", t("wtPrunable")));
      if (wtConflicts > 0) left.appendChild(el("span", "wt-flag flag-conflict tabular", t(wtConflicts === 1 ? "wtConflictSingle" : "wtConflictPlural", { n: wtConflicts })));
      if (isLinkedWorker) left.appendChild(el("span", "wt-flag flag-linked mono", t("wtLinkedWorker", { name: linked.workerName })));

      row1.appendChild(left);
      const right = el("div", "wt-header-right");
      right.appendChild(el("span", `wt-dirty-badge tabular ${changes.length > 0 ? "dirty" : "clean"}`, changes.length > 0 ? t("wtDirtyBadge", { n: changes.length }) : t("wtCleanBadge")));
      row1.appendChild(right);
      headerBtn.appendChild(row1);

      const pathRow = el("div", "wt-path-row mono", wt.path);
      pathRow.title = wt.path;
      headerBtn.appendChild(pathRow);

      headerBtn.addEventListener("click", () => {
        state.worktreeExpandOverrides.set(normWtPath, !expanded);
        if (state.snapshot) renderWorktrees(state.snapshot);
      });
      card.appendChild(headerBtn);

      const body = el("div", "wt-body");
      body.hidden = !expanded;
      if (filteredChanges.length === 0) {
        let msg = t("wtCleanMsg");
        if (wt.bare) msg = t("wtBareMsg");
        else if (wt.prunable) msg = t("wtPrunableMsg");
        else if (q && changes.length > 0) msg = t("wtNoMatchingFiles");
        body.appendChild(el("div", "wt-clean-msg", msg));
      } else {
        const fileList = el("div", "file-list");
        for (const change of filteredChanges) {
          fileList.appendChild(renderFileRow(change, conflictByFile.get(change.path) || null, wt.path));
        }
        body.appendChild(fileList);
      }
      card.appendChild(body);
      dom.worktreeList.appendChild(card);
    }

    if (visibleCards === 0) {
      const card = el("div", "state-card");
      card.appendChild(el("div", "state-card-title", t("wtNoMatchingTitle")));
      card.appendChild(el("div", "state-card-desc", state.dirtyOnly && !q ? t("wtNoMatchingDirtyOnly") : t("wtNoMatchingFilter")));
      dom.worktreeList.appendChild(card);
    }
  } finally {
    dom.worktreeList.scrollTop = prevScrollTop;
    if (focusedLineFile) {
      const escaped = (typeof CSS !== "undefined" && typeof CSS.escape === "function")
        ? CSS.escape(focusedLineFile)
        : focusedLineFile.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const nextInput = dom.worktreeList.querySelector(`.line-input[data-line-file="${escaped}"]`);
      if (nextInput && typeof nextInput.focus === "function") {
        nextInput.focus();
        if (
          selectionStart !== null &&
          selectionEnd !== null &&
          typeof nextInput.setSelectionRange === "function"
        ) {
          try { nextInput.setSelectionRange(selectionStart, selectionEnd); } catch (_err) {}
        }
      }
    }
  }
}
