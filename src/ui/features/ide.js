import { el } from "../components/element.js";
import { showToast } from "../components/toast.js";
import { ALLOWED_IDES, IDE_DEFAULT_LABELS, IDE_PRIORITY_ORDER, IDE_STORAGE_KEY } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { deriveRelativeDisplay, parseLineNumber, shortBasename } from "../core/format.js";
import { state } from "../core/state.js";
import { loadSavedIde } from "../core/storage.js";
import { openGuideModal, renderGuideModalContent } from "./guide.js";
import { t } from "../i18n/index.js";

let pendingIdeFetch = null;

export function saveIde(ide) {
  if (!ALLOWED_IDES.has(ide)) return;
  state.ide = ide;
  try { window.localStorage.setItem(IDE_STORAGE_KEY, ide); } catch (_err) {}
  renderIdeSwitcher();
  updateAllIdeLabels();
}

export function ideDisplayName(ide) {
  if (!ide) return t("noIdeShort");
  const found = Array.isArray(state.detectedIdes)
    ? state.detectedIdes.find((x) => x && x.id === ide)
    : null;
  if (found && found.label) return found.label;
  return IDE_DEFAULT_LABELS[ide] || String(ide);
}

export function ideSourceLabel(source) {
  if (source === "path") return t("ideSourcePath");
  if (source === "app") return t("ideSourceApp");
  return "";
}

export function buildDefaultIdeCatalog() {
  return IDE_PRIORITY_ORDER.map((id) => ({
    id,
    label: IDE_DEFAULT_LABELS[id] || id,
    installed: false,
    binaryPath: null,
    source: null
  }));
}

export function getInstalledIdes() {
  if (!Array.isArray(state.detectedIdes)) return [];
  return state.detectedIdes.filter((x) => x && x.installed === true && ALLOWED_IDES.has(x.id));
}

export function applyDetectedIdes(payload) {
  const rawList = payload && Array.isArray(payload.ides) ? payload.ides : [];
  const byId = new Map();
  for (const item of rawList) {
    if (item && ALLOWED_IDES.has(item.id)) {
      byId.set(item.id, {
        id: item.id,
        label: item.label || IDE_DEFAULT_LABELS[item.id] || item.id,
        installed: Boolean(item.installed),
        binaryPath: item.binaryPath || null,
        source: item.source === "path" || item.source === "app" ? item.source : null
      });
    }
  }
  state.detectedIdes = IDE_PRIORITY_ORDER.map((id) => byId.get(id) || {
    id,
    label: IDE_DEFAULT_LABELS[id] || id,
    installed: false,
    binaryPath: null,
    source: null
  });
  state.idesLoaded = true;

  const installed = getInstalledIdes();
  const saved = loadSavedIde();
  if (saved && installed.some((x) => x.id === saved)) {
    state.ide = saved;
  } else if (payload && payload.defaultIde && installed.some((x) => x.id === payload.defaultIde)) {
    state.ide = payload.defaultIde;
  } else if (installed.length > 0) {
    state.ide = installed[0].id;
  } else {
    state.ide = null;
  }

  renderIdeSwitcher();
  updateAllIdeLabels();
  if (state.guideOpen) renderGuideModalContent(state.snapshot);
}

