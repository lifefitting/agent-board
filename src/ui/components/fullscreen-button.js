import { el } from "./element.js";
import { t } from "../i18n/index.js";

// i18n keys for the three label sets a fullscreen entry can carry.
export const FULLSCREEN_LABELS = {
  pane: { enter: "paneFullscreen", exit: "paneExitFullscreen", title: "paneFullscreenTitle" },
  focus: { enter: "focusMode", exit: "exitFocus", title: "focusModeTitle" },
  timeline: { enter: "tlFullscreen", exit: "tlExitFullscreen", title: "tlFullscreenTitle" },
};

// Paints an existing fullscreen toggle: "Fullscreen" when idle, "Exit + Esc hint" when active.
export function renderFullscreenToggleButton(btn, isActive, labels = FULLSCREEN_LABELS.pane) {
  if (!btn) return;
  btn.setAttribute("aria-pressed", isActive ? "true" : "false");
  btn.classList.toggle("focus-exit-btn", isActive);
  btn.replaceChildren();
  if (isActive) {
    btn.appendChild(el("span", "", t(labels.exit)));
    btn.appendChild(el("span", "kbd-hint mono", "Esc"));
  } else {
    btn.textContent = t(labels.enter);
  }
  btn.title = t(labels.title);
}

// Builds a fullscreen toggle for panes whose header is re-rendered on every snapshot.
export function createFullscreenToggleButton({ id, isActive, labels = FULLSCREEN_LABELS.pane, onToggle }) {
  const btn = el("button", "ghost-btn");
  btn.id = id;
  btn.type = "button";
  renderFullscreenToggleButton(btn, isActive, labels);
  btn.addEventListener("click", onToggle);
  return btn;
}
