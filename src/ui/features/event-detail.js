import { createActorButton } from "../components/actor-button.js";
import { el } from "../components/element.js";
import { createFullscreenToggleButton } from "../components/fullscreen-button.js";
import { dom } from "../core/dom.js";
import { sanitizeEventKind } from "../core/format.js";
import { buildMemberLookup } from "../core/selectors.js";
import { state } from "../core/state.js";
import { selectGraphNode } from "./swarm-pane.js";
import { closeEventDetail, copyEventText, focusEventInGraph, getEventKindLabel, selectTimelineEvent } from "./timeline.js";
import { t } from "../i18n/index.js";
import { setFullscreenPane, toggleFullscreenPane } from "../layout/fullscreen.js";

export function renderEventDetailPane(swarm, orderedEvents) {
  const prevBody = dom.eventDetailPane.querySelector(".event-detail-body");
  const prevSeq = dom.eventDetailPane.getAttribute("data-detail-seq");
  const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

  dom.eventDetailPane.replaceChildren();
  const allEvents = Array.isArray(swarm.events) ? swarm.events : [];

  if (state.selectedEventSeq === null) {
    if (state.fullscreenPane === "detail") {
      setFullscreenPane(null, { skipRender: true });
    }
    dom.eventDetailPane.removeAttribute("data-detail-seq");
    dom.eventDetailPane.hidden = true;
    dom.timelineBody.classList.remove("has-detail");
    return;
  }

  const ev = allEvents.find((x) => x && x.seq === state.selectedEventSeq) || null;
  if (!ev) {
    state.selectedEventSeq = null;
    if (state.fullscreenPane === "detail") {
      setFullscreenPane(null, { skipRender: true });
    }
    dom.eventDetailPane.removeAttribute("data-detail-seq");
    dom.eventDetailPane.hidden = true;
    dom.timelineBody.classList.remove("has-detail");
    return;
  }

  dom.eventDetailPane.setAttribute("data-detail-seq", String(ev.seq));

  dom.eventDetailPane.hidden = false;
  dom.timelineBody.classList.add("has-detail");

  const kind = sanitizeEventKind(ev.kind);

  const header = el("div", "event-detail-header");
  const ident = el("div", "event-detail-ident");
  ident.appendChild(el("span", "event-detail-label", t("eventDetailTitle")));
  ident.appendChild(el("span", "event-detail-seq mono tabular", `#${ev.seq}`));
  ident.appendChild(el("span", `ev-kind kind-${kind}`, getEventKindLabel(kind)));
  if (ev.time) ident.appendChild(el("span", "ev-time mono", ev.time));
  header.appendChild(ident);

  const navIdx = orderedEvents.findIndex((x) => x && x.seq === ev.seq);
  const actions = el("div", "event-detail-actions");

  const prevBtn = el("button", "ghost-btn mono", t("btnPrev"));
  prevBtn.type = "button";
  prevBtn.disabled = navIdx <= 0;
  prevBtn.addEventListener("click", () => {
    if (navIdx > 0) selectTimelineEvent(orderedEvents[navIdx - 1].seq, true);
  });
  actions.appendChild(prevBtn);

  const nextBtn = el("button", "ghost-btn mono", t("btnNext"));
  nextBtn.type = "button";
  nextBtn.disabled = navIdx < 0 || navIdx >= orderedEvents.length - 1;
  nextBtn.addEventListener("click", () => {
    if (navIdx >= 0 && navIdx < orderedEvents.length - 1) selectTimelineEvent(orderedEvents[navIdx + 1].seq, true);
  });
  actions.appendChild(nextBtn);

  const copyBtn = el("button", "ghost-btn", t("btnCopy"));
  copyBtn.type = "button";
  copyBtn.addEventListener("click", () => copyEventText(ev));
  actions.appendChild(copyBtn);

  const isDetailFs = state.fullscreenPane === "detail";
  actions.appendChild(createFullscreenToggleButton({
    id: "toggle-detail-fullscreen",
    isActive: isDetailFs,
    onToggle: () => toggleFullscreenPane("detail"),
  }));

  const closeBtn = el("button", "ghost-btn", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close event detail");
  closeBtn.addEventListener("click", () => closeEventDetail());
  actions.appendChild(closeBtn);

  dom.eventDetailPane.classList.toggle("is-fullscreen", isDetailFs);

  header.appendChild(actions);
  dom.eventDetailPane.appendChild(header);

  const meta = el("div", "event-detail-meta");
  const memberByName = buildMemberLookup(swarm);

  const routeRow = el("div", "event-detail-row");
  const fromBtn = createActorButton(ev.from || "?", memberByName, false, () => selectGraphNode(ev.from));
  routeRow.appendChild(fromBtn);
  routeRow.appendChild(el("span", "ev-arrow", "→"));

  const targets = Array.isArray(ev.targets) ? ev.targets : [];
  if (targets.length === 0) {
    routeRow.appendChild(el("span", "ev-time mono", t("boardTarget")));
  } else {
    for (const tg of targets) {
      const tBtn = createActorButton(
        tg,
        memberByName,
        true,
        tg !== "all" ? () => selectGraphNode(tg) : null
      );
      routeRow.appendChild(tBtn);
    }
  }

  const focusBtn = el("button", "ghost-btn", t("btnFocusGraph"));
  focusBtn.type = "button";
  focusBtn.style.marginLeft = "auto";
  focusBtn.addEventListener("click", () => focusEventInGraph(ev, swarm));
  routeRow.appendChild(focusBtn);
  meta.appendChild(routeRow);

  const outgoingRefs = Array.isArray(ev.refs) ? ev.refs : [];
  const reverseRefs = allEvents
    .filter((other) => other && other.seq !== ev.seq && Array.isArray(other.refs) && other.refs.includes(ev.seq))
    .map((other) => other.seq)
    .sort((a, b) => a - b);

  if (outgoingRefs.length > 0 || reverseRefs.length > 0) {
    const refsRow = el("div", "event-detail-row");
    if (outgoingRefs.length > 0) {
      refsRow.appendChild(el("span", "event-detail-label", t("labelRefs")));
      for (const rSeq of outgoingRefs) {
        const chip = el("button", "ev-ref-chip", `#${rSeq}`);
        chip.type = "button";
        chip.addEventListener("click", () => selectTimelineEvent(rSeq, true));
        refsRow.appendChild(chip);
      }
    }
    if (reverseRefs.length > 0) {
      const revLabel = el("span", "event-detail-label", t("labelReferencedBy"));
      if (outgoingRefs.length > 0) revLabel.style.marginLeft = "8px";
      refsRow.appendChild(revLabel);
      for (const rSeq of reverseRefs) {
        const chip = el("button", "ev-ref-chip", `#${rSeq}`);
        chip.type = "button";
        chip.addEventListener("click", () => selectTimelineEvent(rSeq, true));
        refsRow.appendChild(chip);
      }
    }
    meta.appendChild(refsRow);
  }

  dom.eventDetailPane.appendChild(meta);

  const fullText = (typeof ev.detail === "string" && ev.detail.length > 0)
    ? ev.detail
    : (ev.summary || t("emptyMessage"));
  const bodyPre = el("pre", "event-detail-body", fullText);
  dom.eventDetailPane.appendChild(bodyPre);
  if (prevSeq === String(ev.seq) && prevScrollTop > 0) {
    bodyPre.scrollTop = prevScrollTop;
  }
}
