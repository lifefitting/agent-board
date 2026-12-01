import { renderLoadingState } from "./live.js";
import { ALLOWED_LANGS, LANG_STORAGE_KEY } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { state } from "../core/state.js";
import { renderConflictRadar } from "../features/conflict-radar.js";
import { renderGuideModalContent } from "../features/guide.js";
import { refreshRelativeTimes, renderHeader, setConnState } from "../features/header.js";
import { renderIdeSwitcher, updateAllIdeLabels } from "../features/ide.js";
import { renderSwarmPane } from "../features/swarm-pane.js";
import { renderWorktrees } from "../features/worktrees.js";
import { t } from "../i18n/index.js";
import { syncAllFullscreenUI } from "../layout/fullscreen.js";
import { applyPanelLayout } from "../layout/panels.js";

export function applyStaticI18n() {
  if (document.documentElement) {
    document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  }
  document.title = t("docTitle");

  for (const btn of dom.langButtons) {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-lang") === state.lang ? "true" : "false");
  }
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const key = node.getAttribute("data-i18n");
    if (key) node.textContent = t(key);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = node.getAttribute("data-i18n-placeholder");
    if (key) node.placeholder = t(key);
  }
  if (dom.timelineResizer) {
    dom.timelineResizer.title = t("resizerTooltip");
  }
  if (dom.rightPaneResizer) {
    dom.rightPaneResizer.title = t("rightResizerTooltip");
  }
  syncAllFullscreenUI();
  setConnState(state.connState);
  renderIdeSwitcher();
  updateAllIdeLabels();
  if (state.guideOpen) {
    renderGuideModalContent(state.snapshot);
  }
}

export function saveLang(nextLang) {
  if (!ALLOWED_LANGS.has(nextLang) || state.lang === nextLang) return;
  state.lang = nextLang;
  try { window.localStorage.setItem(LANG_STORAGE_KEY, nextLang); } catch (_err) {}
  applyStaticI18n();
  if (state.snapshot) {
    applyPanelLayout(state.snapshot);
    renderHeader(state.snapshot);
    renderSwarmPane(state.snapshot);
    renderConflictRadar(state.snapshot);
    renderWorktrees(state.snapshot);
  } else {
    applyPanelLayout(null);
    renderLoadingState();
  }
  refreshRelativeTimes();
}
