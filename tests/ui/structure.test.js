// Static checks over `src/ui`: the project's frontend red lines, the module
// layering, and the embedded-asset manifest. No DOM needed.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { listUiAssetPaths, MANIFEST_PATH, renderManifest, UI_ROOT } from "../../scripts/gen-ui-manifest.ts";

// The manifest itself is never imported here: it loads every frontend file as
// text, which would clash with the UI tests running the same files as modules.
// `tests/ui.server.test.ts` checks what it actually serves, in a child process.
const assetPaths = listUiAssetPaths();
const assetSet = new Set(assetPaths);
const read = (relativePath) => readFileSync(join(UI_ROOT, relativePath), "utf8");
const indexHtml = read("index.html");
const scripts = assetPaths.filter((path) => path.endsWith(".js"));
const styles = assetPaths.filter((path) => path.endsWith(".css"));
const layerOf = (path) => (path.includes("/") ? path.slice(0, path.indexOf("/")) : "(root)");

function importsOf(path) {
  return [...read(path).matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm)].map((m) => m[1]);
}

describe("embedded asset manifest", () => {
  test("is up to date with the files under src/ui (run `bun run gen:ui`)", () => {
    expect(readFileSync(MANIFEST_PATH, "utf8")).toBe(renderManifest(assetPaths));
  });

  test("embeds only stylesheets and ES modules", () => {
    expect(assetPaths.length).toBeGreaterThan(40);
    expect(assetPaths.filter((path) => !/^[\w./-]+\.(js|css)$/.test(path))).toEqual([]);
    expect(assetPaths).not.toContain("manifest.ts");
  });

  test("index.html references only stylesheets and scripts that are embedded", () => {
    const referenced = [...indexHtml.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    expect(referenced.length).toBe(styles.length + 1);
    expect(referenced.filter((url) => !url.startsWith("/ui/") || !assetSet.has(url.slice("/ui/".length)))).toEqual([]);
    expect(styles.filter((path) => !referenced.includes(`/ui/${path}`))).toEqual([]);
  });
});

describe("module graph", () => {
  test("every import is a relative path to an embedded module", () => {
    const broken = [];
    for (const path of scripts) {
      for (const specifier of importsOf(path)) {
        const target = normalize(join(dirname(path), specifier));
        if (!specifier.startsWith(".") || !specifier.endsWith(".js") || !assetSet.has(target) || !existsSync(join(UI_ROOT, target))) {
          broken.push(`${path} -> ${specifier}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  test("every module is reachable from main.js", () => {
    const seen = new Set();
    const visit = (path) => {
      if (seen.has(path)) return;
      seen.add(path);
      for (const specifier of importsOf(path)) visit(normalize(join(dirname(path), specifier)));
    };
    visit("main.js");
    expect(scripts.filter((path) => !seen.has(path))).toEqual([]);
  });

  // Shared building blocks stay generic: they may not reach up into the screens
  // that use them, and only the entry point wires the app together.
  const ALLOWED = {
    core: ["core", "i18n"],
    i18n: ["core", "i18n"],
    components: ["components", "core", "i18n"],
    layout: ["layout", "components", "core", "i18n", "features"],
    features: ["features", "layout", "components", "core", "i18n"],
    app: ["app", "features", "layout", "components", "core", "i18n"],
    "(root)": ["app", "features", "layout", "components", "core", "i18n"],
  };

  test("layers only import downwards", () => {
    const violations = [];
    for (const path of scripts) {
      const allowed = ALLOWED[layerOf(path)];
      expect(allowed).toBeDefined();
      for (const specifier of importsOf(path)) {
        const target = normalize(join(dirname(path), specifier));
        if (!allowed.includes(layerOf(target))) violations.push(`${path} -> ${target}`);
      }
    }
    expect(violations).toEqual([]);
  });

  test("the pure fullscreen model has no DOM or state dependencies", () => {
    expect(importsOf("layout/fullscreen-model.js")).toEqual(["../core/constants.js"]);
    expect(read("layout/fullscreen-model.js")).not.toMatch(/\b(document|window|state)\b\./);
  });
});

describe("red lines", () => {
  test("no HTML-string sinks or dynamic code anywhere in the frontend", () => {
    const banned = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|srcdoc)\b|document\.write|\beval\s*\(|new\s+Function\b|\bimport\s*\(/;
    const offenders = scripts.filter((path) => banned.test(read(path)));
    expect(offenders).toEqual([]);
  });

  test("nothing is loaded from another origin", () => {
    const offenders = [];
    for (const path of ["index.html", ...assetPaths]) {
      const urls = read(path).match(/(?:https?:)?\/\/[\w.-]+\.[a-z]{2,}[^\s"'`)]*/gi) ?? [];
      // XML namespace identifiers are names, not fetches.
      for (const url of urls) if (!/^http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink)$/.test(url)) offenders.push(`${path}: ${url}`);
    }
    expect(offenders).toEqual([]);
    // url(#id) points at an SVG filter in the same document; anything else would fetch.
    expect(styles.filter((path) => /@import|url\((?!#)/.test(read(path)))).toEqual([]);
  });

  test("index.html carries no inline script, style or event-handler attribute", () => {
    expect(indexHtml).not.toMatch(/<style\b/i);
    expect(indexHtml).not.toMatch(/\son[a-z]+\s*=/i);
    expect([...indexHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim())).toEqual([""]);
  });
});
