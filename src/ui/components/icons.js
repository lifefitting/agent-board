import { svgEl } from "./element.js";

export function createSvgIcon(width, height, viewBox, paths) {
  const svg = svgEl("svg", { width, height, viewBox, fill: "none", "aria-hidden": "true" });
  for (const p of paths) {
    const { tag, ...rest } = p;
    svg.appendChild(svgEl(tag || "path", rest));
  }
  return svg;
}

export function createChevronSvg() {
  return createSvgIcon(12, 12, "0 0 12 12", [
    { d: "M3 4.5L6 7.5L9 4.5", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }
  ]);
}

export function createBranchSvg() {
  return createSvgIcon(11, 11, "0 0 16 16", [
    { tag: "circle", cx: "4.5", cy: "3.5", r: "1.8", stroke: "currentColor", "stroke-width": "1.4" },
    { tag: "circle", cx: "4.5", cy: "12.5", r: "1.8", stroke: "currentColor", "stroke-width": "1.4" },
    { tag: "circle", cx: "11.5", cy: "5.5", r: "1.8", stroke: "currentColor", "stroke-width": "1.4" },
    { d: "M4.5 5.3v5.4M11.5 7.3c0 2.6-2 3.4-7 3.4", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" }
  ]);
}

export function createExternalIconSvg() {
  return createSvgIcon(11, 11, "0 0 16 16", [
    { d: "M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" },
    { d: "M9.5 2.5h4v4M13.3 2.7L7.5 8.5", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round", "stroke-linejoin": "round" }
  ]);
}

export function createCheckRadarSvg() {
  return createSvgIcon(14, 14, "0 0 16 16", [
    { tag: "circle", cx: "8", cy: "8", r: "6.2", stroke: "currentColor", "stroke-width": "1.4" },
    { d: "M5.3 8.2l1.8 1.8 3.6-3.8", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }
  ]);
}
