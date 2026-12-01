import { el } from "./element.js";
import { t } from "../i18n/index.js";

// Paints a collapse/expand chevron button to match its panel's state.
export function syncPanelToggle(btn, collapsed) {
  if (!btn) return;
  const label = t(collapsed ? "panelExpand" : "panelCollapse");
  btn.textContent = collapsed ? "▸" : "▾";
  btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

// Builds a collapse/expand chevron button for panels whose header is re-rendered on every snapshot.
export function createPanelToggle({ id, collapsed, onToggle }) {
  const btn = el("button", "panel-toggle-btn");
  btn.id = id;
  btn.type = "button";
  syncPanelToggle(btn, collapsed);
  btn.addEventListener("click", onToggle);
  return btn;
}
