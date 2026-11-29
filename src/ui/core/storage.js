import { ALLOWED_IDES, ALLOWED_LANGS, IDE_STORAGE_KEY, LANG_STORAGE_KEY, MIN_RIGHT_PANE_WIDTH_PX, MIN_TIMELINE_HEIGHT_PX, PANELS_STORAGE_KEY, RIGHT_PANE_WIDTH_STORAGE_KEY, TIMELINE_HEIGHT_STORAGE_KEY } from "./constants.js";

export function loadSavedLang() {
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved && ALLOWED_LANGS.has(saved)) return saved;
  } catch (_err) {}
  try {
    const navLang = (typeof navigator !== "undefined" && navigator && navigator.language) || "";
    if (String(navLang).toLowerCase().startsWith("zh")) return "zh";
  } catch (_err) {}
  return "en";
}

export function loadSavedPanels() {
  const base = { graph: null, timeline: null, conflicts: null, worktrees: null, rightPane: null };
  try {
    const raw = window.localStorage.getItem(PANELS_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      for (const key of Object.keys(base)) {
        if (typeof parsed[key] === "boolean") base[key] = parsed[key];
      }
    }
  } catch (_err) {}
  return base;
}

export function loadSavedTimelineHeight() {
  try {
    const raw = window.localStorage.getItem(TIMELINE_HEIGHT_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_TIMELINE_HEIGHT_PX && n <= 2000) return Math.round(n);
  } catch (_err) {}
  return null;
}

export function saveTimelineHeight(px) {
  try {
    if (px === null || px === undefined) window.localStorage.removeItem(TIMELINE_HEIGHT_STORAGE_KEY);
    else window.localStorage.setItem(TIMELINE_HEIGHT_STORAGE_KEY, String(Math.round(px)));
  } catch (_err) {}
}

export function loadSavedRightPaneWidth() {
  try {
    const raw = window.localStorage.getItem(RIGHT_PANE_WIDTH_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_RIGHT_PANE_WIDTH_PX && n <= 2400) return Math.round(n);
  } catch (_err) {}
  return null;
}

export function saveRightPaneWidth(px) {
  try {
    if (px === null || px === undefined) window.localStorage.removeItem(RIGHT_PANE_WIDTH_STORAGE_KEY);
    else window.localStorage.setItem(RIGHT_PANE_WIDTH_STORAGE_KEY, String(Math.round(px)));
  } catch (_err) {}
}

export function loadSavedIde() {
  try {
    const saved = window.localStorage.getItem(IDE_STORAGE_KEY);
    if (saved && ALLOWED_IDES.has(saved)) return saved;
  } catch (_err) {}
  return null;
}
