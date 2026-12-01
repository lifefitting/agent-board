import { beforeEach, describe, expect, test } from "bun:test";

import { bootApp } from "./helpers/app.js";

const app = await bootApp();
const { el, svgEl } = await import("../../src/ui/components/element.js");
const { FULLSCREEN_LABELS, createFullscreenToggleButton, renderFullscreenToggleButton } =
  await import("../../src/ui/components/fullscreen-button.js");
const { createPanelToggle, syncPanelToggle } = await import("../../src/ui/components/panel-toggle.js");
const { createActorButton } = await import("../../src/ui/components/actor-button.js");
const { showToast } = await import("../../src/ui/components/toast.js");
const { I18N } = await import("../../src/ui/i18n/messages.js");

beforeEach(() => {
  app.reset();
});

describe("el / svgEl", () => {
  test("el sets class and text, and never interprets markup", () => {
    const node = el("span", "a b", "<img src=x onerror=alert(1)>");
    expect(node.tagName).toBe("SPAN");
    expect(node.className).toBe("a b");
    expect(node.children.length).toBe(0);
    expect(node.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  test("el omits empty class and text, and stringifies 0", () => {
    expect(el("div").hasAttribute("class")).toBe(false);
    expect(el("div", "", null).childNodes.length).toBe(0);
    expect(el("div", "", 0).textContent).toBe("0");
  });

  test("svgEl creates SVG-namespaced nodes and skips null attributes", () => {
    const node = svgEl("circle", { cx: 4, r: 0, fill: null, stroke: undefined }, "label");
    expect(node.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(node.getAttribute("cx")).toBe("4");
    expect(node.getAttribute("r")).toBe("0");
    expect(node.hasAttribute("fill")).toBe(false);
    expect(node.hasAttribute("stroke")).toBe(false);
    expect(node.textContent).toBe("label");
  });
});

describe("fullscreen toggle button", () => {
  test("every label set points at existing i18n keys", () => {
    for (const labels of Object.values(FULLSCREEN_LABELS)) {
      for (const key of Object.values(labels)) expect(I18N.en).toHaveProperty(key);
    }
  });

  test("inactive: plain enter label", () => {
    const btn = createFullscreenToggleButton({ id: "x-fs", isActive: false, onToggle() {} });
    expect(btn.id).toBe("x-fs");
    expect(btn.type).toBe("button");
    expect(btn.className).toBe("ghost-btn");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.textContent).toBe(I18N.en.paneFullscreen);
    expect(btn.children.length).toBe(0);
    expect(btn.title).toBe(I18N.en.paneFullscreenTitle);
  });

  test("active: exit label plus an Esc hint", () => {
    const btn = createFullscreenToggleButton({ id: "x-fs", isActive: true, labels: FULLSCREEN_LABELS.focus, onToggle() {} });
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.classList.contains("focus-exit-btn")).toBe(true);
    expect(btn.children.map((child) => child.textContent)).toEqual([I18N.en.exitFocus, "Esc"]);
  });

  test("re-rendering switches state and wording without duplicating content", () => {
    const btn = createFullscreenToggleButton({ id: "x-fs", isActive: false, onToggle() {} });
    renderFullscreenToggleButton(btn, true, FULLSCREEN_LABELS.timeline);
    renderFullscreenToggleButton(btn, true, FULLSCREEN_LABELS.timeline);
    expect(btn.children.length).toBe(2);
    expect(btn.textContent).toBe(`${I18N.en.tlExitFullscreen}Esc`);

    renderFullscreenToggleButton(btn, false, FULLSCREEN_LABELS.timeline);
    expect(btn.children.length).toBe(0);
    expect(btn.textContent).toBe(I18N.en.tlFullscreen);
    expect(btn.classList.contains("focus-exit-btn")).toBe(false);
    expect(btn.getAttribute("aria-pressed")).toBe("false");
  });

  test("clicking calls onToggle once per click", () => {
    let calls = 0;
    const btn = createFullscreenToggleButton({ id: "x-fs", isActive: false, onToggle: () => { calls += 1; } });
    btn.click();
    btn.click();
    expect(calls).toBe(2);
  });

  test("a missing button is ignored, so optional panes do not throw", () => {
    expect(() => renderFullscreenToggleButton(null, true)).not.toThrow();
  });

  test("follows the active language", () => {
    const btn = createFullscreenToggleButton({ id: "x-fs", isActive: false, onToggle() {} });
    app.click('.lang-btn[data-lang="zh"]');
    renderFullscreenToggleButton(btn, false);
    expect(btn.textContent).toBe(I18N.zh.paneFullscreen);
  });
});

describe("panel toggle", () => {
  test("reflects collapsed state in glyph, aria-expanded, aria-label, and title", () => {
    const btn = createPanelToggle({ id: "x-toggle", collapsed: false, onToggle() {} });
    expect(btn.className).toBe("panel-toggle-btn");
    expect(btn.type).toBe("button");
    expect([btn.textContent, btn.getAttribute("aria-expanded")]).toEqual(["▾", "true"]);
    expect(btn.getAttribute("aria-label")).toBe(I18N.en.panelCollapse);
    expect(btn.title).toBe(I18N.en.panelCollapse);

    syncPanelToggle(btn, true);
    expect([btn.textContent, btn.getAttribute("aria-expanded")]).toEqual(["▸", "false"]);
    expect(btn.getAttribute("aria-label")).toBe(I18N.en.panelExpand);
    expect(btn.title).toBe(I18N.en.panelExpand);

    app.click('.lang-btn[data-lang="zh"]');
    syncPanelToggle(btn, false);
    expect(btn.getAttribute("aria-label")).toBe(I18N.zh.panelCollapse);
    expect(btn.title).toBe(I18N.zh.panelCollapse);
    syncPanelToggle(btn, true);
    expect(btn.getAttribute("aria-label")).toBe(I18N.zh.panelExpand);
    expect(btn.title).toBe(I18N.zh.panelExpand);
  });

  test("clicking calls onToggle; a missing button is ignored", () => {
    let calls = 0;
    createPanelToggle({ id: "x-toggle", collapsed: true, onToggle: () => { calls += 1; } }).click();
    expect(calls).toBe(1);
    expect(() => syncPanelToggle(null, true)).not.toThrow();
  });

  test("the static header toggles and the app agree on every panel", () => {
    for (const [toggle, host] of [
      ["toggle-graph-panel", "graph-section"],
      ["toggle-timeline-panel", "timeline-section"],
      ["toggle-worktrees-panel", "worktree-section"],
    ]) {
      const btn = app.byId(toggle);
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      btn.click();
      expect([btn.textContent, btn.getAttribute("aria-expanded")]).toEqual(["▸", "false"]);
      expect(app.byId(host).classList.contains("is-collapsed")).toBe(true);
      btn.click();
      expect([btn.textContent, btn.getAttribute("aria-expanded")]).toEqual(["▾", "true"]);
      expect(app.byId(host).classList.contains("is-collapsed")).toBe(false);
    }
  });
});

describe("actor button", () => {
  const members = new Map([["builder", { role: "worker", status: "working" }]]);

  test("shows a role icon and the name, and marks targets with @", () => {
    const from = createActorButton("builder", members, false);
    expect(from.className).toBe("ev-actor");
    expect(from.children[0].localName).toBe("svg");
    expect(from.textContent).toBe("builder");

    const to = createActorButton("builder", members, true);
    expect(to.className).toBe("ev-actor is-target");
    expect(to.textContent).toBe("@builder");
  });

  test("broadcast and unknown actors get no icon", () => {
    expect(createActorButton("all", members, true).querySelector("svg")).toBeNull();
    expect(createActorButton("", members, false).textContent).toBe("?");
  });
});

describe("toast", () => {
  const region = () => app.byId("toast-region");

  beforeEach(() => {
    region().replaceChildren();
    app.window.timeouts.clear();
  });

  test("renders title, message and code as text with the right role", () => {
    showToast("err", "Open failed", "<b>boom</b>", "E_OPEN");
    const toast = region().children[0];
    expect(toast.className).toBe("toast toast-err");
    expect(toast.getAttribute("role")).toBe("alert");
    expect(toast.querySelector(".toast-title").textContent).toBe("Open failed");
    expect(toast.querySelector(".toast-code").textContent).toBe("E_OPEN");
    expect(toast.querySelector(".toast-msg").textContent).toBe("<b>boom</b>");
    expect(toast.querySelector(".toast-msg").children.length).toBe(0);
  });

  test("dismisses on close click and on timeout, and keeps at most five", () => {
    showToast("ok", "one");
    app.click(region().querySelector(".toast-close"));
    expect(region().children.length).toBe(0);

    for (let i = 0; i < 7; i++) showToast("ok", `toast ${i}`);
    expect(region().children.map((node) => node.querySelector(".toast-title").textContent))
      .toEqual(["toast 2", "toast 3", "toast 4", "toast 5", "toast 6"]);

    app.window.runTimeouts();
    expect(region().children.length).toBe(0);
  });
});
