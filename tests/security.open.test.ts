import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildIdeCommand,
  buildIdeCommands,
  createBoardServer,
  detectInstalledIdes,
  getAllowedRoots,
  isPathWithinRoot,
  validateOpenFileRequest,
  type BoardServerHandle,
} from "../src/server.ts";
import {
  ALLOWED_IDES,
  MAX_OPEN_LINE,
  type AgentCollector,
  type AppConfig,
  type DetectedIdesResponse,
  type HealthResponse,
  type OpenFileErrorResponse,
  type OpenFileSuccessResponse,
  type SupportedIde,
  type SwarmCollector,
  type WorktreeCollector,
} from "../src/types.ts";

function makeStubDetectIdes(
  overrides: Partial<Record<SupportedIde, string>> = {},
): () => DetectedIdesResponse {
  const labels: Record<SupportedIde, string> = {
    cursor: "Cursor",
    vscode: "VS Code",
    xcode: "Xcode",
    idea: "IDEA",
    antigravity: "Antigravity",
    zed: "Zed",
    windsurf: "Windsurf",
    webstorm: "WebStorm",
  };
  return () => {
    const ides = ALLOWED_IDES.map((id) => {
      const bin = overrides[id] ?? null;
      return {
        id,
        label: labels[id],
        installed: bin !== null,
        binaryPath: bin,
        source: bin !== null ? ("path" as const) : null,
      };
    });
    return {
      ides,
      defaultIde: ides.find((i) => i.installed)?.id ?? null,
    };
  };
}

const tempDirs: string[] = [];
const activeServers: BoardServerHandle[] = [];

interface SecurityFixture {
  baseDir: string;
  repoDir: string;
  wtDir: string;
  evilSiblingDir: string;
  outsideDir: string;
  repoFile: string;
  wtFile: string;
  evilSiblingFile: string;
  outsideFile: string;
  escapeFileLink: string;
  escapeDirLink: string;
  insideSymlink: string;
  subDir: string;
}