export function fetchDetectedIdes() {
  if (pendingIdeFetch) return pendingIdeFetch;
  pendingIdeFetch = (async () => {
    try {
      const resp = await fetch("/api/ides", { headers: { Accept: "application/json" } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      applyDetectedIdes(data);
    } catch (_err) {
      // Graceful fallback if /api/ides is unreachable: mark all IDEs as not installed
      applyDetectedIdes({ ides: buildDefaultIdeCatalog(), defaultIde: null });
    } finally {
      pendingIdeFetch = null;
    }
  })();
  return pendingIdeFetch;
}

export function createIdeSegmentButton(ideItem) {
  const btn = el("button", "ide-btn");
  btn.type = "button";
  btn.setAttribute("data-ide", ideItem.id);
  btn.setAttribute("aria-pressed", ideItem.id === state.ide ? "true" : "false");
  const src = ideSourceLabel(ideItem.source);
  btn.title = ideItem.binaryPath
    ? t("ideTooltipDetected", { label: ideItem.label, source: src || "PATH", path: ideItem.binaryPath })
    : ideItem.label;
  const dot = el("span", "ide-btn-dot is-ready");
  dot.setAttribute("aria-hidden", "true");
  btn.appendChild(dot);
  btn.appendChild(el("span", "", ideItem.label));
  btn.addEventListener("click", () => saveIde(ideItem.id));
  return btn;
}

export function renderIdeSwitcher() {
  if (!dom.ideSwitch) return;
  dom.ideSwitch.replaceChildren();

  if (!state.idesLoaded) {
    const loadingPill = el("span", "ide-empty-pill", t("noIdeDetecting"));
    dom.ideSwitch.appendChild(loadingPill);
    return;
  }

  const installed = getInstalledIdes();
  if (installed.length === 0) {
    const emptyBtn = el("button", "ide-empty-pill", t("noIdeDetected"));
    emptyBtn.id = "ide-empty-pill";
    emptyBtn.type = "button";
    emptyBtn.title = t("noIdeTooltip");
    emptyBtn.addEventListener("click", () => openGuideModal());
    dom.ideSwitch.appendChild(emptyBtn);
    return;
  }

  if (installed.length <= 4) {
    for (const item of installed) {
      dom.ideSwitch.appendChild(createIdeSegmentButton(item));
    }
    return;
  }

  // > 4 installed IDEs: top 3 segmented buttons + compact select for remaining (prevents topbar overflow)
  const primary = installed.slice(0, 3);
  const overflow = installed.slice(3);
  for (const item of primary) {
    dom.ideSwitch.appendChild(createIdeSegmentButton(item));
  }

  const inOverflow = overflow.some((x) => x.id === state.ide);
  const sel = el("select", `ide-select${inOverflow ? " is-active" : ""}`);
  sel.id = "ide-more-select";
  sel.setAttribute("aria-label", "More installed IDEs");

  const placeholderOpt = el("option", "", t("ideMoreOption", { n: overflow.length }));
  placeholderOpt.value = "";
  placeholderOpt.disabled = true;
  if (!inOverflow) placeholderOpt.setAttribute("selected", "selected");
  sel.appendChild(placeholderOpt);

  for (const item of overflow) {
    const opt = el("option", "", item.label);
    opt.value = item.id;
    if (item.id === state.ide) opt.setAttribute("selected", "selected");
    sel.appendChild(opt);
  }
  sel.value = inOverflow ? state.ide : "";
  sel.addEventListener("change", () => {
    if (sel.value && ALLOWED_IDES.has(sel.value)) saveIde(sel.value);
  });
  dom.ideSwitch.appendChild(sel);
}

export function getCurrentOpenLabel() {
  if (!state.ide) return t("noIdeDetected");
  return t("openInIde", { ide: ideDisplayName(state.ide) });
}

export function updateAllIdeLabels() {
  const hasIde = Boolean(state.ide);
  const label = getCurrentOpenLabel();
  const hint = hasIde ? ideDisplayName(state.ide) : t("noIdeShort");
  for (const chip of document.querySelectorAll("[data-ide-label]")) chip.textContent = label;
  for (const btn of document.querySelectorAll("[data-conflict-ide-hint]")) btn.textContent = hint;
  for (const row of document.querySelectorAll("[data-open-file]")) {
    row.title = hasIde ? `${label}: ${row.getAttribute("data-open-file") || ""}` : t("noIdeTooltip");
  }
}

export async function openInIde(absolutePath, rawLine, busyElem, projectRoot) {
  if (!state.idesLoaded) {
    await (pendingIdeFetch || fetchDetectedIdes());
  }
  if (!state.ide) {
    showToast("err", t("toastNoIdeTitle"), t("toastNoIdeDesc"), "NO_IDE_DETECTED");
    return;
  }
  const parsedLine = parseLineNumber(rawLine);
  if (!parsedLine.ok) {
    showToast("err", t("toastInvalidLineTitle"), parsedLine.error, "INVALID_LINE");
    return;
  }
  const ide = state.ide;
  const line = parsedLine.line;
  if (busyElem) busyElem.classList.add("is-busy");

  const reqBody = { ide, file: absolutePath, line };
  if (projectRoot && typeof projectRoot === "string" && projectRoot.trim()) {
    reqBody.projectRoot = projectRoot.trim();
  }

  try {
    const resp = await fetch("/api/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody)
    });
    let payload = null;
    try { payload = await resp.json(); } catch (_err) {}

    if (resp.ok && payload && payload.ok === true) {
      const openedFile = payload.file || absolutePath;
      const openedLine = payload.line || line;
      const openedRoot = payload.projectRoot || reqBody.projectRoot || "";
      const relFile = deriveRelativeDisplay(openedFile, openedRoot);
      const msg = openedRoot
        ? t("toastOpenedFolderFile", { folder: shortBasename(openedRoot), file: relFile, line: openedLine })
        : `${relFile}:${openedLine}`;
      showToast("ok", t("toastOpenedTitle", { ide: ideDisplayName(payload.ide || ide) }), msg);
    } else {
      const code = (payload && payload.code) || `HTTP_${resp.status}`;
      const errMsg = (payload && payload.error) || `${shortBasename(absolutePath)} (HTTP ${resp.status})`;
      showToast("err", t("toastOpenFailedTitle", { ide: ideDisplayName(ide) }), errMsg, code);
    }
  } catch (err) {
    showToast("err", t("toastApiReachFailed"), err && err.message ? err.message : String(err), "NETWORK_ERROR");
  } finally {
    if (busyElem) busyElem.classList.remove("is-busy");
  }
}
