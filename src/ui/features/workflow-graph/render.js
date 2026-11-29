import { svgEl } from "../../components/element.js";
import { appendRoleIconToSvgGroup } from "../../components/role-icon.js";
import { EDGE_STYLES, STATUS_COLORS } from "../../core/constants.js";
import { dom } from "../../core/dom.js";
import { normalizeFsPath, sanitizeEventKind, sanitizeStatus, shortBasename, truncateText } from "../../core/format.js";
import { getActiveRepoContext, getCoordinatorReceipt, getMemberAlertBadge, getVisibleSwarmEdges } from "../../core/selectors.js";
import { state } from "../../core/state.js";
import { clearGraphSelection, selectGraphEdge, selectGraphNode } from "../swarm-pane.js";
import { computeSwarmLayoutAndRoutes } from "./layout.js";
import { t, tStatus } from "../../i18n/index.js";

export function buildMemberSvgTooltip(member, boardHead) {
  const lines = [
    `Member: ${member.name} (${member.role})`,
    `Status: ${member.status} · phase=${member.phase || "?"} · wake=${member.wakeMode || "?"}`,
    `Workspace Mode: ${member.workspaceMode || "unknown"}`,
    `Steps: ${Number(member.stepCount || 0)} · Read cursor: #${Number(member.lastReadSeq || 0)} / #${Number(boardHead || 0)}`
  ];
  if (member.task) lines.push(`Task: ${member.task}`);
  if (member.model) {
    lines.push(
      member.desiredModel && member.desiredModel !== member.model
        ? `Model: ${member.model} -> switching to ${member.desiredModel}`
        : `Model: ${member.model}`
    );
  }
  if (member.matchedWorktreePath) lines.push(`Linked Worktree: ${member.matchedWorktreePath}`);
  if (Array.isArray(member.workspaces) && member.workspaces.length > 0) {
    lines.push(`Workspaces: ${member.workspaces.join(", ")}`);
  }
  return lines.join("\n");
}