function createSecurityFixture(): SecurityFixture {
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-sec-")));
  tempDirs.push(baseDir);

  const repoDir = join(baseDir, "repo");
  const wtDir = join(baseDir, "repo-wt-feature");
  const evilSiblingDir = join(baseDir, "repo-evil");
  const outsideDir = join(baseDir, "outside");

  const subDir = join(repoDir, "src");
  mkdirSync(subDir, { recursive: true });
  mkdirSync(join(wtDir, "src"), { recursive: true });
  mkdirSync(evilSiblingDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const repoFile = join(subDir, "app.ts");
  const wtFile = join(wtDir, "src", "feature.ts");
  const evilSiblingFile = join(evilSiblingDir, "secret.txt");
  const outsideFile = join(outsideDir, "outside.txt");

  writeFileSync(repoFile, "export const app = 1;\n");
  writeFileSync(wtFile, "export const feature = 2;\n");
  writeFileSync(evilSiblingFile, "top secret\n");
  writeFileSync(outsideFile, "outside secret\n");

  const escapeFileLink = join(repoDir, "escape-link.ts");
  const escapeDirLink = join(repoDir, "escape-dir");
  const insideSymlink = join(repoDir, "alias-app.ts");

  symlinkSync(outsideFile, escapeFileLink);
  symlinkSync(outsideDir, escapeDirLink);
  symlinkSync(repoFile, insideSymlink);

  return {
    baseDir,
    repoDir,
    wtDir,
    evilSiblingDir,
    outsideDir,
    repoFile,
    wtFile,
    evilSiblingFile,
    outsideFile,
    escapeFileLink,
    escapeDirLink,
    insideSymlink,
    subDir,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.stop();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("buildIdeCommands, buildIdeCommand, detectInstalledIdes & isPathWithinRoot", () => {
  test("builds strict argv-only commands for all 8 ALLOWED_IDES with and without projectRoot and custom binaryPath", () => {
    const file = "/repo/src/app.ts";
    const root = "/repo";

    // VS Code family: cursor, vscode, antigravity, windsurf
    for (const [ide, defaultBin] of [
      ["cursor", "cursor"],
      ["vscode", "code"],
      ["antigravity", "antigravity"],
      ["windsurf", "windsurf"],
    ] as const) {
      expect(buildIdeCommands(ide, file, 12)).toEqual([[defaultBin, "--goto", `${file}:12`]]);
      expect(buildIdeCommands(ide, file, 12, root)).toEqual([
        [defaultBin, root, "--goto", `${file}:12`],
      ]);
      expect(buildIdeCommands(ide, file, 12, root, `/opt/bin/${defaultBin}`)).toEqual([
        [`/opt/bin/${defaultBin}`, root, "--goto", `${file}:12`],
      ]);
    }

    // Zed
    expect(buildIdeCommands("zed", file, 8)).toEqual([["zed", `${file}:8`]]);
    expect(buildIdeCommands("zed", file, 8, root)).toEqual([["zed", root, `${file}:8`]]);
    expect(buildIdeCommands("zed", file, 8, root, "/Applications/Zed.app/Contents/MacOS/cli")).toEqual([
      ["/Applications/Zed.app/Contents/MacOS/cli", root, `${file}:8`],
    ]);

    // JetBrains family: idea, webstorm
    for (const [ide, defaultBin] of [
      ["idea", "idea"],
      ["webstorm", "webstorm"],
    ] as const) {
      expect(buildIdeCommands(ide, file, 7)).toEqual([[defaultBin, "--line", "7", file]]);
      expect(buildIdeCommands(ide, file, 7, root)).toEqual([
        [defaultBin, root, "--line", "7", file],
      ]);
      expect(buildIdeCommands(ide, file, 7, root, `/custom/${defaultBin}`)).toEqual([
        [`/custom/${defaultBin}`, root, "--line", "7", file],
      ]);
    }

    // Xcode: 1-step without projectRoot, 2-step with projectRoot; buildIdeCommand returns final command
    expect(buildIdeCommands("xcode", file, 42)).toEqual([["xed", "-l", "42", file]]);
    expect(buildIdeCommands("xcode", file, 42, root)).toEqual([
      ["xed", root],
      ["xed", "-l", "42", file],
    ]);
    expect(buildIdeCommands("xcode", file, 42, root, "/usr/bin/xed")).toEqual([
      ["/usr/bin/xed", root],
      ["/usr/bin/xed", "-l", "42", file],
    ]);
    expect(buildIdeCommand("xcode", file, 42, root)).toEqual(["xed", "-l", "42", file]);
    expect(buildIdeCommand("idea", file, 7, root)).toEqual(["idea", root, "--line", "7", file]);
  });

  test("detectInstalledIdes enforces priority order, PATH vs .app/Toolbox fallback, Xcode CLT stub guard, and antigravity != agy", () => {
    const home = "/Users/dev";

    // 1. Xcode CLT stub (/usr/bin/xed) without Xcode.app MUST report installed: false;
    //    `agy` on PATH MUST NOT match `antigravity`.
    const cltStubFiles = new Set(["/usr/bin/xed", "/usr/local/bin/agy"]);
    const cltOnly = detectInstalledIdes({
      env: { PATH: "/usr/local/bin:/usr/bin" },
      home,
      exists: (p) => cltStubFiles.has(p),
    });
    expect(cltOnly.ides).toHaveLength(ALLOWED_IDES.length);
    expect(cltOnly.defaultIde).toBeNull();
    expect(cltOnly.ides.find((i) => i.id === "xcode")).toEqual({
      id: "xcode",
      label: "Xcode",
      installed: false,
      binaryPath: null,
      source: null,
    });
    expect(cltOnly.ides.find((i) => i.id === "antigravity")).toEqual({
      id: "antigravity",
      label: "Antigravity",
      installed: false,
      binaryPath: null,
      source: null,
    });

    // 2. PATH takes priority over .app; Xcode with Xcode.app + /usr/bin/xed reports path;
    //    Toolbox / .app fallbacks report source: "app"; defaultIde follows ALLOWED_IDES priority.
    const mixedFiles = new Set([
      "/usr/bin/xed",
      "/Applications/Xcode.app/Contents/Developer/usr/bin/xed",
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      `${home}/Library/Application Support/JetBrains/Toolbox/scripts/idea`,
      "/Applications/Zed.app/Contents/MacOS/cli",
    ]);
    const mixed = detectInstalledIdes({
      env: { PATH: "/usr/bin" },
      home,
      exists: (p) => mixedFiles.has(p),
    });
    expect(mixed.defaultIde).toBe("vscode"); // vscode precedes xcode, idea, zed in ALLOWED_IDES
    expect(mixed.ides.find((i) => i.id === "vscode")).toMatchObject({
      installed: true,
      source: "app",
      binaryPath: "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    });
    expect(mixed.ides.find((i) => i.id === "xcode")).toMatchObject({
      installed: true,
      source: "path",
      binaryPath: "/usr/bin/xed",
    });
    expect(mixed.ides.find((i) => i.id === "idea")).toMatchObject({
      installed: true,
      source: "app",
      binaryPath: `${home}/Library/Application Support/JetBrains/Toolbox/scripts/idea`,
    });
    expect(mixed.ides.find((i) => i.id === "zed")).toMatchObject({
      installed: true,
      source: "app",
    });

    // 3. Xcode.app without PATH xed still detects via source: "app"; cursor on PATH wins defaultIde
    const appOnlyXcode = new Set([
      "/usr/local/bin/cursor",
      "/Applications/Xcode.app/Contents/Developer/usr/bin/xed",
    ]);
    const cursorAndXcode = detectInstalledIdes({
      env: { PATH: "/usr/local/bin" },
      home,
      exists: (p) => appOnlyXcode.has(p),
    });
    expect(cursorAndXcode.defaultIde).toBe("cursor");
    expect(cursorAndXcode.ides.find((i) => i.id === "cursor")).toMatchObject({
      installed: true,
      source: "path",
      binaryPath: "/usr/local/bin/cursor",
    });
    expect(cursorAndXcode.ides.find((i) => i.id === "xcode")).toMatchObject({
      installed: true,
      source: "app",
      binaryPath: "/Applications/Xcode.app/Contents/Developer/usr/bin/xed",
    });
  });

  test("prevents sibling directory prefix collisions", () => {
    expect(isPathWithinRoot("/tmp/repo/src/a.ts", "/tmp/repo")).toBe(true);
    expect(isPathWithinRoot("/tmp/repo", "/tmp/repo")).toBe(true);
    expect(isPathWithinRoot("/tmp/repo-evil/secret.txt", "/tmp/repo")).toBe(false);
    expect(isPathWithinRoot("/tmp/repo2/a.ts", "/tmp/repo")).toBe(false);
  });
});

describe("validateOpenFileRequest security rules", () => {
  test("rejects non-object payload and disallowed IDE values", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir] };

    expect(validateOpenFileRequest(null, opts)).toMatchObject({
      ok: false,
      status: 400,
      code: "INVALID_JSON",
    });
    expect(validateOpenFileRequest([], opts)).toMatchObject({
      ok: false,
      status: 400,
      code: "INVALID_JSON",
    });

    for (const badIde of ["notepad", "vim", "emacs", "sh", "xed", "", 123, null]) {
      expect(
        validateOpenFileRequest({ ide: badIde, file: fx.repoFile }, opts),
      ).toMatchObject({
        ok: false,
        status: 400,
        code: "INVALID_IDE",
      });
    }
  });

  test("rejects NUL bytes, control characters, empty paths, and leading '-' argument injection", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir] };

    const maliciousPaths = [
      "",
      "   ",
      "src/app.ts\0.txt",
      "src/app.ts\n--eval",
      "src/app.ts\rfoo",
      "src/\x1b[31mapp.ts",
      "src/app.ts\x7f",
      "-l",
      "--help",
      "-o/etc/passwd",
    ];

    for (const badPath of maliciousPaths) {
      expect(
        validateOpenFileRequest({ ide: "xcode", file: badPath }, opts),
      ).toMatchObject({
        ok: false,
        status: 400,
        code: "INVALID_PATH",
      });
    }
  });

  test("validates optional 1-based integer line bounds", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir] };

    for (const badLine of [0, -1, 1.5, "10", NaN, Infinity, MAX_OPEN_LINE + 1]) {
      expect(
        validateOpenFileRequest(
          { ide: "idea", file: fx.repoFile, line: badLine },
          opts,
        ),
      ).toMatchObject({
        ok: false,
        status: 400,
        code: "INVALID_LINE",
      });
    }

    expect(
      validateOpenFileRequest({ ide: "idea", file: fx.repoFile }, opts),
    ).toMatchObject({
      ok: true,
      line: 1,
    });

    expect(
      validateOpenFileRequest(
        { ide: "idea", file: fx.repoFile, line: MAX_OPEN_LINE },
        opts,
      ),
    ).toMatchObject({
      ok: true,
      line: MAX_OPEN_LINE,
    });
  });

  test("blocks '../' traversal, prefix-collision sibling dir, and symlink escapes with 403", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir, fx.wtDir] };

    const forbiddenTargets = [
      "../outside/outside.txt",
      "src/../../outside/outside.txt",
      fx.outsideFile,
      "../repo-evil/secret.txt",
      fx.evilSiblingFile,
      fx.escapeFileLink,
      "escape-link.ts",
      join(fx.escapeDirLink, "outside.txt"),
      join(fx.escapeDirLink, "nonexistent-inside-outside.txt"),
      "../outside/does-not-exist.txt",
    ];

    for (const target of forbiddenTargets) {
      expect(
        validateOpenFileRequest({ ide: "xcode", file: target }, opts),
      ).toMatchObject({
        ok: false,
        status: 403,
        code: "PATH_OUTSIDE_ALLOWED_ROOTS",
      });
    }
  });

  test("returns 404 FILE_NOT_FOUND for missing files or directories inside allowed root", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir] };

    expect(
      validateOpenFileRequest({ ide: "xcode", file: "src/missing.ts" }, opts),
    ).toMatchObject({
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
    });

    expect(
      validateOpenFileRequest({ ide: "xcode", file: fx.subDir }, opts),
    ).toMatchObject({
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
    });
  });

  test("accepts valid files in main repo, internal symlinks, and secondary worktrees with safe folder+file argv", () => {
    const fx = createSecurityFixture();
    const opts = { repoPath: fx.repoDir, allowedRoots: [fx.repoDir, fx.wtDir] };

    const relResult = validateOpenFileRequest(
      { ide: "xcode", file: "src/app.ts", line: 24 },
      opts,
    );
    expect(relResult).toEqual({
      ok: true,
      ide: "xcode",
      file: fx.repoFile,
      line: 24,
      projectRoot: fx.repoDir,
      command: ["xed", "-l", "24", fx.repoFile],
      commands: [
        ["xed", fx.repoDir],
        ["xed", "-l", "24", fx.repoFile],
      ],
    });

    const symlinkResult = validateOpenFileRequest(
      { ide: "cursor", file: fx.insideSymlink },
      opts,
    );
    expect(symlinkResult).toEqual({
      ok: true,
      ide: "cursor",
      file: fx.repoFile,
      line: 1,
      projectRoot: fx.repoDir,
      command: ["cursor", fx.repoDir, "--goto", `${fx.repoFile}:1`],
      commands: [["cursor", fx.repoDir, "--goto", `${fx.repoFile}:1`]],
    });

    const wtResult = validateOpenFileRequest(
      { ide: "idea", file: fx.wtFile, line: 99 },
      opts,
    );
    expect(wtResult).toEqual({
      ok: true,
      ide: "idea",
      file: fx.wtFile,
      line: 99,
      projectRoot: fx.wtDir,
      command: ["idea", fx.wtDir, "--line", "99", fx.wtFile],
      commands: [["idea", fx.wtDir, "--line", "99", fx.wtFile]],
    });
  });

  test("auto-derives deepest allowed root and validates explicit projectRoot strictly", () => {
    const fx = createSecurityFixture();
    const nestedWt = join(fx.repoDir, "nested-wt");
    mkdirSync(join(nestedWt, "src"), { recursive: true });
    const nestedFile = join(nestedWt, "src", "deep.ts");
    writeFileSync(nestedFile, "export const deep = true;\n");

    const opts = {
      repoPath: fx.repoDir,
      allowedRoots: [fx.repoDir, nestedWt, fx.wtDir],
    };

    // Omitting projectRoot picks deepest matching root (nestedWt over parent repoDir)
    const deepest = validateOpenFileRequest(
      { ide: "cursor", file: nestedFile, line: 3 },
      opts,
    );
    expect(deepest).toMatchObject({
      ok: true,
      projectRoot: nestedWt,
      command: ["cursor", nestedWt, "--goto", `${nestedFile}:3`],
    });

    // Explicit valid ancestor projectRoot (fx.repoDir) is honored
    const explicitParent = validateOpenFileRequest(
      { ide: "cursor", file: nestedFile, line: 3, projectRoot: fx.repoDir },
      opts,
    );
    expect(explicitParent).toMatchObject({
      ok: true,
      projectRoot: fx.repoDir,
      command: ["cursor", fx.repoDir, "--goto", `${nestedFile}:3`],
    });

    // Invalid projectRoot syntax (non-string, empty, control chars, leading '-') -> 400 INVALID_PATH
    for (const badRoot of [123, "", "   ", "-r", `${fx.repoDir}\0`, `${fx.repoDir}\n`]) {
      expect(
        validateOpenFileRequest(
          { ide: "cursor", file: fx.repoFile, projectRoot: badRoot },
          opts,
        ),
      ).toMatchObject({
        ok: false,
        status: 400,
        code: "INVALID_PATH",
      });
    }

    // projectRoot pointing to a regular file (not a directory) -> 400 INVALID_PATH
    expect(
      validateOpenFileRequest(
        { ide: "cursor", file: fx.repoFile, projectRoot: fx.repoFile },
        opts,
      ),
    ).toMatchObject({
      ok: false,
      status: 400,
      code: "INVALID_PATH",
    });

    // projectRoot is an allowed directory, but NOT an ancestor of canonicalFile -> 400 INVALID_PATH
    expect(
      validateOpenFileRequest(
        { ide: "cursor", file: fx.repoFile, projectRoot: fx.wtDir },
        opts,
      ),
    ).toMatchObject({
      ok: false,
      status: 400,
      code: "INVALID_PATH",
    });

    // projectRoot outside allowedRoots (traversal / sibling prefix) -> 403 PATH_OUTSIDE_ALLOWED_ROOTS
    for (const outsideRoot of [fx.outsideDir, fx.evilSiblingDir, "../outside"]) {
      expect(
        validateOpenFileRequest(
          { ide: "cursor", file: fx.repoFile, projectRoot: outsideRoot },
          opts,
        ),
      ).toMatchObject({
        ok: false,
        status: 403,
        code: "PATH_OUTSIDE_ALLOWED_ROOTS",
      });
    }
  });
});

