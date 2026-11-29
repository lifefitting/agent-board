import { beforeEach, describe, expect, test } from "bun:test";

import { bootApp, readUiFile } from "./helpers/app.js";
import { listUiAssetPaths } from "../../scripts/gen-ui-manifest.ts";

const app = await bootApp();
const { I18N } = await import("../../src/ui/i18n/messages.js");
const { t, tGitStatus, tRole, tStatus } = await import("../../src/ui/i18n/index.js");

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

beforeEach(() => {
  app.reset();
});

describe("message catalog", () => {
  test("en and zh have exactly the same keys", () => {
    expect(Object.keys(I18N).sort()).toEqual(["en", "zh"]);
    expect(Object.keys(I18N.zh).sort()).toEqual(Object.keys(I18N.en).sort());
  });

  test("every message is a non-empty string with matching placeholders", () => {
    const mismatched = [];
    for (const key of Object.keys(I18N.en)) {
      const en = I18N.en[key];
      const zh = I18N.zh[key];
      if (typeof en !== "string" || typeof zh !== "string" || en === "" || zh === "") mismatched.push(key);
      else if (placeholders(en).join() !== placeholders(zh).join()) mismatched.push(key);
    }
    expect(mismatched).toEqual([]);
  });

  test("every key passed to t() as a literal exists", () => {
    const unknown = new Set();
    let checked = 0;
    for (const path of listUiAssetPaths().filter((p) => p.endsWith(".js") && p !== "i18n/messages.js")) {
      for (const match of readUiFile(path).matchAll(/(?<![\w.$])t\(\s*"(\w+)"\s*[,)]/g)) {
        checked += 1;
        if (!(match[1] in I18N.en)) unknown.add(`${path}: ${match[1]}`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect([...unknown]).toEqual([]);
  });
});

describe("t()", () => {
  test("interpolates parameters and blanks missing ones", () => {
    expect(t("hiddenChildren", { n: 3 })).toBe(I18N.en.hiddenChildren.replace("{n}", "3"));
    expect(t("hiddenChildren", {})).toBe(I18N.en.hiddenChildren.replace("{n}", ""));
    expect(t("hiddenChildren", { n: 0 })).toBe(I18N.en.hiddenChildren.replace("{n}", "0"));
  });

  test("returns the key itself for unknown keys, including inherited names", () => {
    expect(t("definitelyMissingKey")).toBe("definitelyMissingKey");
    expect(t("toString")).toBe("toString");
    expect(t("constructor")).toBe("constructor");
  });

  test("follows the selected language", () => {
    expect(t("viewTree")).toBe(I18N.en.viewTree);
    app.click('.lang-btn[data-lang="zh"]');
    expect(t("viewTree")).toBe(I18N.zh.viewTree);
  });

  test("status, role and git-status helpers fall back for unknown values", () => {
    expect(tStatus("working")).toBe(I18N.en.stWorking);
    expect(tStatus("something-new")).toBe(I18N.en.stUnknown);
    expect(tRole("coordinator")).toBe(I18N.en.roleCoordinator);
    expect(tRole("something-new")).toBe(I18N.en.roleStandalone);
    expect(tGitStatus("renamed")).toBe(I18N.en.gitStRenamed);
    expect(tGitStatus("something-new")).toBe(I18N.en.gitStUnknown);
  });
});
