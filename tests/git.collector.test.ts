import { afterEach, describe, expect, test } from "bun:test";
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
  detectConflicts,
  GitWorktreeCollector,
  parseGitStatusPorcelain,
  parseWorktreeListPorcelain,
  scanRecentWorkspaceFiles,
} from "../src/collectors/git.ts";
import type { WorktreeInfo } from "../src/types.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[], allowFail = false): string {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  const stdout = result.stdout.toString("utf8");
  const stderr = result.stderr.toString("utf8");
  if (!allowFail && result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (exit ${result.exitCode}): ${stderr || stdout}`,
    );
  }
  return stdout;
}

function initGitRepo(repoPath: string): void {
  mkdirSync(repoPath, { recursive: true });
  runGit(repoPath, ["init", "-b", "main"]);
  runGit(repoPath, ["config", "user.name", "Agent Board Test"]);
  runGit(repoPath, ["config", "user.email", "test@agent-board.local"]);
  runGit(repoPath, ["config", "commit.gpgsign", "false"]);
}

function commitAll(repoPath: string, message: string): void {
  runGit(repoPath, ["add", "-A"]);
  runGit(repoPath, [
    "-c",
    "user.name=Agent Board Test",
    "-c",
    "user.email=test@agent-board.local",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    message,
  ]);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("parseWorktreeListPorcelain", () => {
  test("parses main, linked branch, detached, bare, locked, prunable, and unborn entries", () => {
    const output = [
      "worktree /workspace/app",
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      "worktree /workspace/app-wt-auth",
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/feat/auth",
      "locked working on auth",
      "",
      "worktree /workspace/app-detached",
      "HEAD 3333333333333333333333333333333333333333",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /workspace/app-bare.git",
      "HEAD 0000000000000000000000000000000000000000",
      "bare",
      "",
    ].join("\n");

    const parsed = parseWorktreeListPorcelain(output);
    expect(parsed).toHaveLength(4);

    expect(parsed[0]).toMatchObject({
      path: "/workspace/app",
      name: "app",
      branch: "main",
      head: "1111111111111111111111111111111111111111",
      isMain: true,
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
      isDirty: false,
      changes: [],
    });

    expect(parsed[1]).toMatchObject({
      path: "/workspace/app-wt-auth",
      name: "app-wt-auth",
      branch: "feat/auth",
      isMain: false,
      locked: true,
      prunable: false,
    });

    expect(parsed[2]).toMatchObject({
      path: "/workspace/app-detached",
      branch: null,
      detached: true,
      prunable: true,
      isMain: false,
    });

    expect(parsed[3]).toMatchObject({
      path: "/workspace/app-bare.git",
      head: null,
      bare: true,
      isMain: false,
    });
  });
});

describe("parseGitStatusPorcelain", () => {
  test("parses NUL-delimited (-z) status including renames, copies, spaces, Unicode, unmerged, and ignores !!", () => {
    const wtRoot = "/repo/wt-a";
    const raw = [
      " M src/app.ts",
      "A  src/new file.ts",
      "R  src/renamed 路径.ts\0src/old name.ts",
      "C  src/copy.ts\0src/base.ts",
      "UU src/conflict.ts",
      "?? notes/todo.md",
      "!! dist/ignored.js",
    ].join("\0") + "\0";

    const changes = parseGitStatusPorcelain(raw, wtRoot);
    expect(changes.map((c) => c.path)).toEqual([
      "notes/todo.md",
      "src/app.ts",
      "src/conflict.ts",
      "src/copy.ts",
      "src/new file.ts",
      "src/renamed 路径.ts",
    ]);

    const app = changes.find((c) => c.path === "src/app.ts");
    expect(app).toEqual({
      path: "src/app.ts",
      absolutePath: join(wtRoot, "src/app.ts"),
      porcelainCode: " M",
      status: "modified",
      staged: false,
      unstaged: true,
    });

    const renamed = changes.find((c) => c.path === "src/renamed 路径.ts");
    expect(renamed).toEqual({
      path: "src/renamed 路径.ts",
      originalPath: "src/old name.ts",
      absolutePath: join(wtRoot, "src/renamed 路径.ts"),
      porcelainCode: "R ",
      status: "renamed",
      staged: true,
      unstaged: false,
    });

    const unmerged = changes.find((c) => c.path === "src/conflict.ts");
    expect(unmerged).toMatchObject({
      porcelainCode: "UU",
      status: "unmerged",
      unstaged: true,
    });

    const untracked = changes.find((c) => c.path === "notes/todo.md");
    expect(untracked).toMatchObject({
      porcelainCode: "??",
      status: "untracked",
      staged: false,
      unstaged: true,
    });
  });

  test("parses newline-delimited porcelain fallback with quoted rename paths", () => {
    const wtRoot = "/repo/wt-b";
    const raw = [
      'R  "src/old file.ts" -> "src/new file.ts"',
      "MM src/both.ts",
      " D src/removed.ts",
    ].join("\n");

    const changes = parseGitStatusPorcelain(raw, wtRoot);
    expect(changes).toHaveLength(3);

    const both = changes.find((c) => c.path === "src/both.ts");
    expect(both).toMatchObject({
      status: "modified",
      staged: true,
      unstaged: true,
    });

    const renamed = changes.find((c) => c.path === "src/new file.ts");
    expect(renamed).toMatchObject({
      status: "renamed",
      originalPath: "src/old file.ts",
    });

    const deleted = changes.find((c) => c.path === "src/removed.ts");
    expect(deleted).toMatchObject({
      status: "deleted",
      staged: false,
      unstaged: true,
    });
  });

  test("preserves backslashes in valid macOS filenames", () => {
    const wtRoot = "/repo/wt-mac";
    const raw = "?? src/foo\\bar.ts\0";
    const changes = parseGitStatusPorcelain(raw, wtRoot);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      path: "src/foo\\bar.ts",
      absolutePath: join(wtRoot, "src/foo\\bar.ts"),
    });
  });
});

describe("detectConflicts", () => {
  function makeWorktree(
    path: string,
    branch: string,
    files: Array<{ path: string; code: string; status: WorktreeInfo["changes"][number]["status"] }>,
  ): WorktreeInfo {
    return {
      path,
      name: path.split("/").pop() ?? path,
      branch,
      head: "abcdef1234567890",
      detached: false,
      bare: false,
      isMain: branch === "main",
      locked: false,
      prunable: false,
      isDirty: files.length > 0,
      changes: files.map((f) => ({
        path: f.path,
        absolutePath: `${path}/${f.path}`,
        porcelainCode: f.code,
        status: f.status,
        staged: f.code[0] !== " " && f.code[0] !== "?",
        unstaged: f.code[1] !== " ",
      })),
    };
  }

  test("detects medium (2 wt), high (>=3 wt), and git-unmerged conflicts with deterministic sorting", () => {
    const wtMain = makeWorktree("/repos/main", "main", [
      { path: "src/shared-two.ts", code: " M", status: "modified" },
      { path: "src/shared-three.ts", code: " M", status: "modified" },
      { path: "src/unmerged.ts", code: "UU", status: "unmerged" },
      { path: "src/only-main.ts", code: " M", status: "modified" },
    ]);
    const wtA = makeWorktree("/repos/wt-a", "feat-a", [
      { path: "src/shared-two.ts", code: "M ", status: "modified" },
      { path: "src/shared-three.ts", code: " M", status: "modified" },
      { path: "src/unmerged.ts", code: " M", status: "modified" },
    ]);
    const wtB = makeWorktree("/repos/wt-b", "feat-b", [
      { path: "src/shared-three.ts", code: "A ", status: "added" },
    ]);

    const conflicts = detectConflicts([wtMain, wtA, wtB]);
    expect(conflicts).toHaveLength(3);

    // High severity first, then ascending by file
    expect(conflicts[0]).toMatchObject({
      file: "src/shared-three.ts",
      kind: "cross-worktree",
      severity: "high",
    });
    expect(conflicts[0]?.worktrees).toHaveLength(3);

    expect(conflicts[1]).toMatchObject({
      file: "src/unmerged.ts",
      kind: "git-unmerged",
      severity: "high",
    });
    expect(conflicts[1]?.worktrees).toHaveLength(2);

    expect(conflicts[2]).toMatchObject({
      file: "src/shared-two.ts",
      kind: "cross-worktree",
      severity: "medium",
    });
    expect(conflicts[2]?.worktrees).toHaveLength(2);
  });
});

describe("GitWorktreeCollector (real temporary git repositories)", () => {
  test("detects cross-worktree medium (2 worktrees) and high (3 worktrees) conflicts", async () => {
    const baseDir = createTempDir("agent-board-git-");
    const mainRepo = join(baseDir, "repo-main");
    const wtA = join(baseDir, "repo-wt-a");
    const wtB = join(baseDir, "repo-wt-b");

    initGitRepo(mainRepo);
    mkdirSync(join(mainRepo, "src"), { recursive: true });
    writeFileSync(join(mainRepo, "src", "shared.ts"), "export const v = 1;\n");
    writeFileSync(join(mainRepo, "src", "clean.ts"), "export const clean = true;\n");
    commitAll(mainRepo, "initial commit");

    runGit(mainRepo, ["worktree", "add", "-b", "feat/a", wtA]);
    runGit(mainRepo, ["worktree", "add", "-b", "feat/b", wtB]);

    // Modify same relative path in 2 worktrees -> medium cross-worktree conflict
    writeFileSync(join(mainRepo, "src", "shared.ts"), "export const v = 2;\n");
    writeFileSync(join(wtA, "src", "shared.ts"), "export const v = 3;\n");
    writeFileSync(join(wtA, "src", "only-a.ts"), "export const a = 1;\n");

    const collector = new GitWorktreeCollector({ repoPath: mainRepo });
    const first = await collector.collect();

    expect(first.health.ok).toBe(true);
    expect(first.data.worktrees).toHaveLength(3);
    expect(first.data.worktrees[0]?.isMain).toBe(true);
    expect(first.data.worktrees[0]?.path).toBe(mainRepo);
    expect(first.data.worktrees.filter((w) => w.isDirty)).toHaveLength(2);

    expect(first.data.conflicts).toHaveLength(1);
    expect(first.data.conflicts[0]).toMatchObject({
      file: "src/shared.ts",
      kind: "cross-worktree",
      severity: "medium",
    });
    expect(
      first.data.conflicts[0]?.worktrees.map((w) => w.absolutePath).sort(),
    ).toEqual([
      join(mainRepo, "src", "shared.ts"),
      join(wtA, "src", "shared.ts"),
    ].sort());

    // Modify the same file in the 3rd worktree -> escalates to high severity
    writeFileSync(join(wtB, "src", "shared.ts"), "export const v = 4;\n");

    const second = await collector.collect();
    expect(second.health.ok).toBe(true);
    expect(second.data.conflicts).toHaveLength(1);
    expect(second.data.conflicts[0]).toMatchObject({
      file: "src/shared.ts",
      kind: "cross-worktree",
      severity: "high",
    });
    expect(second.data.conflicts[0]?.worktrees).toHaveLength(3);
  });

  test("detects real git-unmerged (UU) conflict in a worktree", async () => {
    const baseDir = createTempDir("agent-board-git-unmerged-");
    const mainRepo = join(baseDir, "repo-main");
    const wtConflict = join(baseDir, "repo-wt-merge");

    initGitRepo(mainRepo);
    writeFileSync(join(mainRepo, "conflict.txt"), "base line\n");
    commitAll(mainRepo, "base");

    // Diverge branch feat/conflict from main
    runGit(mainRepo, ["worktree", "add", "-b", "feat/conflict", wtConflict]);
    writeFileSync(join(mainRepo, "conflict.txt"), "main branch change\n");
    commitAll(mainRepo, "main edits conflict.txt");

    writeFileSync(join(wtConflict, "conflict.txt"), "feature branch change\n");
    commitAll(wtConflict, "feature edits conflict.txt");

    // Trigger real merge conflict inside wtConflict (expected non-zero exit)
    runGit(wtConflict, ["merge", "main"], true);

    const collector = new GitWorktreeCollector({ repoPath: mainRepo });
    const result = await collector.collect();

    expect(result.health.ok).toBe(true);
    expect(result.data.conflicts).toHaveLength(1);
    expect(result.data.conflicts[0]).toMatchObject({
      file: "conflict.txt",
      kind: "git-unmerged",
      severity: "high",
    });
    expect(result.data.conflicts[0]?.worktrees[0]).toMatchObject({
      worktreePath: wtConflict,
      porcelainCode: "UU",
      status: "unmerged",
    });
  });

  test("degrades gracefully on a non-git directory and missing path", async () => {
    const plainDir = createTempDir("agent-board-non-git-");
    writeFileSync(join(plainDir, "readme.txt"), "not a git repo\n");

    const nonGitCollector = new GitWorktreeCollector({ repoPath: plainDir });
    const nonGitResult = await nonGitCollector.collect();
    expect(nonGitResult.health.ok).toBe(false);
    expect(nonGitResult.health.source).toBe(plainDir);
    expect(nonGitResult.health.error).toBeDefined();
    expect(nonGitResult.data.worktrees).toEqual([]);
    expect(nonGitResult.data.conflicts).toEqual([]);

    const missingPath = join(plainDir, "does-not-exist");
    const missingCollector = new GitWorktreeCollector({ repoPath: missingPath });
    const missingResult = await missingCollector.collect();
    expect(missingResult.health.ok).toBe(false);
    expect(missingResult.health.error).toContain("not found");
    expect(missingResult.data.worktrees).toEqual([]);
    expect(missingResult.data.conflicts).toEqual([]);
  });

  test("terminates hung git subprocess on commandTimeoutMs and reports timeout in health", async () => {
    const dir = createTempDir("agent-board-git-timeout-");
    const fakeGit = join(dir, "fake-git.js");
    writeFileSync(
      fakeGit,
      `#!${process.argv[0]!}\nawait Bun.sleep(10_000);\n`,
    );
    const chmodRes = Bun.spawnSync(["chmod", "755", fakeGit], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(chmodRes.exitCode).toBe(0);

    const collector = new GitWorktreeCollector({
      repoPath: dir,
      commandTimeoutMs: 250,
      gitBin: fakeGit,
    });

    const start = Date.now();
    const result = await collector.collect();
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(3000);
    expect(result.health.ok).toBe(false);
    expect(result.health.error).toContain("timed out after 250ms");
    expect(result.data.worktrees).toEqual([]);
  });

  test("reports non-fatal health error when per-worktree git status fails or times out while keeping other worktrees", async () => {
    const dir = createTempDir("agent-board-git-wt-fail-");
    const wtGood = join(dir, "wt-good");
    const wtHung = join(dir, "wt-hung");
    mkdirSync(wtGood, { recursive: true });
    mkdirSync(wtHung, { recursive: true });

    const fakeGit = join(dir, "fake-git-partial.js");
    const porcelainList = [
      `worktree ${wtGood}`,
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      `worktree ${wtHung}`,
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/feat/hung",
      "",
    ].join("\n");

    writeFileSync(
      fakeGit,
      [
        `#!${process.argv[0]!}`,
        "const args = process.argv.slice(2);",
        `const listOut = ${JSON.stringify(porcelainList)};`,
        `const hungPath = ${JSON.stringify(wtHung)};`,
        'if (args.includes("worktree")) {',
        "  process.stdout.write(listOut);",
        "  process.exit(0);",
        "}",
        'if (args.includes("status")) {',
        "  if (args.includes(hungPath)) {",
        "    await Bun.sleep(10_000);",
        "  }",
        '  process.stdout.write(" M src/ok.ts\\0");',
        "  process.exit(0);",
        "}",
      ].join("\n"),
    );
    const chmodRes = Bun.spawnSync(["chmod", "755", fakeGit], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(chmodRes.exitCode).toBe(0);

    const collector = new GitWorktreeCollector({
      repoPath: wtGood,
      commandTimeoutMs: 400,
      gitBin: fakeGit,
    });

    const result = await collector.collect();
    expect(result.data.worktrees).toHaveLength(2);
    const good = result.data.worktrees.find((w) => w.path === wtGood)!;
    expect(good.isDirty).toBe(true);
    expect(good.changes.map((c) => c.path)).toEqual(["src/ok.ts"]);
    expect(result.health.ok).toBe(false);
    expect(result.health.error).toContain(wtHung);
    expect(result.health.error).toContain("timed out after 400ms");
  });
});

