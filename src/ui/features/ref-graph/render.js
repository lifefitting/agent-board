import { el, svgEl } from "../../components/element.js";
import { appendRoleIconToSvgGroup } from "../../components/role-icon.js";
import { REF_KIND_COLORS } from "../../core/constants.js";
import { dom } from "../../core/dom.js";
import { sanitizeEventKind, truncateText } from "../../core/format.js";
import { buildMemberLookup } from "../../core/selectors.js";
import { state } from "../../core/state.js";
import { computeRefGraphLayout, computeRefLineage } from "./layout.js";
import { closeEventDetail, getEventKindLabel, selectTimelineEvent } from "../timeline.js";
import { t } from "../../i18n/index.js";

export function renderRefGraph(swarm, filteredEvents) {
  if (!dom.refGraphScroll) return;
  dom.refGraphScroll.replaceChildren();

  const layout = computeRefGraphLayout(filteredEvents, state.hideIsolatedRefs);
  const memberByName = buildMemberLookup(swarm);

  if (dom.timelineHideIsolated) {
    dom.timelineHideIsolated.hidden = state.timelineViewMode !== "refs" || layout.isolatedCount === 0;
    dom.timelineHideIsolated.setAttribute("aria-pressed", layout.effectiveHideIsolated ? "true" : "false");
    dom.timelineHideIsolated.textContent = layout.effectiveHideIsolated
      ? t("tlShowIsolated", { n: layout.isolatedCount })
      : t("tlHideIsolated", { n: layout.isolatedCount });
    dom.timelineHideIsolated.disabled = layout.chainCount === 0;
  }

  if (dom.refGraphSummary) {
    dom.refGraphSummary.textContent = layout.edgeCount > 0
      ? t("refGraphMeta", { chains: layout.chainCount, edges: layout.edgeCount })
      : t("refGraphMetaNoRefs", { n: filteredEvents.length });
  }

  if (layout.nodeBoxes.size === 0) {
    state.lastRefGraphLayout = null;
    const empty = el("div", "state-card");
    empty.style.margin = "10px 14px";
    empty.appendChild(el("div", "state-card-title", t("noMatchingEventsTitle")));
    empty.appendChild(el("div", "state-card-desc", t("noFilteredEventsDesc")));
    dom.refGraphScroll.appendChild(empty);
    return new Set();
  }

  const selSeq = state.selectedEventSeq !== null && layout.nodeBoxes.has(state.selectedEventSeq)
    ? state.selectedEventSeq
    : null;
  const { ancestors, descendants } = computeRefLineage(selSeq, layout.parentsOf, layout.childrenOf);
  const hasLineage = selSeq !== null;

  state.lastRefGraphLayout = { width: layout.width, height: layout.height };
  const refZoom = state.timelineFullscreen ? state.refGraphZoom : 1;
  const scaledW = Math.round(layout.width * refZoom);
  const scaledH = Math.round(layout.height * refZoom);

  const svg = svgEl("svg", {
    class: "ref-svg",
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    width: scaledW,
    height: scaledH,
    role: "img",
    "aria-label": "Causal Reference Graph"
  });

  const defs = svgEl("defs");
  const pat = svgEl("pattern", { id: "ref-dot-grid", width: 20, height: 20, patternUnits: "userSpaceOnUse" });
  pat.appendChild(svgEl("circle", { cx: 2, cy: 2, r: 0.9, fill: "#182133" }));
  defs.appendChild(pat);

  const arrowConfigs = [
    { id: "ref-arrow-default", color: "#64748b" },
    { id: "ref-arrow-upstream", color: "#38bdf8" },
    { id: "ref-arrow-downstream", color: "#34d399" }
  ];
  for (const ac of arrowConfigs) {
    const marker = svgEl("marker", {
      id: ac.id,
      viewBox: "0 0 10 10",
      refX: 8.5,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: "auto"
    });
    marker.appendChild(svgEl("path", { d: "M 0 1.4 L 9 5 L 0 8.6 z", fill: ac.color }));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);

  const bg = svgEl("rect", {
    x: 0,
    y: 0,
    width: layout.width,
    height: layout.height,
    fill: "url(#ref-dot-grid)"
  });
  bg.addEventListener("click", () => closeEventDetail());
  svg.appendChild(bg);

  // Layer 1: Causal Chain & Isolated Band Containers
  const bandsLayer = svgEl("g", { class: "ref-bands-layer" });
  for (const band of layout.bands) {
    const isIso = band.kind === "isolated";
    bandsLayer.appendChild(svgEl("rect", {
      x: band.x,
      y: band.y,
      width: band.w,
      height: band.h,
      rx: 9,
      ry: 9,
      fill: isIso ? "rgba(15, 21, 33, 0.55)" : "rgba(15, 22, 35, 0.82)",
      stroke: isIso ? "#1e293b" : "#24324a",
      "stroke-width": 1,
      "stroke-dasharray": isIso ? "4 3" : null
    }));
    const titleStr = isIso
      ? t("refIsolatedHeader", { n: band.count })
      : t("refChainHeader", { min: band.minSeq, max: band.maxSeq, n: band.count });
    bandsLayer.appendChild(svgEl("text", {
      x: band.x + 14,
      y: band.y + 19,
      fill: isIso ? "#7c8ea6" : "#93c5fd",
      "font-size": 10.5,
      "font-weight": 700,
      "font-family": "var(--font-mono)"
    }, titleStr));
  }
  svg.appendChild(bandsLayer);

  // Layer 2: Obstacle-Free Causal Reference Edges (refSeq -> event.seq)
  const edgesLayer = svgEl("g", { class: "ref-edges-layer" });
  for (const r of layout.routedEdges) {
    const e = r.edge;
    let edgeLineage = "default";
    if (hasLineage) {
      const inUp = ancestors.has(e.from) && (e.to === selSeq || ancestors.has(e.to));
      const inDown = (e.from === selSeq || descendants.has(e.from)) && descendants.has(e.to);
      if (inUp) edgeLineage = "upstream";
      else if (inDown) edgeLineage = "downstream";
      else edgeLineage = "dimmed";
    }

    const isDirectEdge = hasLineage && (
      (edgeLineage === "upstream" && e.to === selSeq) ||
      (edgeLineage === "downstream" && e.from === selSeq)
    );
    const isTransitiveEdge = hasLineage && (edgeLineage === "upstream" || edgeLineage === "downstream") && !isDirectEdge;
    const edgeHop = isDirectEdge ? "direct" : (isTransitiveEdge ? "transitive" : "none");

    const strokeColor = edgeLineage === "upstream"
      ? "#38bdf8"
      : (edgeLineage === "downstream" ? "#34d399" : "#64748b");
    const markerId = edgeLineage === "upstream"
      ? "ref-arrow-upstream"
      : (edgeLineage === "downstream" ? "ref-arrow-downstream" : "ref-arrow-default");

    const fromBox = layout.nodeBoxes.get(e.from);
    const toBox = layout.nodeBoxes.get(e.to);
    const fromEv = fromBox && fromBox.event;
    const toEv = toBox && toBox.event;
    const tipHeader = t("refEdgeTooltip", {
      to: e.to,
      from: e.from,
      fromActor: (fromEv && fromEv.from) || "?",
      toActor: (toEv && toEv.from) || "?"
    });
    const tipText = fromEv && fromEv.summary ? `${tipHeader}\n#${e.from}: ${fromEv.summary}` : tipHeader;

    const eg = svgEl("g", {
      class: `ref-edge${edgeLineage !== "default" ? ` is-${edgeLineage}` : ""}${isDirectEdge ? " is-direct" : ""}${isTransitiveEdge ? " is-transitive" : ""}`,
      "data-ref-edge": e.id,
      "data-route-type": r.routeType,
      "data-edge-lineage": edgeLineage,
      "data-edge-hop": edgeHop
    });
    eg.appendChild(svgEl("title", null, tipText));
    eg.appendChild(svgEl("path", {
      d: r.d,
      fill: "none",
      stroke: "transparent",
      "stroke-width": 10
    }));
    eg.appendChild(svgEl("path", {
      class: "ref-edge-path",
      d: r.d,
      fill: "none",
      stroke: strokeColor,
      "stroke-width": isDirectEdge ? 2.4 : (isTransitiveEdge ? 1.6 : (edgeLineage === "dimmed" ? 1.4 : 1.5)),
      "stroke-dasharray": isTransitiveEdge ? "5 3" : null,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "marker-end": `url(#${markerId})`,
      opacity: edgeLineage === "dimmed" ? 0.24 : (isTransitiveEdge ? 0.78 : (isDirectEdge ? 0.96 : 0.92))
    }));
    edgesLayer.appendChild(eg);
  }
  svg.appendChild(edgesLayer);

  // Layer 3: Compact Event Node Cards (with Bee Role Icon)
  const nodesLayer = svgEl("g", { class: "ref-nodes-layer" });
  for (const box of layout.nodeBoxes.values()) {
    const ev = box.event;
    const kind = sanitizeEventKind(ev.kind);
    const kStyle = REF_KIND_COLORS[kind] || REF_KIND_COLORS.message;
    const fromMember = memberByName.get(ev.from);
    const fromRole = fromMember ? fromMember.role : "worker";
    const fromStatus = fromMember ? fromMember.status : "idle";

    let lineage = "default";
    if (hasLineage) {
      if (box.seq === selSeq) lineage = "selected";
      else if (ancestors.has(box.seq)) lineage = "upstream";
      else if (descendants.has(box.seq)) lineage = "downstream";
      else lineage = "dimmed";
    }

    const cardFill = lineage === "selected"
      ? "#16263d"
      : (lineage === "upstream" ? "#102133" : (lineage === "downstream" ? "#0f2421" : "#121824"));
    const cardStroke = lineage === "selected"
      ? "#f8fafc"
      : (lineage === "upstream" ? "#38bdf8" : (lineage === "downstream" ? "#34d399" : "#26334a"));

    const ng = svgEl("g", {
      class: `ref-node${lineage !== "default" ? ` is-${lineage}` : ""}`,
      transform: `translate(${box.x}, ${box.y})`,
      "data-ref-seq": String(box.seq),
      "data-lineage": lineage,
      "data-box-x": box.x,
      "data-box-y": box.y,
      "data-box-w": box.w,
      "data-box-h": box.h,
      role: "button",
      tabindex: 0,
      "aria-label": `#${box.seq} ${ev.from || "?"} ${ev.summary || ""}`
    });
    ng.appendChild(svgEl("title", null, `#${box.seq} [${kind}] ${ev.from || "?"} -> ${(ev.targets || []).join(", ") || "board"}\n${ev.summary || ""}`));

    ng.appendChild(svgEl("rect", {
      class: "ref-node-bg",
      x: 0,
      y: 0,
      width: box.w,
      height: box.h,
      rx: 8,
      ry: 8,
      fill: cardFill,
      stroke: cardStroke,
      "stroke-width": lineage === "selected" ? 2.2 : (lineage === "upstream" || lineage === "downstream" ? 1.9 : 1)
    }));

    // Left accent bar colored by event kind
    ng.appendChild(svgEl("rect", {
      x: 1,
      y: 6,
      width: 3,
      height: box.h - 12,
      rx: 1.5,
      fill: kStyle.stroke
    }));

    // Row 1: #seq + kind pill + Bee role icon on top-right
    const seqText = `#${box.seq}`;
    ng.appendChild(svgEl("text", {
      x: 10,
      y: 17.5,
      fill: "#f1f5f9",
      "font-size": 11,
      "font-weight": 750,
      "font-family": "var(--font-mono)"
    }, seqText));

    const kindText = getEventKindLabel(kind);
    const isCjkKind = /[^\x00-\x7f]/.test(kindText);
    const kpX = 10 + seqText.length * 6.8 + 6;
    const kpW = Math.max(30, Math.ceil(kindText.length * (isCjkKind ? 9 : 5.8) + 10));
    ng.appendChild(svgEl("rect", {
      x: kpX,
      y: 7,
      width: kpW,
      height: 14,
      rx: 4,
      fill: kStyle.fill,
      stroke: kStyle.stroke,
      "stroke-width": 0.8
    }));
    ng.appendChild(svgEl("text", {
      x: kpX + kpW / 2,
      y: 16.8,
      "text-anchor": "middle",
      fill: kStyle.text,
      "font-size": 8.4,
      "font-weight": 700,
      "font-family": isCjkKind ? "var(--font-sans)" : "var(--font-mono)"
    }, kindText));

    // Bee role icon for sender (`from`) on top-right
    appendRoleIconToSvgGroup(ng, fromRole, ev.from || "worker", fromStatus, box.w - 22, 6, 14);

    // Row 2: concise from -> target + fan-in/fan-out counts
    const fanParts = [];
    if (box.fanIn > 0) fanParts.push(`←${box.fanIn}`);
    if (box.fanOut > 0) fanParts.push(`→${box.fanOut}`);
    const fanLabel = fanParts.join(" ");
    const fanW = fanLabel ? fanLabel.length * 5.6 + 8 : 0;
    const targets = Array.isArray(ev.targets) ? ev.targets : [];
    const tgtStr = targets.length > 0 ? `@${targets[0]}${targets.length > 1 ? `+${targets.length - 1}` : ""}` : t("boardTarget");
    const routeStr = `${ev.from || "?"} → ${tgtStr}`;
    const maxRouteChars = Math.max(10, Math.floor((box.w - 18 - fanW) / 5.7));

    ng.appendChild(svgEl("text", {
      x: 10,
      y: 35.5,
      fill: "#cbd5e1",
      "font-size": 9.8,
      "font-weight": 600,
      "font-family": "var(--font-mono)"
    }, truncateText(routeStr, maxRouteChars)));

    if (fanLabel) {
      ng.appendChild(svgEl("text", {
        x: box.w - 8,
        y: 35.5,
        "text-anchor": "end",
        fill: "#7dd3fc",
        "font-size": 9,
        "font-weight": 700,
        "font-family": "var(--font-mono)"
      }, fanLabel));
    }

    // Row 3: 1-line truncated summary
    ng.appendChild(svgEl("text", {
      x: 10,
      y: 52,
      fill: "#8b9bb4",
      "font-size": 9.5,
      "font-family": "var(--font-sans)"
    }, truncateText(ev.summary || t("emptyMessage"), 24)));

    ng.addEventListener("click", (evt) => {
      evt.stopPropagation();
      selectTimelineEvent(box.seq, false);
    });
    ng.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        selectTimelineEvent(box.seq, false);
      }
    });
    nodesLayer.appendChild(ng);
  }
  svg.appendChild(nodesLayer);

  dom.refGraphScroll.appendChild(svg);
  return new Set(layout.nodeBoxes.keys());
}