export function renderSwarmGraph(snapshot, swarm) {
  dom.graphCanvasScroll.replaceChildren();
  const members = Array.isArray(swarm.members) ? swarm.members : [];
  const memberNames = new Set(members.map((m) => m && m.name).filter(Boolean));
  const allEdges = Array.isArray(swarm.edges) ? swarm.edges : [];
  const repoCtx = getActiveRepoContext(snapshot, swarm);
  const worktreesByPath = new Map();
  for (const wt of repoCtx.worktrees) {
    if (wt && wt.path) worktreesByPath.set(normalizeFsPath(wt.path), wt);
  }

  // Validate node selection before computing auto-revealed hub edges
  if (state.selectedNodeName && !memberNames.has(state.selectedNodeName)) {
    state.selectedNodeName = null;
  }

  const { visible: visibleEdges, coordName } = getVisibleSwarmEdges(swarm, memberNames);

  if (state.selectedEdgeId && !visibleEdges.some((e) => e.id === state.selectedEdgeId)) {
    state.selectedEdgeId = null;
  }

  const layout = computeSwarmLayoutAndRoutes(swarm, visibleEdges);
  state.lastGraphLayout = { width: layout.width, height: layout.height };
  const zoom = state.canvasFullscreen ? state.graphZoom : 1;
  const scaledW = Math.round(layout.width * zoom);
  const scaledH = Math.round(layout.height * zoom);

  const workingNames = new Set(
    members.filter((m) => m && sanitizeStatus(m.status) === "working").map((m) => m.name)
  );
  const hasAnyWorking = workingNames.size > 0;

  const selectedNode = state.selectedNodeName;
  const selectedEdge = state.selectedEdgeId
    ? visibleEdges.find((e) => e.id === state.selectedEdgeId) || null
    : null;
  const neighborNodes = new Set();
  const activeEdgeIds = new Set();

  if (selectedNode) {
    for (const e of visibleEdges) {
      if (e.from === selectedNode || e.to === selectedNode) {
        activeEdgeIds.add(e.id);
        if (e.from !== selectedNode) neighborNodes.add(e.from);
        if (e.to !== selectedNode) neighborNodes.add(e.to);
      }
    }
  } else if (selectedEdge) {
    activeEdgeIds.add(selectedEdge.id);
    neighborNodes.add(selectedEdge.from);
    neighborNodes.add(selectedEdge.to);
  }

  const hasFocus = Boolean(selectedNode || selectedEdge);
  dom.graphResetFocus.hidden = !hasFocus;

  const svg = svgEl("svg", {
    class: "swarm-svg",
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    width: scaledW,
    height: scaledH,
    role: "img",
    "aria-label": `Swarm collaboration graph for ${swarm.title || swarm.swarmId}`
  });

  // <defs>: subtle dot grid, working glow filters & per-kind arrowheads
  const defs = svgEl("defs");
  const pat = svgEl("pattern", { id: "swarm-dot-grid", width: 20, height: 20, patternUnits: "userSpaceOnUse" });
  pat.appendChild(svgEl("circle", { cx: 2, cy: 2, r: 1, fill: "#1a2335" }));
  defs.appendChild(pat);

  const workingFilter = svgEl("filter", {
    id: "working-glow",
    x: "-30%",
    y: "-30%",
    width: "160%",
    height: "160%"
  });
  workingFilter.appendChild(svgEl("feGaussianBlur", { in: "SourceAlpha", stdDeviation: "4", result: "blur" }));
  workingFilter.appendChild(svgEl("feFlood", { "flood-color": "#10b981", "flood-opacity": "0.55", result: "color" }));
  workingFilter.appendChild(svgEl("feComposite", { in: "color", in2: "blur", operator: "in", result: "glow" }));
  const workingMerge = svgEl("feMerge");
  workingMerge.appendChild(svgEl("feMergeNode", { in: "glow" }));
  workingMerge.appendChild(svgEl("feMergeNode", { in: "SourceGraphic" }));
  workingFilter.appendChild(workingMerge);
  defs.appendChild(workingFilter);

  const edgeFilter = svgEl("filter", {
    id: "edge-active-glow",
    x: "-20%",
    y: "-20%",
    width: "140%",
    height: "140%"
  });
  edgeFilter.appendChild(svgEl("feGaussianBlur", { stdDeviation: "2.2", result: "blur" }));
  const edgeMerge = svgEl("feMerge");
  edgeMerge.appendChild(svgEl("feMergeNode", { in: "blur" }));
  edgeMerge.appendChild(svgEl("feMergeNode", { in: "SourceGraphic" }));
  edgeFilter.appendChild(edgeMerge);
  defs.appendChild(edgeFilter);

  for (const [kind, style] of Object.entries(EDGE_STYLES)) {
    const marker = svgEl("marker", {
      id: `arrow-${kind}`,
      viewBox: "0 0 10 10",
      refX: 8.6,
      refY: 5,
      markerWidth: 6.2,
      markerHeight: 6.2,
      orient: "auto-start-reverse"
    });
    marker.appendChild(svgEl("path", { d: "M 0 1.3 L 9 5 L 0 8.7 z", fill: style.color }));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);

  // Background canvas (click clears focus)
  const bgRect = svgEl("rect", {
    class: "svg-canvas-bg",
    x: 0,
    y: 0,
    width: layout.width,
    height: layout.height,
    fill: "url(#swarm-dot-grid)"
  });
  bgRect.addEventListener("click", () => clearGraphSelection());
  svg.appendChild(bgRect);

  // Layer 1: Numbered Stage Swimlanes + Progression Chevrons + Bus Labels
  const lanesLayer = svgEl("g", { class: "svg-lanes-layer" });
  for (let i = 0; i < layout.laneRects.length; i++) {
    const lane = layout.laneRects[i];
    const lg = svgEl("g", { class: "svg-swimlane" });
    lg.appendChild(svgEl("title", null, lane.goal ? `${lane.stageNum} · ${lane.title}\n${lane.goal}` : lane.title));
    lg.appendChild(svgEl("rect", {
      x: lane.x,
      y: lane.y,
      width: lane.w,
      height: lane.h,
      rx: 10,
      ry: 10,
      fill: "rgba(15, 21, 33, 0.85)",
      stroke: "#233047",
      "stroke-width": 1
    }));

    // Stage number badge ("01", "02", ...)
    lg.appendChild(svgEl("rect", {
      x: lane.x + 12,
      y: lane.y + 10,
      width: 24,
      height: 17,
      rx: 4,
      fill: "rgba(56, 189, 248, 0.14)",
      stroke: "rgba(56, 189, 248, 0.35)",
      "stroke-width": 0.8
    }));
    lg.appendChild(svgEl("text", {
      x: lane.x + 24,
      y: lane.y + 22,
      "text-anchor": "middle",
      fill: "#38bdf8",
      "font-size": 9.5,
      "font-weight": 750,
      "font-family": "var(--font-mono)"
    }, lane.stageNum));

    lg.appendChild(svgEl("text", {
      x: lane.x + 42,
      y: lane.y + 22,
      fill: "#cbd5e1",
      "font-size": 11,
      "font-weight": 700,
      "font-family": "var(--font-sans)"
    }, truncateText(lane.title, 26)));

    if (lane.goal) {
      lg.appendChild(svgEl("text", {
        x: lane.x + 12,
        y: lane.y + 39,
        fill: "#64748b",
        "font-size": 10,
        "font-family": "var(--font-sans)"
      }, truncateText(lane.goal, 34)));
    }
    lanesLayer.appendChild(lg);

    // Stage progression chevron between adjacent columns
    if (i < layout.laneRects.length - 1) {
      const nextLane = layout.laneRects[i + 1];
      const midX = (lane.x + lane.w + nextLane.x) * 0.5;
      lanesLayer.appendChild(svgEl("text", {
        class: "svg-stage-chevron",
        x: midX.toFixed(1),
        y: (lane.y + 24).toFixed(1),
        "text-anchor": "middle",
        fill: "#3b4c68",
        "font-size": 18,
        "font-weight": 600,
        "font-family": "var(--font-sans)"
      }, "›"));
    }
  }

  // Subtle bus corridor hints when buses are active
  if (layout.topBusCount > 0) {
    lanesLayer.appendChild(svgEl("line", {
      x1: 20,
      y1: layout.row0Bottom + 8,
      x2: layout.width - 20,
      y2: layout.row0Bottom + 8,
      stroke: "#1c2638",
      "stroke-width": 1,
      "stroke-dasharray": "3 4"
    }));
  }
  if (layout.skipBusCount > 0) {
    lanesLayer.appendChild(svgEl("line", {
      x1: 20,
      y1: layout.maxLaneBottom + 10,
      x2: layout.width - 20,
      y2: layout.maxLaneBottom + 10,
      stroke: "#1c2638",
      "stroke-width": 1,
      "stroke-dasharray": "3 4"
    }));
    lanesLayer.appendChild(svgEl("text", {
      x: 22,
      y: layout.maxLaneBottom + 23,
      fill: "#475569",
      "font-size": 9,
      "font-weight": 650,
      "letter-spacing": "0.05em",
      "font-family": "var(--font-mono)"
    }, t("crossStageBus")));
  }
  svg.appendChild(lanesLayer);

  // Layer 2: Obstacle-Free Routed Collaboration Edges & Zero-Overlap Pills
  const edgesLayer = svgEl("g", { class: "svg-edges-layer" });
  for (const r of layout.routedEdges) {
    const edge = r.edge;
    const kind = sanitizeEventKind(edge.lastKind);
    const style = EDGE_STYLES[kind] || EDGE_STYLES.message;
    const isSelected = Boolean(selectedEdge && selectedEdge.id === edge.id);
    const isActive = activeEdgeIds.has(edge.id);
    const isDimmed = hasFocus && !isActive;
    const isWorkingEdge = Boolean(
      workingNames.has(edge.from) ||
      workingNames.has(edge.to) ||
      (hasAnyWorking && swarm.boardHead > 0 && edge.lastSeq === swarm.boardHead)
    );
    const isInactive = !isWorkingEdge && !isSelected && !isActive && !isDimmed;

    const eg = svgEl("g", {
      class: `svg-edge-group${isWorkingEdge ? " is-working-edge" : ""}${isInactive ? " is-inactive" : ""}${isSelected ? " is-selected" : ""}${isDimmed ? " is-dimmed" : ""}`,
      "data-edge-id": edge.id,
      "data-route-type": r.routeType,
      "data-working-edge": isWorkingEdge ? "true" : "false"
    });
    eg.appendChild(svgEl(
      "title",
      null,
      `${edge.from} -> ${edge.to} (${edge.count} post${edge.count === 1 ? "" : "s"}, last #${edge.lastSeq} ${kind})\n${edge.lastSummary || ""}`
    ));

    // Wide transparent hitbox
    eg.appendChild(svgEl("path", {
      d: r.d,
      fill: "none",
      stroke: "transparent",
      "stroke-width": 14
    }));

    const baseW = edge.isPeerHandoff ? style.peerWidth : style.width;
    const strokeW = (isWorkingEdge ? Math.max(2.6, baseW + 0.5) : baseW) + (isSelected ? 0.8 : 0);
    eg.appendChild(svgEl("path", {
      class: "svg-edge-path",
      d: r.d,
      fill: "none",
      stroke: style.color,
      "stroke-width": strokeW,
      "stroke-dasharray": style.dash || null,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "marker-end": `url(#arrow-${kind})`,
      opacity: isWorkingEdge || isActive || isSelected ? 1 : (hasFocus ? 0.32 : 0.92)
    }));

    if (isWorkingEdge || (swarm.boardHead > 0 && edge.lastSeq === swarm.boardHead)) {
      eg.appendChild(svgEl("path", {
        class: "edge-live-flow",
        d: r.d,
        fill: "none",
        stroke: isWorkingEdge ? "#ecfdf5" : "#ffffff",
        "stroke-width": isWorkingEdge ? 1.65 : 1.3,
        opacity: isWorkingEdge ? 0.88 : 0.72
      }));
    }

    eg.appendChild(svgEl("rect", {
      class: "svg-edge-pill",
      x: (r.lx - r.pw / 2).toFixed(1),
      y: (r.ly - r.ph / 2).toFixed(1),
      width: r.pw.toFixed(1),
      height: r.ph,
      rx: 8.5,
      ry: 8.5,
      fill: isWorkingEdge ? "#0c1f1c" : "#0b1019",
      stroke: style.color,
      "stroke-width": isSelected || isWorkingEdge ? 1.5 : 0.9,
      "stroke-opacity": isSelected || isWorkingEdge ? 1 : 0.75
    }));
    eg.appendChild(svgEl("text", {
      x: r.lx.toFixed(1),
      y: (r.ly + 3.4).toFixed(1),
      "text-anchor": "middle",
      fill: isWorkingEdge ? "#ecfdf5" : style.color,
      "font-size": 9.4,
      "font-weight": isWorkingEdge ? 750 : 650,
      "font-family": "var(--font-mono)"
    }, r.label));

    eg.addEventListener("click", (evt) => {
      evt.stopPropagation();
      selectGraphEdge(edge.id);
    });
    edgesLayer.appendChild(eg);
  }
  svg.appendChild(edgesLayer);

  // Layer 3: Hub Cards (Coordinator & Monitor Pill) + Stage Worker Cards
  const nodesLayer = svgEl("g", { class: "svg-nodes-layer" });
  for (const [name, box] of layout.nodes.entries()) {
    const m = box.member;
    const st = sanitizeStatus(m.status);
    const isWorking = st === "working";
    const stColor = STATUS_COLORS[st] || STATUS_COLORS.unknown;
    const isKilled = st === "killed" || Boolean(m.killed);
    const isSelected = selectedNode === name;
    const isNeighbor = neighborNodes.has(name);
    const isDimmed = hasFocus && !isSelected && !isNeighbor;
    const alertBadge = getMemberAlertBadge(m);
    const hasModelPending = Boolean(m.desiredModel && m.model && m.desiredModel !== m.model);

    const ng = svgEl("g", {
      class: `svg-node${box.isMonitor ? " is-monitor-pill" : ""}${isWorking ? " is-working" : ""}${isSelected ? " is-selected" : ""}${isNeighbor ? " is-neighbor" : ""}${isDimmed ? " is-dimmed" : ""}`,
      transform: `translate(${box.x}, ${box.y})`,
      "data-node-name": name,
      "data-node-status": st,
      "data-box-x": box.x,
      "data-box-y": box.y,
      "data-box-w": box.w,
      "data-box-h": box.h,
      tabindex: 0,
      role: "button",
      "aria-label": `${name} (${st})`
    });
    ng.appendChild(svgEl("title", null, buildMemberSvgTooltip(m, swarm.boardHead)));

    if (box.isMonitor) {
      // Compact Top-Right Monitor Utility Pill Badge
      const monStalls = allEdges
        .filter((e) => e && (e.from === name || e.to === name))
        .reduce((acc, e) => acc + Number(e.count || 0), 0);

      if (isWorking) {
        ng.appendChild(svgEl("rect", {
          class: "svg-working-ring",
          x: -2.5,
          y: -2.5,
          width: box.w + 5,
          height: box.h + 5,
          rx: 24,
          ry: 24,
          fill: "none",
          stroke: "#34d399",
          "stroke-width": 2.2
        }));
      }

      ng.appendChild(svgEl("rect", {
        class: "svg-node-bg",
        x: 0,
        y: 0,
        width: box.w,
        height: box.h,
        rx: 22,
        ry: 22,
        fill: isSelected ? "#241620" : (isWorking ? "#0f221f" : "#111723"),
        stroke: isSelected ? "#f87171" : (isWorking ? "#34d399" : (monStalls > 0 ? "rgba(248, 113, 113, 0.45)" : "#29364d")),
        "stroke-width": isSelected ? 1.8 : (isWorking ? 2.2 : 1),
        "stroke-dasharray": isSelected || isWorking ? null : "4 3",
        filter: isWorking ? "url(#working-glow)" : null
      }));
      if (isWorking) {
        ng.appendChild(svgEl("circle", {
          class: "svg-pulse-ring",
          cx: 14.5,
          cy: 22,
          r: 4.2,
          fill: "none",
          stroke: stColor,
          "stroke-width": 1.4
        }));
      }
      ng.appendChild(svgEl("circle", { cx: 14.5, cy: 22, r: 3.6, fill: stColor }));
      appendRoleIconToSvgGroup(ng, m.role, m.name, st, 22, 14.5, 15);

      const stallLabel = isWorking
        ? t("badgeWorkingLive")
        : (monStalls > 0
          ? t(monStalls === 1 ? "monitorStallSingle" : "monitorStallPlural", { n: monStalls })
          : t("monitorWatchdog"));
      const sw = Math.max(48, stallLabel.length * 6.2 + 12);
      const monTextAvailW = Math.max(38, box.w - sw - 16 - 41);
      const monMaxNameChars = Math.max(6, Math.floor(monTextAvailW / 6.6));
      const monSubText = `${tStatus(st)} · ${t("stepsShort", { n: Number(m.stepCount || 0) })}`;
      const monMaxSubChars = Math.max(7, Math.floor(monTextAvailW / 5.7));

      ng.appendChild(svgEl("text", {
        x: 41,
        y: 19,
        fill: "#e6edf7",
        "font-size": 11,
        "font-weight": 700,
        "font-family": "var(--font-sans)",
        "data-name-x": 41
      }, truncateText(m.name, monMaxNameChars)));
      ng.appendChild(svgEl("text", {
        x: 41,
        y: 33,
        fill: isWorking ? "#6ee7b7" : "#7c8ea6",
        "font-size": 9.5,
        "font-family": "var(--font-mono)"
      }, truncateText(monSubText, monMaxSubChars)));

      ng.appendChild(svgEl("rect", {
        x: box.w - sw - 10,
        y: 13,
        width: sw,
        height: 18,
        rx: 9,
        fill: isWorking ? "rgba(16, 185, 129, 0.24)" : (monStalls > 0 ? "rgba(239, 68, 68, 0.18)" : "#0a0d13"),
        stroke: isWorking ? "#34d399" : (monStalls > 0 ? "rgba(248, 113, 113, 0.5)" : "#233047"),
        "stroke-width": isWorking ? 1.1 : 0.8
      }));
      ng.appendChild(svgEl("text", {
        x: box.w - sw / 2 - 10,
        y: 25,
        "text-anchor": "middle",
        fill: isWorking ? "#6ee7b7" : (monStalls > 0 ? "#fecaca" : "#94a3b8"),
        "font-size": 9,
        "font-weight": isWorking ? 750 : 650,
        "font-family": "var(--font-mono)"
      }, stallLabel));
    } else {
      // Standard Card (Coordinator Hub or Stage Worker)
      const isCoord = box.isHub && !box.isMonitor;
      if (isWorking) {
        ng.appendChild(svgEl("rect", {
          class: "svg-working-ring",
          x: -2.5,
          y: -2.5,
          width: box.w + 5,
          height: box.h + 5,
          rx: 11.5,
          ry: 11.5,
          fill: "none",
          stroke: "#34d399",
          "stroke-width": 2.2
        }));
      }

      ng.appendChild(svgEl("rect", {
        class: "svg-node-bg",
        x: 0,
        y: 0,
        width: box.w,
        height: box.h,
        rx: 9,
        ry: 9,
        fill: isSelected ? "#16243a" : (isWorking ? "#0f1923" : (isCoord ? "#141b2c" : "#121824")),
        stroke: isSelected ? "#38bdf8" : (isWorking ? "#34d399" : (isNeighbor ? "#fbbf24" : (isCoord ? "rgba(139, 92, 246, 0.55)" : "#26334a"))),
        "stroke-width": isSelected ? 2.2 : (isWorking ? 2.2 : (isCoord ? 1.2 : 1)),
        opacity: isKilled ? 0.72 : 1,
        filter: isWorking ? "url(#working-glow)" : null
      }));

      if (isWorking) {
        ng.appendChild(svgEl("rect", {
          class: "svg-working-tint",
          x: 0.8,
          y: 0.8,
          width: box.w - 1.6,
          height: box.h - 1.6,
          rx: 8.2,
          ry: 8.2,
          fill: "rgba(16, 185, 129, 0.12)",
          "pointer-events": "none"
        }));
      }

      // Left status accent stripe
      ng.appendChild(svgEl("rect", {
        x: 1,
        y: 7,
        width: isWorking ? 4.5 : 3.5,
        height: box.h - 14,
        rx: 2,
        fill: stColor
      }));

      // Status dot (+ pulse ring for working)
      if (isWorking) {
        ng.appendChild(svgEl("circle", {
          class: "svg-pulse-ring",
          cx: 15,
          cy: 19,
          r: 4.5,
          fill: "none",
          stroke: stColor,
          "stroke-width": 1.5
        }));
      }
      ng.appendChild(svgEl("circle", { cx: 15, cy: 19, r: 3.8, fill: stColor }));

      // Swarm Role Vector Icon (Queen Bee 18x18 on coordinator, Worker Bee 16x16 on workers)
      const iconSize = isCoord ? 18 : 16;
      const iconX = isCoord ? 23 : 22;
      const iconY = isCoord ? 10 : 11;
      const nameX = iconX + iconSize + 4;
      appendRoleIconToSvgGroup(ng, isCoord ? "coordinator" : m.role, m.name, st, iconX, iconY, iconSize);

      // Top-right chip: Prominent live WORKING / 运行中 pill when working, else workspaceMode / hub
      let topRightChipW = 34;
      if (isWorking) {
        const liveText = t("badgeWorkingLive");
        const isCjk = /[^\x00-\x7f]/.test(liveText);
        const textW = liveText.length * (isCjk ? 9.5 : 6.1);
        topRightChipW = Math.max(54, Math.ceil(textW + 22));
        const pillX = box.w - topRightChipW - 8;
        ng.appendChild(svgEl("rect", {
          class: "svg-working-badge",
          x: pillX,
          y: 9,
          width: topRightChipW,
          height: 18,
          rx: 9,
          fill: "rgba(16, 185, 129, 0.24)",
          stroke: "#34d399",
          "stroke-width": 1.15
        }));
        ng.appendChild(svgEl("circle", {
          class: "svg-pulse-ring",
          cx: pillX + 9,
          cy: 18,
          r: 3.4,
          fill: "none",
          stroke: "#34d399",
          "stroke-width": 1.2
        }));
        ng.appendChild(svgEl("circle", {
          cx: pillX + 9,
          cy: 18,
          r: 2.8,
          fill: "#34d399"
        }));
        ng.appendChild(svgEl("text", {
          x: pillX + 16 + (topRightChipW - 18) / 2,
          y: 21.2,
          "text-anchor": "middle",
          fill: "#a7f3d0",
          "font-size": 8.8,
          "font-weight": 800,
          "letter-spacing": isCjk ? "0.02em" : "0.05em",
          "font-family": isCjk ? "var(--font-sans)" : "var(--font-mono)"
        }, liveText));
      } else {
        const wsMode = isCoord
          ? "hub"
          : (m.workspaceMode && m.workspaceMode !== "unknown" ? m.workspaceMode : m.role);
        topRightChipW = Math.max(34, wsMode.length * 5.8 + 10);
        ng.appendChild(svgEl("rect", {
          x: box.w - topRightChipW - 8,
          y: 10,
          width: topRightChipW,
          height: 16,
          rx: 4,
          fill: isCoord ? "rgba(139, 92, 246, 0.16)" : "#0a0d13",
          stroke: isCoord ? "rgba(167, 139, 250, 0.45)" : (wsMode === "share" || wsMode === "branch" ? "rgba(56, 189, 248, 0.45)" : "#233047"),
          "stroke-width": 0.9
        }));
        ng.appendChild(svgEl("text", {
          x: box.w - topRightChipW / 2 - 8,
          y: 21,
          "text-anchor": "middle",
          fill: isCoord ? "#c4b5fd" : (wsMode === "share" || wsMode === "branch" ? "#38bdf8" : "#94a3b8"),
          "font-size": 9,
          "font-weight": 600,
          "font-family": "var(--font-mono)"
        }, wsMode));
      }

      // Roster name (truncated cleanly against icon + top-right badge width — zero overlap)
      const nameRightLimit = box.w - topRightChipW - (hasModelPending ? 22 : 12);
      const maxNameChars = Math.max(6, Math.floor((nameRightLimit - nameX) / 6.9));
      ng.appendChild(svgEl("text", {
        x: nameX,
        y: 23,
        fill: isKilled ? "#8b9bb4" : (isWorking ? "#ecfdf5" : "#e6edf7"),
        "font-size": 12,
        "font-weight": 700,
        "font-family": "var(--font-sans)",
        "text-decoration": isKilled ? "line-through" : null,
        "data-name-x": nameX,
        "data-right-limit": nameRightLimit
      }, truncateText(m.name, maxNameChars)));

      if (hasModelPending) {
        ng.appendChild(svgEl("circle", { cx: box.w - topRightChipW - 15, cy: 18, r: 3, fill: "#fbbf24" }));
      }

      // Row 2: 1-line truncated task
      const taskText = m.task
        ? truncateText(m.task, isCoord ? 34 : 30)
        : (isCoord ? t("coordDefaultTask") : t("workerDefaultTask"));
      ng.appendChild(svgEl("text", {
        x: 13,
        y: isCoord ? 43 : 45,
        fill: "#9aa8bd",
        "font-size": 10.5,
        "font-family": "var(--font-sans)"
      }, taskText));

      // Row 3 Footer: steps + optional branch + Coordinator receipt chip / quiet alert badge
      const footY = isCoord ? 59 : 70;
      const stepsText = t("stepsShort", { n: Number(m.stepCount || 0) });
      ng.appendChild(svgEl("text", {
        x: 13,
        y: footY,
        fill: "#66758c",
        "font-size": 9.8,
        "font-family": "var(--font-mono)"
      }, stepsText));

      let rightCursor = box.w - 8;

      if (alertBadge) {
        const bw = Math.max(46, alertBadge.text.length * 5.7 + 10);
        const bx = rightCursor - bw;
        ng.appendChild(svgEl("rect", {
          x: bx,
          y: footY - 11,
          width: bw,
          height: 16,
          rx: 8,
          fill: alertBadge.kind === "stalled" ? "rgba(239, 68, 68, 0.2)" : "rgba(245, 158, 11, 0.2)",
          stroke: alertBadge.kind === "stalled" ? "#f87171" : "#f59e0b",
          "stroke-width": 0.9
        }));
        ng.appendChild(svgEl("text", {
          x: bx + bw / 2,
          y: footY,
          "text-anchor": "middle",
          fill: alertBadge.kind === "stalled" ? "#fecaca" : "#fde68a",
          "font-size": 9,
          "font-weight": 700,
          "font-family": "var(--font-mono)"
        }, alertBadge.text));
        rightCursor = bx - 5;
      }

      const receipt = !isCoord ? getCoordinatorReceipt(m, allEdges, coordName) : null;
      if (receipt) {
        const rw = Math.max(46, receipt.text.length * 5.6 + 10);
        if (rightCursor - rw >= 68) {
          const rx = rightCursor - rw;
          const rStyle = receipt.tone === "done" || receipt.tone === "working"
            ? { fill: "rgba(16, 185, 129, 0.14)", stroke: "rgba(52, 211, 153, 0.45)", text: "#6ee7b7" }
            : receipt.tone === "brief"
              ? { fill: "rgba(56, 189, 248, 0.12)", stroke: "rgba(56, 189, 248, 0.4)", text: "#7dd3fc" }
              : { fill: "rgba(100, 116, 139, 0.16)", stroke: "rgba(148, 163, 184, 0.35)", text: "#94a3b8" };
          ng.appendChild(svgEl("rect", {
            x: rx,
            y: footY - 11,
            width: rw,
            height: 16,
            rx: 8,
            fill: rStyle.fill,
            stroke: rStyle.stroke,
            "stroke-width": 0.85
          }));
          ng.appendChild(svgEl("text", {
            x: rx + rw / 2,
            y: footY,
            "text-anchor": "middle",
            fill: rStyle.text,
            "font-size": 8.9,
            "font-weight": 650,
            "font-family": "var(--font-mono)"
          }, receipt.text));
          rightCursor = rx - 6;
        }
      }

      // Linked worktree branch indicator if room remains cleanly between steps & right chips
      if (m.matchedWorktreePath) {
        const branchStartX = 13 + stepsText.length * 5.8 + 8;
        const availW = rightCursor - branchStartX;
        if (availW >= 42) {
          const linkedWt = worktreesByPath.get(normalizeFsPath(m.matchedWorktreePath));
          const branchText = linkedWt ? (linkedWt.branch || linkedWt.name) : shortBasename(m.matchedWorktreePath);
          const maxChars = Math.max(4, Math.floor((availW - 12) / 5.7));
          ng.appendChild(svgEl("text", {
            x: branchStartX.toFixed(1),
            y: footY,
            fill: "#38bdf8",
            "font-size": 9.4,
            "font-family": "var(--font-mono)"
          }, `⎇ ${truncateText(branchText, maxChars)}`));
        }
      }
    }

    ng.addEventListener("click", (evt) => {
      evt.stopPropagation();
      selectGraphNode(name);
    });
    ng.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        selectGraphNode(name);
      }
    });
    nodesLayer.appendChild(ng);
  }
  svg.appendChild(nodesLayer);

  dom.graphCanvasScroll.appendChild(svg);
}
