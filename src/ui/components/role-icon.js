import { svgEl } from "./element.js";
import { sanitizeStatus } from "../core/format.js";

export function resolveRoleIconKind(role, name) {
  const n = String(name || "").trim().toLowerCase();
  const r = String(role || "").trim().toLowerCase();
  if (r === "coordinator" || n === "coordinator" || n.startsWith("coordinator-")) return "queen";
  if (n === "monitor" || n.startsWith("monitor-")) return "monitor";
  if (r === "standalone") return "standalone";
  return "worker";
}

export function getRoleIconSpecs(kind, status) {
  const st = sanitizeStatus(status);
  const isWorking = st === "working";
  const isKilled = st === "killed";

  if (kind === "queen") {
    const wingFill = isWorking ? "rgba(52, 211, 153, 0.34)" : "rgba(254, 243, 199, 0.28)";
    const wingStroke = isWorking ? "#6ee7b7" : "#fde68a";
    return [
      // Royal 3-pointed crown on top
      { tag: "path", d: "M7.2 6.8 L6.2 2.4 L9.6 4.6 L12 1.6 L14.4 4.6 L17.8 2.4 L16.8 6.8 Z", fill: isKilled ? "#94a3b8" : "#fbbf24", stroke: isKilled ? "#cbd5e1" : "#fef3c7", "stroke-width": "0.9", "stroke-linejoin": "round" },
      { tag: "circle", cx: "12", cy: "4.8", r: "0.85", fill: "#fffbeb" },
      // Translucent wings
      { tag: "ellipse", class: "role-icon-wing", cx: "6.1", cy: "11.6", rx: "4.2", ry: "2.35", transform: "rotate(-24 6.1 11.6)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
      { tag: "ellipse", class: "role-icon-wing", cx: "17.9", cy: "11.6", rx: "4.2", ry: "2.35", transform: "rotate(24 17.9 11.6)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
      // Head & golden-amber abdomen
      { tag: "circle", cx: "12", cy: "9.4", r: "2.7", fill: isKilled ? "#64748b" : "#f59e0b", stroke: isKilled ? "#94a3b8" : "#fde68a", "stroke-width": "0.7" },
      { tag: "ellipse", cx: "12", cy: "15.8", rx: "4.5", ry: "5.4", fill: isKilled ? "#64748b" : "#fbbf24", stroke: isKilled ? "#475569" : "#b45309", "stroke-width": "0.8" },
      // Dark stripes
      { tag: "path", d: "M8.1 13.8 Q12 14.9 15.9 13.8", stroke: "#18181b", "stroke-width": "1.7", "stroke-linecap": "round" },
      { tag: "path", d: "M7.8 16.6 Q12 17.7 16.2 16.6", stroke: "#18181b", "stroke-width": "1.7", "stroke-linecap": "round" },
      { tag: "path", d: "M9.1 19.2 Q12 20.0 14.9 19.2", stroke: "#18181b", "stroke-width": "1.45", "stroke-linecap": "round" },
      // Stinger
      { tag: "path", d: "M12 21.1 L12 22.8", stroke: isKilled ? "#64748b" : "#f59e0b", "stroke-width": "1.3", "stroke-linecap": "round" }
    ];
  }

  if (kind === "monitor") {
    const wingFill = isWorking ? "rgba(52, 211, 153, 0.34)" : "rgba(196, 181, 253, 0.26)";
    const wingStroke = isWorking ? "#6ee7b7" : "#a78bfa";
    return [
      // Radar antennae + arc
      { tag: "path", d: "M9.6 5.9 L8.0 3.3 M14.4 5.9 L16.0 3.3", stroke: "#c4b5fd", "stroke-width": "1.2", "stroke-linecap": "round" },
      { tag: "path", d: "M8.2 2.7 Q12 0.7 15.8 2.7", stroke: "#f472b6", "stroke-width": "1.2", "stroke-linecap": "round" },
      // Wings
      { tag: "ellipse", class: "role-icon-wing", cx: "5.9", cy: "11.5", rx: "4.2", ry: "2.2", transform: "rotate(-22 5.9 11.5)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
      { tag: "ellipse", class: "role-icon-wing", cx: "18.1", cy: "11.5", rx: "4.2", ry: "2.2", transform: "rotate(22 18.1 11.5)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
      // Head with rose radar eye
      { tag: "circle", cx: "12", cy: "8.5", r: "2.9", fill: isKilled ? "#64748b" : "#8b5cf6", stroke: "#ddd6fe", "stroke-width": "0.7" },
      { tag: "circle", cx: "12", cy: "8.5", r: "1.2", fill: isWorking ? "#6ee7b7" : "#fda4af" },
      // Sentinel body & stripes
      { tag: "ellipse", cx: "12", cy: "15.4", rx: "4.3", ry: "5.1", fill: isKilled ? "#64748b" : "#a78bfa", stroke: "#6d28d9", "stroke-width": "0.8" },
      { tag: "path", d: "M8.3 13.7 Q12 14.7 15.7 13.7", stroke: "#1e1b4b", "stroke-width": "1.65", "stroke-linecap": "round" },
      { tag: "path", d: "M8.1 16.5 Q12 17.5 15.9 16.5", stroke: "#1e1b4b", "stroke-width": "1.65", "stroke-linecap": "round" },
      { tag: "path", d: "M12 20.5 L12 22.4", stroke: "#f472b6", "stroke-width": "1.3", "stroke-linecap": "round" }
    ];
  }

  if (kind === "standalone") {
    return [
      { tag: "polygon", points: "12,2.4 20.3,7.2 20.3,16.8 12,21.6 3.7,16.8 3.7,7.2", fill: "rgba(148, 163, 184, 0.14)", stroke: isWorking ? "#34d399" : "#94a3b8", "stroke-width": "1.5", "stroke-linejoin": "round" },
      { tag: "polygon", points: "12,6.4 16.8,9.2 16.8,14.8 12,17.6 7.2,14.8 7.2,9.2", fill: isWorking ? "rgba(16, 185, 129, 0.2)" : "rgba(56, 189, 248, 0.14)", stroke: isWorking ? "#6ee7b7" : "#7dd3fc", "stroke-width": "1.1", "stroke-linejoin": "round" },
      { tag: "circle", cx: "12", cy: "12", r: "2.1", fill: isWorking ? "#34d399" : "#cbd5e1" }
    ];
  }

  // Default: Worker Bee (工蜂)
  const wingFill = isWorking ? "rgba(52, 211, 153, 0.36)" : "rgba(226, 232, 240, 0.26)";
  const wingStroke = isWorking ? "#6ee7b7" : "#cbd5e1";
  return [
    // Tiny antennae
    { tag: "path", d: "M10.2 6.5 Q8.8 4.1 7.2 3.7 M13.8 6.5 Q15.2 4.1 16.8 3.7", stroke: isKilled ? "#94a3b8" : "#fcd34d", "stroke-width": "1.25", "stroke-linecap": "round" },
    { tag: "circle", cx: "7.0", cy: "3.7", r: "0.9", fill: isKilled ? "#94a3b8" : "#fde68a" },
    { tag: "circle", cx: "17.0", cy: "3.7", r: "0.9", fill: isKilled ? "#94a3b8" : "#fde68a" },
    // Translucent wings
    { tag: "ellipse", class: "role-icon-wing", cx: "5.9", cy: "11.2", rx: "4.3", ry: "2.35", transform: "rotate(-22 5.9 11.2)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
    { tag: "ellipse", class: "role-icon-wing", cx: "18.1", cy: "11.2", rx: "4.3", ry: "2.35", transform: "rotate(22 18.1 11.2)", fill: wingFill, stroke: wingStroke, "stroke-width": "1" },
    // Head & warm striped abdomen
    { tag: "circle", cx: "12", cy: "8.2", r: "2.8", fill: isKilled ? "#64748b" : "#eab308", stroke: isKilled ? "#94a3b8" : "#fef08a", "stroke-width": "0.65" },
    { tag: "ellipse", cx: "12", cy: "15.1", rx: "4.5", ry: "5.4", fill: isKilled ? "#64748b" : "#facc15", stroke: isKilled ? "#475569" : "#a16207", "stroke-width": "0.8" },
    // Crisp dark bee stripes
    { tag: "path", d: "M8.0 13.1 Q12 14.2 16.0 13.1", stroke: "#18181b", "stroke-width": "1.75", "stroke-linecap": "round" },
    { tag: "path", d: "M7.7 16.0 Q12 17.1 16.3 16.0", stroke: "#18181b", "stroke-width": "1.75", "stroke-linecap": "round" },
    { tag: "path", d: "M9.0 18.6 Q12 19.4 15.0 18.6", stroke: "#18181b", "stroke-width": "1.5", "stroke-linecap": "round" },
    // Tiny stinger
    { tag: "path", d: "M12 20.5 L12 22.3", stroke: isKilled ? "#64748b" : "#eab308", "stroke-width": "1.3", "stroke-linecap": "round" }
  ];
}

export function createRoleIconSvg(role, name, status, size) {
  const px = Number(size) || 14;
  const kind = resolveRoleIconKind(role, name);
  const st = sanitizeStatus(status);
  const cls = `role-icon role-icon-${kind}${st === "working" ? " is-working" : ""}${st === "killed" ? " is-killed" : ""}`;
  const svg = svgEl("svg", {
    class: cls,
    width: px,
    height: px,
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": "true",
    "data-role-icon": kind
  });
  for (const spec of getRoleIconSpecs(kind, st)) {
    const { tag, ...attrs } = spec;
    svg.appendChild(svgEl(tag || "path", attrs));
  }
  return svg;
}

export function appendRoleIconToSvgGroup(parentGroup, role, name, status, x, y, size) {
  const px = Number(size) || 16;
  const kind = resolveRoleIconKind(role, name);
  const st = sanitizeStatus(status);
  const scale = (px / 24).toFixed(4);
  const cls = `role-icon role-icon-${kind}${st === "working" ? " is-working" : ""}${st === "killed" ? " is-killed" : ""}`;
  const g = svgEl("g", {
    class: cls,
    transform: `translate(${x}, ${y}) scale(${scale})`,
    "data-role-icon": kind,
    "data-icon-x": x,
    "data-icon-y": y,
    "data-icon-size": px,
    "pointer-events": "none"
  });
  for (const spec of getRoleIconSpecs(kind, st)) {
    const { tag, ...attrs } = spec;
    g.appendChild(svgEl(tag || "path", attrs));
  }
  parentGroup.appendChild(g);
  return g;
}