describe("POST /api/open live HTTP handler", () => {
  test("enforces all security gates and invokes mocked spawnIde strictly on valid requests", async () => {
    const fx = createSecurityFixture();
    const spawnIde = mock((_cmd: string[]) => {});

    const agyCollector: AgentCollector = {
      name: "agy",
      async collect() {
        return { data: [], health: { ok: true, source: "/mock/agy.db" } };
      },
    };
    const gitCollector: WorktreeCollector = {
      name: "git",
      async collect() {
        return {
          data: {
            worktrees: [
              {
                path: fx.repoDir,
                name: "repo",
                branch: "main",
                head: "1111111",
                detached: false,
                bare: false,
                isMain: true,
                locked: false,
                prunable: false,
                changes: [],
                isDirty: false,
              },
              {
                path: fx.wtDir,
                name: "repo-wt-feature",
                branch: "feat/x",
                head: "2222222",
                detached: false,
                bare: false,
                isMain: false,
                locked: false,
                prunable: false,
                changes: [],
                isDirty: false,
              },
            ],
            conflicts: [],
          },
          health: { ok: true, source: fx.repoDir },
        };
      },
    };

    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: fx.repoDir,
      dbPath: "/mock/agy.db",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: { agyCollector, gitCollector },
      spawnIde,
      detectIdes: makeStubDetectIdes({
        cursor: "/usr/local/bin/cursor",
        xcode: "/usr/bin/xed",
        idea: "idea",
      }),
    });
    activeServers.push(handle);

    // 0. GET /api/ides returns 200 JSON; POST /api/ides returns 405 Allow: GET
    const idesResp = await fetch(`${handle.url}/api/ides`);
    expect(idesResp.status).toBe(200);
    expect(idesResp.headers.get("content-type")).toContain("application/json");
    const idesJson = (await idesResp.json()) as DetectedIdesResponse;
    expect(idesJson.defaultIde).toBe("cursor");
    expect(idesJson.ides).toHaveLength(ALLOWED_IDES.length);
    expect(idesJson.ides.filter((i) => i.installed).map((i) => i.id)).toEqual([
      "cursor",
      "xcode",
      "idea",
    ]);

    const idesWrongMethod = await fetch(`${handle.url}/api/ides`, { method: "POST" });
    expect(idesWrongMethod.status).toBe(405);
    expect(idesWrongMethod.headers.get("allow")).toBe("GET");

    const postOpen = async (body: string) =>
      fetch(`${handle.url}/api/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

    // 1. Invalid JSON
    const badJsonResp = await postOpen("{not-json");
    expect(badJsonResp.status).toBe(400);
    expect((await badJsonResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_JSON",
    });

    // 2. Method not allowed
    const wrongMethod = await fetch(`${handle.url}/api/open`, { method: "GET" });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");

    // 3. Disallowed IDE
    const badIdeResp = await postOpen(
      JSON.stringify({ ide: "bash", file: fx.repoFile }),
    );
    expect(badIdeResp.status).toBe(400);
    expect((await badIdeResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_IDE",
    });

    // 4. Leading '-' argument injection
    const argInjResp = await postOpen(
      JSON.stringify({ ide: "xcode", file: "--wait" }),
    );
    expect(argInjResp.status).toBe(400);
    expect((await argInjResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_PATH",
    });

    // 5. Symlink escape -> 403
    const escapeResp = await postOpen(
      JSON.stringify({ ide: "xcode", file: fx.escapeFileLink }),
    );
    expect(escapeResp.status).toBe(403);
    expect((await escapeResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });

    // 6. Sibling prefix collision -> 403
    const siblingResp = await postOpen(
      JSON.stringify({ ide: "idea", file: fx.evilSiblingFile }),
    );
    expect(siblingResp.status).toBe(403);
    expect((await siblingResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });

    // 7. Missing file -> 404
    const missingResp = await postOpen(
      JSON.stringify({ ide: "xcode", file: "src/does-not-exist.ts" }),
    );
    expect(missingResp.status).toBe(404);
    expect((await missingResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "FILE_NOT_FOUND",
    });

    expect(spawnIde).toHaveBeenCalledTimes(0);

    // 8. Valid file in main repo -> 200 with sequential 2-step xed argv (folder then file:line)
    const okRepoResp = await postOpen(
      JSON.stringify({ ide: "xcode", file: "src/app.ts", line: 15 }),
    );
    expect(okRepoResp.status).toBe(200);
    const okRepoJson = (await okRepoResp.json()) as OpenFileSuccessResponse;
    expect(okRepoJson).toEqual({
      ok: true,
      ide: "xcode",
      file: fx.repoFile,
      line: 15,
      projectRoot: fx.repoDir,
      command: ["/usr/bin/xed", "-l", "15", fx.repoFile],
      commands: [
        ["/usr/bin/xed", fx.repoDir],
        ["/usr/bin/xed", "-l", "15", fx.repoFile],
      ],
    });
    expect(spawnIde).toHaveBeenCalledTimes(2);
    expect(spawnIde).toHaveBeenCalledWith(["/usr/bin/xed", fx.repoDir]);
    expect(spawnIde).toHaveBeenCalledWith(["/usr/bin/xed", "-l", "15", fx.repoFile]);

    // 9. Valid file in discovered secondary worktree -> 200 with exact idea folder+file argv
    const okWtResp = await postOpen(
      JSON.stringify({ ide: "idea", file: fx.wtFile, line: 88, projectRoot: fx.wtDir }),
    );
    expect(okWtResp.status).toBe(200);
    const okWtJson = (await okWtResp.json()) as OpenFileSuccessResponse;
    expect(okWtJson).toEqual({
      ok: true,
      ide: "idea",
      file: fx.wtFile,
      line: 88,
      projectRoot: fx.wtDir,
      command: ["idea", fx.wtDir, "--line", "88", fx.wtFile],
      commands: [["idea", fx.wtDir, "--line", "88", fx.wtFile]],
    });
    expect(spawnIde).toHaveBeenCalledTimes(3);
    expect(spawnIde).toHaveBeenCalledWith(["idea", fx.wtDir, "--line", "88", fx.wtFile]);

    // 10. Valid file in Cursor using detected binaryPath -> 200 single-step folder + --goto
    const okCursorResp = await postOpen(
      JSON.stringify({ ide: "cursor", file: fx.wtFile, line: 12 }),
    );
    expect(okCursorResp.status).toBe(200);
    expect((await okCursorResp.json()) as OpenFileSuccessResponse).toEqual({
      ok: true,
      ide: "cursor",
      file: fx.wtFile,
      line: 12,
      projectRoot: fx.wtDir,
      command: ["/usr/local/bin/cursor", fx.wtDir, "--goto", `${fx.wtFile}:12`],
      commands: [["/usr/local/bin/cursor", fx.wtDir, "--goto", `${fx.wtFile}:12`]],
    });
    expect(spawnIde).toHaveBeenCalledTimes(4);
  });

  test("returns 500 SPAWN_FAILED when IDE launcher throws", async () => {
    const fx = createSecurityFixture();
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: fx.repoDir,
      dbPath: "/mock/agy.db",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        gitCollector: {
          name: "git",
          async collect() {
            return {
              data: { worktrees: [], conflicts: [] },
              health: { ok: true, source: fx.repoDir },
            };
          },
        },
      },
      spawnIde: () => {
        throw new Error("idea binary not found in PATH");
      },
      detectIdes: makeStubDetectIdes({ idea: "idea" }),
    });
    activeServers.push(handle);

    const resp = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ide: "idea", file: fx.repoFile, line: 1 }),
    });
    expect(resp.status).toBe(500);
    expect((await resp.json()) as OpenFileErrorResponse).toEqual({
      ok: false,
      code: "SPAWN_FAILED",
      error: "idea binary not found in PATH",
    });
  });

  test("multi-repo POST /api/open allows auto-detected primary & secondary Swarm repos/worktrees while blocking sibling prefix & symlink escapes", async () => {
    const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-multirepo-sec-")));
    tempDirs.push(baseDir);

    const unrelatedCwd = join(baseDir, "unrelated-cwd");
    const repoA = join(baseDir, "repo-a");
    const repoB = join(baseDir, "repo-b");
    const repoBWt = join(baseDir, "repo-b-wt-feat");
    const repoBEvil = join(baseDir, "repo-b-evil");
    const outsideDir = join(baseDir, "outside");

    mkdirSync(unrelatedCwd, { recursive: true });
    mkdirSync(join(repoA, "src"), { recursive: true });
    mkdirSync(join(repoB, "src"), { recursive: true });
    mkdirSync(join(repoBWt, "src"), { recursive: true });
    mkdirSync(repoBEvil, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const unrelatedCwdFile = join(unrelatedCwd, "private.txt");
    const repoAFile = join(repoA, "src", "a.ts");
    const repoBFile = join(repoB, "src", "b.ts");
    const repoBWtFile = join(repoBWt, "src", "wt.ts");
    const repoBEvilFile = join(repoBEvil, "secret.txt");
    const outsideFile = join(outsideDir, "outside.txt");
    const escapeLinkInRepoB = join(repoB, "escape-link.ts");

    writeFileSync(unrelatedCwdFile, "home secret\n");
    writeFileSync(repoAFile, "export const a = 1;\n");
    writeFileSync(repoBFile, "export const b = 2;\n");
    writeFileSync(repoBWtFile, "export const wt = 3;\n");
    writeFileSync(repoBEvilFile, "evil secret\n");
    writeFileSync(outsideFile, "outside secret\n");
    symlinkSync(outsideFile, escapeLinkInRepoB);

    const spawnIde = mock((_cmd: string[]) => {});

    const swarmCollector: SwarmCollector = {
      name: "swarm",
      async collect() {
        return {
          data: [
            {
              swarmId: "s-a",
              rootConversationId: "r-a",
              title: "Swarm A",
              repoPath: repoA,
              createdAt: "2026-11-29T13:00:00Z",
              boardHead: 1,
              goal: null,
              threads: [],
              members: [],
              edges: [],
              events: [],
            },
            {
              swarmId: "s-b",
              rootConversationId: "r-b",
              title: "Swarm B",
              repoPath: repoB,
              createdAt: "2026-11-29T12:00:00Z",
              boardHead: 1,
              goal: null,
              threads: [],
              members: [],
              edges: [],
              events: [],
            },
          ],
          health: { ok: true, source: "/mock/brain" },
        };
      },
    };

    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: unrelatedCwd,
      repoExplicit: false,
      dbPath: "/mock/agy.db",
      brainDir: "/mock/brain",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        swarmCollector,
        createGitCollector: (rp: string): WorktreeCollector => ({
          name: "git",
          async collect() {
            if (rp === repoA) {
              return {
                data: {
                  worktrees: [
                    {
                      path: repoA,
                      name: "repo-a",
                      branch: "main",
                      head: "1111111",
                      detached: false,
                      bare: false,
                      isMain: true,
                      locked: false,
                      prunable: false,
                      changes: [],
                      isDirty: false,
                    },
                  ],
                  conflicts: [],
                },
                health: { ok: true, source: repoA },
              };
            }
            if (rp === repoB) {
              return {
                data: {
                  worktrees: [
                    {
                      path: repoB,
                      name: "repo-b",
                      branch: "main",
                      head: "2222222",
                      detached: false,
                      bare: false,
                      isMain: true,
                      locked: false,
                      prunable: false,
                      changes: [],
                      isDirty: false,
                    },
                    {
                      path: repoBWt,
                      name: "repo-b-wt-feat",
                      branch: "feat/b",
                      head: "3333333",
                      detached: false,
                      bare: false,
                      isMain: false,
                      locked: false,
                      prunable: false,
                      changes: [],
                      isDirty: false,
                    },
                  ],
                  conflicts: [],
                },
                health: { ok: true, source: repoB },
              };
            }
            return {
              data: { worktrees: [], conflicts: [] },
              health: { ok: false, source: rp, error: "not git" },
            };
          },
        }),
      },
      spawnIde,
      detectIdes: makeStubDetectIdes({ xcode: "xed", idea: "idea" }),
    });
    activeServers.push(handle);

    // Ensure snapshot is populated and check getAllowedRoots + /api/health
    const snap = await handle.refreshNow();
    expect(snap.repoAutoDetected).toBe(true);
    const roots = getAllowedRoots(config.repoPath, snap);
    expect(roots).toContain(repoA);
    expect(roots).toContain(repoB);
    expect(roots).toContain(repoBWt);
    expect(roots).not.toContain(unrelatedCwd);
    expect(roots).not.toContain(repoBEvil);

    // Explicit --repo still includes config.repoPath
    expect(
      getAllowedRoots(config.repoPath, snap, { repoExplicit: true }),
    ).toContain(unrelatedCwd);

    const healthResp = await fetch(`${handle.url}/api/health`);
    expect(healthResp.status).toBe(200);
    expect(((await healthResp.json()) as HealthResponse).repoPath).toBe(repoA);

    const postOpen = (payload: Record<string, unknown>) =>
      fetch(`${handle.url}/api/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

    // 1. Relative file resolves against auto-detected primary repoA -> 200 (2-step Xcode)
    const relA = await postOpen({ ide: "xcode", file: "src/a.ts", line: 10 });
    expect(relA.status).toBe(200);
    expect((await relA.json()) as OpenFileSuccessResponse).toEqual({
      ok: true,
      ide: "xcode",
      file: repoAFile,
      line: 10,
      projectRoot: repoA,
      command: ["xed", "-l", "10", repoAFile],
      commands: [
        ["xed", repoA],
        ["xed", "-l", "10", repoAFile],
      ],
    });

    // 2. Absolute file inside secondary Swarm's repoB & worktree repoBWt -> 200
    const absB = await postOpen({ ide: "idea", file: repoBFile, line: 5 });
    expect(absB.status).toBe(200);
    const absBWt = await postOpen({ ide: "idea", file: repoBWtFile, line: 22 });
    expect(absBWt.status).toBe(200);
    expect((await absBWt.json()) as OpenFileSuccessResponse).toEqual({
      ok: true,
      ide: "idea",
      file: repoBWtFile,
      line: 22,
      projectRoot: repoBWt,
      command: ["idea", repoBWt, "--line", "22", repoBWtFile],
      commands: [["idea", repoBWt, "--line", "22", repoBWtFile]],
    });

    expect(spawnIde).toHaveBeenCalledTimes(4);

    // 3. Sibling prefix collision repo-b-evil MUST be blocked with 403
    const evilResp = await postOpen({ ide: "idea", file: repoBEvilFile });
    expect(evilResp.status).toBe(403);
    expect((await evilResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });

    // 4. Symlink escape inside repoB MUST be blocked with 403
    const symlinkResp = await postOpen({ ide: "xcode", file: escapeLinkInRepoB });
    expect(symlinkResp.status).toBe(403);
    expect((await symlinkResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });

    // 5. Unrelated launch cwd MUST NOT leak into allowedRoots during auto-detect
    const cwdResp = await postOpen({ ide: "idea", file: unrelatedCwdFile });
    expect(cwdResp.status).toBe(403);
    expect((await cwdResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });

    expect(spawnIde).toHaveBeenCalledTimes(4);
  });

  test("POST /api/open opens recentFiles entry on non-git workspace (200) while blocking ../ escape (403)", async () => {
    const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "agent-board-nongit-open-")));
    tempDirs.push(baseDir);

    const nonGitRepo = join(baseDir, "non-git-app");
    const outsideFile = join(baseDir, "outside.txt");
    mkdirSync(join(nonGitRepo, "src"), { recursive: true });
    const targetFile = join(nonGitRepo, "src", "notes.ts");
    writeFileSync(targetFile, "export const n = 1;\n");
    writeFileSync(outsideFile, "secret\n");

    const spawnIde = mock((_cmd: string[]) => {});
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: nonGitRepo,
      repoExplicit: true,
      dbPath: "/mock/agy.db",
      brainDir: "/mock/brain",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        gitCollector: {
          name: "git",
          async collect() {
            return {
              data: { worktrees: [], conflicts: [] },
              health: { ok: false, source: nonGitRepo, error: "not a git repository" },
            };
          },
        },
        swarmCollector: {
          name: "swarm",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/brain" } };
          },
        },
      },
      spawnIde,
      detectIdes: makeStubDetectIdes({ xcode: "xed" }),
    });
    activeServers.push(handle);

    const snap = await handle.refreshNow();
    expect(snap.worktrees).toHaveLength(0);
    const recentEntry = snap.recentFiles?.find((f) => f.path === "src/notes.ts");
    expect(recentEntry).toBeDefined();

    // Valid recentFiles entry opens cleanly with 200 (2-step Xcode: folder + file:line)
    const okResp = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ide: "xcode", file: recentEntry!.absolutePath, line: 4 }),
    });
    expect(okResp.status).toBe(200);
    expect((await okResp.json()) as OpenFileSuccessResponse).toEqual({
      ok: true,
      ide: "xcode",
      file: targetFile,
      line: 4,
      projectRoot: nonGitRepo,
      command: ["xed", "-l", "4", targetFile],
      commands: [
        ["xed", nonGitRepo],
        ["xed", "-l", "4", targetFile],
      ],
    });
    expect(spawnIde).toHaveBeenCalledTimes(2);

    // Traversal escape out of non-git workspace MUST still fail with 403
    const escResp = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ide: "xcode", file: "../outside.txt" }),
    });
    expect(escResp.status).toBe(403);
    expect((await escResp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
    });
    expect(spawnIde).toHaveBeenCalledTimes(2);
  });

  test("enforces CSRF, Host, Origin, Sec-Fetch-Site, Content-Type (415), and 16KB body-size (413) guards", async () => {
    const fx = createSecurityFixture();
    const spawnIde = mock((_cmd: string[]) => {});
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: fx.repoDir,
      repoExplicit: true,
      dbPath: "/mock/agy.db",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        gitCollector: {
          name: "git",
          async collect() {
            return {
              data: { worktrees: [], conflicts: [] },
              health: { ok: true, source: fx.repoDir },
            };
          },
        },
      },
      spawnIde,
      detectIdes: makeStubDetectIdes({ cursor: "/usr/local/bin/cursor" }),
    });
    activeServers.push(handle);

    const validBody = JSON.stringify({
      ide: "cursor",
      file: fx.repoFile,
      line: 1,
    });

    // 1. text/plain CORS simple request -> 415
    const wrongContentType = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: validBody,
    });
    expect(wrongContentType.status).toBe(415);
    expect((await wrongContentType.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_JSON",
    });

    // 2. Cross-origin Origin header -> 403
    const evilOrigin = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: validBody,
    });
    expect(evilOrigin.status).toBe(403);

    // 3. Origin: null -> 403
    const nullOrigin = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "null",
      },
      body: validBody,
    });
    expect(nullOrigin.status).toBe(403);

    // 4. Sec-Fetch-Site: cross-site -> 403
    const crossSite = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
      },
      body: validBody,
    });
    expect(crossSite.status).toBe(403);

    // 5. DNS-rebinding Host mismatch -> 403 on both /api/open and /
    const port = handle.server.port;
    const evilHostApi = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: {
        Host: `evil.example:${port}`,
        "Content-Type": "application/json",
      },
      body: validBody,
    });
    expect(evilHostApi.status).toBe(403);

    const evilHostRoot = await fetch(`${handle.url}/`, {
      headers: { Host: `evil.example:${port}` },
    });
    expect(evilHostRoot.status).toBe(403);

    // 6. Body > 16KB -> 413
    const oversizedBody = JSON.stringify({
      ide: "cursor",
      file: fx.repoFile,
      padding: "x".repeat(17 * 1024),
    });
    const tooLarge = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedBody,
    });
    expect(tooLarge.status).toBe(413);
    expect((await tooLarge.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_JSON",
    });

    expect(spawnIde).toHaveBeenCalledTimes(0);

    // 7. Valid loopback JSON request with same-origin Origin -> 200
    const okSameOrigin = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Origin: handle.url,
        "Sec-Fetch-Site": "same-origin",
      },
      body: validBody,
    });
    expect(okSameOrigin.status).toBe(200);

    // 8. Valid loopback JSON request with omitted Origin (CLI/curl) -> 200
    const okNoOrigin = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody,
    });
    expect(okNoOrigin.status).toBe(200);
    expect(spawnIde).toHaveBeenCalledTimes(2);
  });

  test("rejects uninstalled IDEs (including Xcode CLT stub only) with 400 INVALID_IDE and 0 spawnIde calls", async () => {
    const fx = createSecurityFixture();
    const spawnIde = mock((_cmd: string[]) => {});
    const config: AppConfig = {
      host: "127.0.0.1",
      port: 0,
      repoPath: fx.repoDir,
      repoExplicit: true,
      dbPath: "/mock/agy.db",
      pollIntervalMs: 60_000,
      sseHeartbeatMs: 60_000,
      sqliteBusyTimeoutMs: 1000,
      lookbackHours: 24,
    };

    // Simulate a Mac with only the /usr/bin/xed CLT stub (no Xcode.app)
    const cltOnlyFiles = new Set(["/usr/bin/xed", "/usr/local/bin/cursor"]);
    const handle = createBoardServer(config, {
      collectors: {
        agyCollector: {
          name: "agy",
          async collect() {
            return { data: [], health: { ok: true, source: "/mock/agy.db" } };
          },
        },
        gitCollector: {
          name: "git",
          async collect() {
            return {
              data: { worktrees: [], conflicts: [] },
              health: { ok: true, source: fx.repoDir },
            };
          },
        },
      },
      spawnIde,
      detectIdes: () =>
        detectInstalledIdes({
          env: { PATH: "/usr/local/bin:/usr/bin" },
          home: "/Users/dev",
          exists: (p) => cltOnlyFiles.has(p),
        }),
    });
    activeServers.push(handle);

    const resp = await fetch(`${handle.url}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ide: "xcode", file: fx.repoFile, line: 1 }),
    });
    expect(resp.status).toBe(400);
    expect((await resp.json()) as OpenFileErrorResponse).toMatchObject({
      ok: false,
      code: "INVALID_IDE",
    });
    expect(spawnIde).toHaveBeenCalledTimes(0);
  });
});
