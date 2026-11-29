import { el } from "../components/element.js";
import { createRoleIconSvg } from "../components/role-icon.js";
import { IDE_DEFAULT_LABELS } from "../core/constants.js";
import { dom } from "../core/dom.js";
import { getActiveRepoContext } from "../core/selectors.js";
import { state } from "../core/state.js";
import { buildDefaultIdeCatalog, ideSourceLabel } from "./ide.js";
import { t, tStatus } from "../i18n/index.js";

export function renderGuideModalContent(snapshot) {
  if (!dom.guideBody) return;
  dom.guideBody.replaceChildren();

  const repoCtx = getActiveRepoContext(snapshot);
  const repoPath = repoCtx.repoPath || t("loadingRepo");
  const dbPath = (snapshot && snapshot.health && snapshot.health.agy && snapshot.health.agy.source) ||
    (snapshot && snapshot.dbPath) || "~/.gemini/antigravity-cli/conversation_summaries.db";
  const brainDir = (snapshot && snapshot.health && snapshot.health.swarm && snapshot.health.swarm.source) ||
    (snapshot && snapshot.dbPath ? snapshot.dbPath.replace(/\/[^/]+$/, "/brain") : "~/.gemini/antigravity-cli/brain");

  // Section 1: Zero-Config Out-of-Band Monitoring
  const s1 = el("section", "guide-section");
  s1.appendChild(el("h3", "guide-section-title", t("guideS1Title")));
  s1.appendChild(el("p", "guide-p", t("guideS1Body")));
  const steps = el("ol", "guide-steps");
  steps.appendChild(el("li", "", t("guideS1Step1")));
  steps.appendChild(el("li", "", t("guideS1Step2")));
  steps.appendChild(el("li", "", t("guideS1Step3")));
  s1.appendChild(steps);

  const kv1 = el("div", "guide-kv-grid");
  kv1.appendChild(el("span", "guide-kv-label", t("guideObservedRepo")));
  const rpVal = el("span", "guide-kv-val mono", repoPath);
  rpVal.id = "guide-repo-path";
  kv1.appendChild(rpVal);
  kv1.appendChild(el("span", "guide-kv-label", t("guideObservedDb")));
  const dbVal = el("span", "guide-kv-val mono", dbPath);
  dbVal.id = "guide-db-path";
  kv1.appendChild(dbVal);
  kv1.appendChild(el("span", "guide-kv-label", t("guideObservedBrain")));
  const brVal = el("span", "guide-kv-val mono", brainDir);
  brVal.id = "guide-brain-dir";
  kv1.appendChild(brVal);
  s1.appendChild(kv1);

  const cmdPre = el("pre", "guide-code-block mono", "./agent-board");
  cmdPre.id = "guide-cmd-preview";
  s1.appendChild(cmdPre);
  dom.guideBody.appendChild(s1);

  // Section 2: SVG Workflow Graph & Handoff Timeline
  const s2 = el("section", "guide-section");
  s2.appendChild(el("h3", "guide-section-title", t("guideS2Title")));
  s2.appendChild(el("p", "guide-p", t("guideS2Body")));
  const edgeLegend = el("div", "guide-legend");
  const edgeRows = [
    { cls: "k-brief", dashed: false, name: t("edgeBrief"), desc: t("guideLegendBrief") },
    { cls: "k-done", dashed: false, name: t("edgeDone"), desc: t("guideLegendDone") },
    { cls: "k-message", dashed: false, name: t("edgeMessage"), desc: t("guideLegendMsg") },
    { cls: "k-blocked", dashed: true, name: t("edgeBlocked"), desc: t("guideLegendBlocked") },
    { cls: "k-stall", dashed: true, name: t("edgeStall"), desc: t("guideLegendStall") }
  ];
  for (const r of edgeRows) {
    const item = el("div", "guide-legend-item");
    const keyWrap = el("span", `edge-key ${r.cls}`);
    keyWrap.appendChild(el("span", `edge-swatch${r.dashed ? " is-dashed" : ""}`));
    item.appendChild(keyWrap);
    const txt = el("div");
    txt.appendChild(el("span", "guide-legend-name", r.name));
    txt.appendChild(document.createTextNode(r.desc));
    item.appendChild(txt);
    edgeLegend.appendChild(item);
  }
  const lagItem = el("div", "guide-legend-item");
  lagItem.appendChild(el("span", "status-dot status-waiting"));
  const lagTxt = el("div");
  lagTxt.appendChild(el("span", "guide-legend-name", `${t("badgeStalled")} / ${t("badgeUnread", { n: "N" })}`));
  lagTxt.appendChild(document.createTextNode(t("guideLegendLag")));
  lagItem.appendChild(lagTxt);
  edgeLegend.appendChild(lagItem);
  s2.appendChild(edgeLegend);
  s2.appendChild(el("p", "guide-p", t("guideS2Tip")));
  dom.guideBody.appendChild(s2);

  // Section 3: Swarm Role Icons & Status Legend
  const s3 = el("section", "guide-section");
  s3.appendChild(el("h3", "guide-section-title", t("guideS3Title")));
  const roleLegend = el("div", "guide-legend");
  const roleRows = [
    { role: "coordinator", name: "coordinator", status: "idle", label: t("guideRoleQueenName"), desc: t("guideRoleQueenDesc") },
    { role: "worker", name: "worker", status: "working", label: t("guideRoleWorkerName"), desc: t("guideRoleWorkerDesc") },
    { role: "worker", name: "monitor", status: "idle", label: t("guideRoleMonitorName"), desc: t("guideRoleMonitorDesc") },
    { role: "standalone", name: "standalone", status: "idle", label: t("guideRoleStandaloneName"), desc: t("guideRoleStandaloneDesc") }
  ];
  for (const rr of roleRows) {
    const item = el("div", "guide-legend-item");
    const iconSlot = el("span", "guide-role-icon-slot");
    iconSlot.appendChild(createRoleIconSvg(rr.role, rr.name, rr.status, 18));
    item.appendChild(iconSlot);
    const txt = el("div");
    txt.appendChild(el("span", "guide-legend-name", rr.label));
    txt.appendChild(document.createTextNode(rr.desc));
    item.appendChild(txt);
    roleLegend.appendChild(item);
  }
  s3.appendChild(roleLegend);

  const stLegend = el("div", "guide-legend");
  stLegend.style.marginTop = "10px";
  const stRows = [
    { st: "working", desc: t("guideStWorkingDesc") },
    { st: "waiting", desc: t("guideStWaitingDesc") },
    { st: "idle", desc: t("guideStIdleDesc") },
    { st: "killed", desc: t("guideStKilledDesc") },
    { st: "error", desc: t("guideStErrorDesc") }
  ];
  for (const r of stRows) {
    const item = el("div", "guide-legend-item");
    item.appendChild(el("span", `status-dot status-${r.st}`));
    const txt = el("div");
    txt.appendChild(el("span", "guide-legend-name", tStatus(r.st)));
    txt.appendChild(document.createTextNode(r.desc));
    item.appendChild(txt);
    stLegend.appendChild(item);
  }
  s3.appendChild(stLegend);
  dom.guideBody.appendChild(s3);

  // Section 4: Conflict Radar & IDE Jump (Live 8-IDE Detection Status)
  const s4 = el("section", "guide-section");
  s4.appendChild(el("h3", "guide-section-title", t("guideS4Title")));
  s4.appendChild(el("p", "guide-p", t("guideS4Body")));
  s4.appendChild(el("div", "guide-kv-label", t("guideIdeSectionLabel")));

  const ideListEl = el("div", "guide-ide-list");
  ideListEl.id = "guide-ide-list";
  const ideEntries = state.detectedIdes.length > 0 ? state.detectedIdes : buildDefaultIdeCatalog();
  for (const item of ideEntries) {
    const row = el("div", `guide-ide-row${item.installed ? " is-installed" : ""}`);
    row.setAttribute("data-guide-ide", item.id);
    const left = el("div", "guide-ide-left");
    left.appendChild(el("span", "guide-ide-name", item.label || IDE_DEFAULT_LABELS[item.id] || item.id));
    if (item.installed && item.binaryPath) {
      const pEl = el("span", "guide-ide-path mono", item.binaryPath);
      pEl.title = item.binaryPath;
      left.appendChild(pEl);
    }
    row.appendChild(left);
    const srcLabel = ideSourceLabel(item.source) || t("ideSourcePath");
    const badge = el(
      "span",
      `guide-ide-badge ${item.installed ? "is-installed" : "is-missing"}`,
      item.installed ? t("guideIdeDetected", { source: srcLabel }) : t("guideIdeNotInstalled")
    );
    row.appendChild(badge);
    ideListEl.appendChild(row);
  }
  s4.appendChild(ideListEl);
  s4.appendChild(el("div", "guide-note", t("guideIdeaNote")));
  dom.guideBody.appendChild(s4);
}

export function openGuideModal() {
  if (!dom.guideBackdrop) return;
  state.guideOpen = true;
  dom.guideBackdrop.hidden = false;
  if (dom.guideBtn) dom.guideBtn.setAttribute("aria-expanded", "true");
  if (dom.guideCloseBtn && typeof dom.guideCloseBtn.focus === "function") dom.guideCloseBtn.focus();
}

export function closeGuideModal() {
  if (!dom.guideBackdrop || !state.guideOpen) return;
  state.guideOpen = false;
  dom.guideBackdrop.hidden = true;
  if (dom.guideBtn) {
    dom.guideBtn.setAttribute("aria-expanded", "false");
    if (typeof dom.guideBtn.focus === "function") dom.guideBtn.focus();
  }
}