describe("scanRecentWorkspaceFiles (non-git workspace fallback)", () => {
  function setMtime(filePath: string, touchStamp: string): void {
    const res = Bun.spawnSync(["touch", "-t", touchStamp, filePath], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(`touch failed: ${res.stderr.toString("utf8")}`);
    }
  }

  test("sorts newest-first with path tie-break, skips noisy dirs/files/symlinks/large files, and enforces caps", () => {
    const root = createTempDir("agent-board-recent-files-");
    const outside = createTempDir("agent-board-recent-outside-");

    mkdirSync(join(root, "src", "nested"), { recursive: true });
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(root, "d1", "d2", "d3"), { recursive: true });

    const fileOlder = join(root, "src", "older.ts");
    const fileTieB = join(root, "src", "b-tie.ts");
    const fileTieA = join(root, "src", "a-tie.ts");
    const fileNewest = join(root, "README.md");
    const fileLarge = join(root, "big.bin");
    const fileDeep = join(root, "d1", "d2", "d3", "too-deep.ts");
    const fileDsStore = join(root, ".DS_Store");
    const fileGit = join(root, ".git", "HEAD");
    const fileNodeMod = join(root, "node_modules", "pkg", "index.js");
    const outsideSecret = join(outside, "secret.txt");

    writeFileSync(fileOlder, "old\n");
    writeFileSync(fileTieB, "tie-b\n");
    writeFileSync(fileTieA, "tie-a\n");
    writeFileSync(fileNewest, "# newest\n");
    writeFileSync(fileLarge, "x".repeat(512));
    writeFileSync(fileDeep, "deep\n");
    writeFileSync(fileDsStore, "junk");
    writeFileSync(fileGit, "ref: refs/heads/main\n");
    writeFileSync(fileNodeMod, "module.exports = {};\n");
    writeFileSync(outsideSecret, "secret\n");

    // File symlink and directory symlink must NEVER be followed
    symlinkSync(outsideSecret, join(root, "link-file.txt"));
    symlinkSync(outside, join(root, "link-dir"));

    // Deterministic mtimes (newest -> tie pair -> older)
    setMtime(fileOlder, "202611290900.00");
    setMtime(fileTieB, "202611291000.00");
    setMtime(fileTieA, "202611291000.00");
    setMtime(fileNewest, "202611291100.00");
    setMtime(fileDeep, "202611291200.00");

    const entries = scanRecentWorkspaceFiles(root, {
      maxFileSizeBytes: 256,
      maxDepth: 2,
    });

    expect(entries.map((e) => e.path)).toEqual([
      "README.md",
      "src/a-tie.ts",
      "src/b-tie.ts",
      "src/older.ts",
    ]);
    expect(entries[0]).toMatchObject({
      path: "README.md",
      absolutePath: fileNewest,
      sizeBytes: 9,
    });
    expect(entries[0]!.modifiedAtMs).toBeGreaterThan(entries[1]!.modifiedAtMs);
    expect(entries[1]!.modifiedAtMs).toBe(entries[2]!.modifiedAtMs);

    // maxFiles cap retains only top N newest entries
    const capped = scanRecentWorkspaceFiles(root, {
      maxFileSizeBytes: 256,
      maxDepth: 2,
      maxFiles: 2,
    });
    expect(capped.map((e) => e.path)).toEqual(["README.md", "src/a-tie.ts"]);

    // Missing directory & non-directory path degrade gracefully to []
    expect(scanRecentWorkspaceFiles(join(root, "missing-dir"))).toEqual([]);
    expect(scanRecentWorkspaceFiles(fileNewest)).toEqual([]);
  });

  test("does not burn maxEntriesScanned budget on ignored directories, ignored files, or symlinks", () => {
    const root = createTempDir("agent-board-scan-budget-");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    mkdirSync(join(root, "dist"), { recursive: true });
    mkdirSync(join(root, "build"), { recursive: true });
    writeFileSync(join(root, ".DS_Store"), "junk");
    writeFileSync(join(root, "z-real-file.ts"), "export const ok = 1;\n");

    // Budget of 1 should still reach z-real-file.ts despite 5 skipped entries sorting ahead of it
    const entries = scanRecentWorkspaceFiles(root, { maxEntriesScanned: 1 });
    expect(entries.map((e) => e.path)).toEqual(["z-real-file.ts"]);
  });
});
