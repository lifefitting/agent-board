// Answers "would a browser render this element?" from the project's real
// stylesheets. The fake DOM has no layout, so collapsed/fullscreen behaviour is
// only testable by resolving `display` through the cascade the way a browser does:
// matching selectors, then !important > specificity > source order.

import { matchesSelectorList, parseSelector } from "./fake-dom.js";

function specificityOf(steps) {
  let ids = 0;
  let classes = 0;
  let tags = 0;
  for (const { compound } of steps) {
    if (compound.id) ids += 1;
    classes += compound.classes.length + compound.attrs.length;
    for (const pseudo of compound.pseudos) {
      if (pseudo.name === "not") {
        const inner = pseudo.arg.map(specificityOf).sort((a, b) => b - a)[0] ?? 0;
        ids += Math.floor(inner / 10000);
        classes += Math.floor(inner / 100) % 100;
        tags += inner % 100;
      } else {
        classes += 1;
      }
    }
    if (compound.tag) tags += 1;
    if (compound.pseudoElement) tags += 1;
  }
  return ids * 10000 + classes * 100 + tags;
}

function mediaMatches(condition, viewportWidth) {
  const m = /^\(\s*max-width\s*:\s*(\d+)px\s*\)$/.exec(condition.trim());
  if (!m) throw new Error(`Unsupported media query: ${condition}`);
  return viewportWidth <= Number(m[1]);
}

function parseDeclarations(body) {
  const decls = new Map();
  for (const part of body.split(";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    const important = /!important$/.test(value);
    if (important) value = value.replace(/\s*!important$/, "");
    decls.set(prop, { value, important });
  }
  return decls;
}

function parseBlocks(css, viewportWidth, rules) {
  let pos = 0;
  while (pos < css.length) {
    const open = css.indexOf("{", pos);
    if (open < 0) {
      if (css.slice(pos).trim() !== "") throw new Error(`Trailing CSS outside a rule: ${css.slice(pos, pos + 40)}`);
      return;
    }
    let depth = 1;
    let close = open + 1;
    for (; close < css.length && depth > 0; close++) {
      if (css[close] === "{") depth += 1;
      else if (css[close] === "}") depth -= 1;
    }
    if (depth !== 0) throw new Error("Unbalanced braces in CSS");
    const prelude = css.slice(pos, open).trim();
    const body = css.slice(open + 1, close - 1);
    pos = close;
    if (prelude.startsWith("@media")) {
      if (mediaMatches(prelude.slice("@media".length), viewportWidth)) parseBlocks(body, viewportWidth, rules);
    } else if (prelude.startsWith("@keyframes")) {
      continue;
    } else if (prelude.startsWith("@")) {
      throw new Error(`Unsupported at-rule: ${prelude}`);
    } else {
      const decls = parseDeclarations(body);
      for (const steps of parseSelector(prelude)) {
        rules.push({ selector: [steps], specificity: specificityOf(steps), decls, order: rules.length });
      }
    }
  }
}

/** Parses stylesheet sources (in document order) into a flat, ordered rule list. */
export function parseStylesheets(sources, { viewportWidth = 1440 } = {}) {
  const rules = [];
  for (const source of sources) {
    parseBlocks(source.replace(/\/\*[\s\S]*?\*\//g, ""), viewportWidth, rules);
  }
  return rules;
}

/** Cascaded value of `prop` for `element`, or `fallback` when no rule sets it. */
export function cascadedValue(element, prop, rules, fallback = null) {
  let winner = null;
  for (const rule of rules) {
    const decl = rule.decls.get(prop);
    if (!decl || !matchesSelectorList(element, rule.selector)) continue;
    const rank = [decl.important ? 1 : 0, rule.specificity, rule.order];
    if (!winner || rank[0] > winner.rank[0] || (rank[0] === winner.rank[0] && (rank[1] > winner.rank[1] || (rank[1] === winner.rank[1] && rank[2] > winner.rank[2])))) {
      winner = { rank, value: decl.value };
    }
  }
  const inline = element.style[prop];
  if (typeof inline === "string" && inline !== "" && !(winner && winner.rank[0] === 1)) return inline;
  return winner ? winner.value : fallback;
}

/**
 * True when the element and all its ancestors resolve to a `display` other than
 * `none`. The `hidden` attribute only applies when no author rule sets `display`,
 * exactly like the browser's user-agent rule.
 */
export function isRendered(element, rules) {
  if (!element || !element.isConnected) return false;
  for (let node = element; node && node.nodeType === 1; node = node.parentNode) {
    const display = cascadedValue(node, "display", rules, node.hasAttribute("hidden") ? "none" : "block");
    if (display === "none") return false;
  }
  return true;
}
