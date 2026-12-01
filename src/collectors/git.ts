import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type {
  CollectorOutput,
  ConflictAlert,
  ConflictSeverity,
  ConflictWorktreeRef,
  GitFileChange,
  GitFileStatus,
  GitWorktreeCollectorOptions,
  GitWorktreeData,
  WorktreeCollector,
  WorktreeInfo,
  WorkspaceFileEntry,
} from "../types.ts";

const UNMERGED_PORCELAIN_CODES = new Set<string>([
  "DD",
  "AU",
  "UD",
  "UA",
  "DU",
  "AA",
  "UU",
]);

const DEFAULT_RECENT_MAX_FILES = 60;
const DEFAULT_RECENT_MAX_ENTRIES = 2000;
const DEFAULT_RECENT_MAX_DEPTH = 6;
const DEFAULT_RECENT_MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024;

const SKIPPED_SCAN_DIRS = new Set<string>([
  ".git",
  "node_modules",
  ".bun",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  "dist",
  "build",
  "target",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  "DerivedData",
]);

const SKIPPED_SCAN_FILES = new Set<string>([".DS_Store"]);

export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 10_000;
const GIT_KILL_GRACE_MS = 500;

export interface ScanRecentFilesOptions {
  /** Maximum number of recently modified files to return (default: 60) */
  maxFiles?: number;
  /** Alias for `maxFiles` */
  limit?: number;
  /** Maximum total directory entries scanned before stopping (default: 2000) */
  maxEntriesScanned?: number;
  /** Alias for `maxEntriesScanned` */
  maxEntries?: number;
  /** Maximum subdirectory depth relative to `repoPath` (default: 6) */
  maxDepth?: number;
  /** Maximum regular file size in bytes (default: 2 * 1024 * 1024) */
  maxFileSizeBytes?: number;
}

interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function toPosixRepoPath(rawPath: string): string {
  return rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
}

function unquoteGitPath(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    const inner = raw.slice(1, -1);
    const bytes: number[] = [];
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === "\\" && i + 1 < inner.length) {
        const next = inner[i + 1];
        if (next === "n") {
          bytes.push(0x0a);
          i += 1;
        } else if (next === "t") {
          bytes.push(0x09);
          i += 1;
        } else if (next === "r") {
          bytes.push(0x0d);
          i += 1;
        } else if (next === '"' || next === "\\") {
          bytes.push(next.charCodeAt(0));
          i += 1;
        } else if (
          next !== undefined &&
          /[0-7]/.test(next) &&
          i + 3 < inner.length &&
          /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))
        ) {
          bytes.push(Number.parseInt(inner.slice(i + 1, i + 4), 8));
          i += 3;
        } else {
          const encoded = Buffer.from(next ?? "", "utf8");
          for (const b of encoded) bytes.push(b);
          i += 1;
        }
      } else {
        const encoded = Buffer.from(ch ?? "", "utf8");
        for (const b of encoded) bytes.push(b);
      }
    }
    return Buffer.from(bytes).toString("utf8");
  }
  return raw;
}

function classifyPorcelainCode(porcelainCode: string): {
  status: GitFileStatus;
  staged: boolean;
  unstaged: boolean;
} {
  const x = porcelainCode[0] ?? " ";
  const y = porcelainCode[1] ?? " ";

  if (UNMERGED_PORCELAIN_CODES.has(porcelainCode)) {
    return { status: "unmerged", staged: false, unstaged: true };
  }

  if (porcelainCode === "??") {
    return { status: "untracked", staged: false, unstaged: true };
  }

  const staged = x !== " " && x !== "?" && x !== "!";
  const unstaged = y !== " " && y !== "?" && y !== "!";

  let status: GitFileStatus = "unknown";
  if (x === "R" || y === "R") {
    status = "renamed";
  } else if (x === "C" || y === "C") {
    status = "copied";
  } else if (x === "A" || y === "A") {
    status = "added";
  } else if (x === "D" || y === "D") {
    status = "deleted";
  } else if (x === "M" || y === "M" || x === "T" || y === "T") {
    status = "modified";
  }

  return { status, staged, unstaged };
}

function createFileChange(
  porcelainCode: string,
  rawPath: string,
  worktreePath: string,
  rawOriginalPath?: string,
): GitFileChange | null {
  if (porcelainCode === "!!") {
    return null;
  }

  const relPath = toPosixRepoPath(rawPath);
  if (relPath.length === 0) {
    return null;
  }

  const { status, staged, unstaged } = classifyPorcelainCode(porcelainCode);
  const change: GitFileChange = {
    path: relPath,
    absolutePath: resolve(worktreePath, relPath),
    porcelainCode,
    status,
    staged,
    unstaged,
  };

  if (rawOriginalPath !== undefined && rawOriginalPath.length > 0) {
    change.originalPath = toPosixRepoPath(rawOriginalPath);
  }

  return change;
}

/**
 * Pure parser for `git worktree list --porcelain` stdout.
 * Returns `WorktreeInfo[]` with empty `changes` and `isDirty: false`.
 */
export function parseWorktreeListPorcelain(output: string): WorktreeInfo[] {
  const worktrees: WorktreeInfo[] = [];
  const lines = output.split(/\r?\n/);

  interface DraftWorktree {
    path: string;
    head: string | null;
    branch: string | null;
    detached: boolean;
    bare: boolean;
    locked: boolean;
    prunable: boolean;
  }

  let current: DraftWorktree | null = null;

  const flush = (): void => {
    if (current === null || current.path.length === 0) {
      current = null;
      return;
    }
    const index = worktrees.length;
    const trimmedPath = current.path;
    const name = basename(trimmedPath) || trimmedPath;

    worktrees.push({
      path: trimmedPath,
      name,
      branch: current.branch,
      head: current.head,
      detached: current.detached,
      bare: current.bare,
      isMain: index === 0,
      locked: current.locked,
      prunable: current.prunable,
      changes: [],
      isDirty: false,
    });
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine;
    if (line.trim().length === 0) {
      flush();
      continue;
    }

    if (line.startsWith("worktree ")) {
      flush();
      current = {
        path: line.slice("worktree ".length),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      };
      continue;
    }

    if (current === null) {
      continue;
    }

    if (line.startsWith("HEAD ")) {
      const sha = line.slice("HEAD ".length).trim();
      current.head = sha.length > 0 && !/^0+$/.test(sha) ? sha : null;
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      if (ref.startsWith("refs/heads/")) {
        current.branch = ref.slice("refs/heads/".length);
      } else if (ref.length > 0) {
        current.branch = ref;
      }
    } else if (line === "detached") {
      current.detached = true;
      current.branch = null;
    } else if (line === "bare") {
      current.bare = true;
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.locked = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      current.prunable = true;
    }
  }

  flush();

  return worktrees;
}

/**
 * Pure parser for `git status --porcelain=v1 -z` (and line-delimited fallback).
 * Correctly handles renames/copies, unmerged states, spaces, and Unicode paths.
 */
export function parseGitStatusPorcelain(
  output: string,
  worktreePath: string,
): GitFileChange[] {
  if (output.length === 0) {
    return [];
  }

  const changes: GitFileChange[] = [];

  if (output.includes("\0")) {
    const tokens = output.split("\0");
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined || token.length < 4 || token[2] !== " ") {
        continue;
      }

      const porcelainCode = token.slice(0, 2);
      const pathPart = token.slice(3);
      const x = porcelainCode[0] ?? " ";
      const y = porcelainCode[1] ?? " ";

      let originalPath: string | undefined;
      if (x === "R" || x === "C" || y === "R" || y === "C") {
        // In `git status --porcelain=v1 -z`, renames/copies emit:
        //   XY <new_path>\0<orig_path>\0
        const nextToken = tokens[i + 1];
        if (nextToken !== undefined) {
          originalPath = nextToken;
          i += 1;
        }
      }

      const change = createFileChange(
        porcelainCode,
        pathPart,
        worktreePath,
        originalPath,
      );
      if (change !== null) {
        changes.push(change);
      }
    }
  } else {
    const lines = output.split(/\r?\n/);
    for (const line of lines) {
      if (line.length < 4 || line[2] !== " ") {
        continue;
      }

      const porcelainCode = line.slice(0, 2);
      const rest = line.slice(3);
      const x = porcelainCode[0] ?? " ";
      const y = porcelainCode[1] ?? " ";

      let filePath = rest;
      let originalPath: string | undefined;

      if (x === "R" || x === "C" || y === "R" || y === "C") {
        const arrowIndex = rest.indexOf(" -> ");
        if (arrowIndex >= 0) {
          originalPath = unquoteGitPath(rest.slice(0, arrowIndex));
          filePath = unquoteGitPath(rest.slice(arrowIndex + 4));
        } else {
          filePath = unquoteGitPath(rest);
        }
      } else {
        filePath = unquoteGitPath(rest);
      }

      const change = createFileChange(
        porcelainCode,
        filePath,
        worktreePath,
        originalPath,
      );
      if (change !== null) {
        changes.push(change);
      }
    }
  }

  changes.sort((a, b) => {
    const byPath = compareStrings(a.path, b.path);
    if (byPath !== 0) return byPath;
    return compareStrings(a.porcelainCode, b.porcelainCode);
  });

  return changes;
}

function formatWorktreeLabel(ref: ConflictWorktreeRef): string {
  return ref.branch ? `${ref.worktreeName} (${ref.branch})` : ref.worktreeName;
}

/**
 * Pure Conflict Radar detector across all discovered worktrees:
 * - Emits `kind: "git-unmerged"`, `severity: "high"` whenever any worktree has
 *   an unmerged Git status (`DD`, `AU`, `UD`, `UA`, `DU`, `AA`, `UU`), merging
 *   all worktree refs touching that file.
 * - Emits `kind: "cross-worktree"` whenever >= 2 worktrees modify the same
 *   repo-relative file (`severity: "high"` for >= 3 worktrees, `"medium"` for 2).
 * - Sorts deterministically: high severity first, then by `file` path ascending.
 */
export function detectConflicts(
  worktrees: readonly WorktreeInfo[],
): ConflictAlert[] {
  const byFile = new Map<string, Map<string, ConflictWorktreeRef>>();

  for (const wt of worktrees) {
    for (const change of wt.changes) {
      const key = toPosixRepoPath(change.path);
      if (key.length === 0) continue;

      let wtRefs = byFile.get(key);
      if (!wtRefs) {
        wtRefs = new Map<string, ConflictWorktreeRef>();
        byFile.set(key, wtRefs);
      }

      const ref: ConflictWorktreeRef = {
        worktreePath: wt.path,
        worktreeName: wt.name,
        branch: wt.branch,
        absolutePath: change.absolutePath,
        porcelainCode: change.porcelainCode,
        status: change.status,
      };

      const existing = wtRefs.get(wt.path);
      if (
        !existing ||
        (existing.status !== "unmerged" && ref.status === "unmerged")
      ) {
        wtRefs.set(wt.path, ref);
      }
    }
  }

  const alerts: ConflictAlert[] = [];

  for (const [file, wtRefsMap] of byFile.entries()) {
    const refs = Array.from(wtRefsMap.values()).sort((a, b) =>
      compareStrings(a.worktreePath, b.worktreePath),
    );

    const unmergedRefs = refs.filter(
      (ref) =>
        ref.status === "unmerged" ||
        UNMERGED_PORCELAIN_CODES.has(ref.porcelainCode),
    );

    if (unmergedRefs.length > 0) {
      const unmergedSummary = unmergedRefs
        .map((ref) => `${formatWorktreeLabel(ref)} [${ref.porcelainCode}]`)
        .join(", ");
      const message =
        refs.length > unmergedRefs.length
          ? `Unmerged Git conflict in ${unmergedSummary}; also modified across ${refs.length} worktrees`
          : `Unmerged Git conflict in ${unmergedSummary}`;

      alerts.push({
        file,
        severity: "high",
        kind: "git-unmerged",
        worktrees: refs,
        message,
      });
      continue;
    }

    if (refs.length >= 2) {
      const severity: ConflictSeverity = refs.length >= 3 ? "high" : "medium";
      const summary = refs.map(formatWorktreeLabel).join(", ");
      alerts.push({
        file,
        severity,
        kind: "cross-worktree",
        worktrees: refs,
        message: `Modified in ${refs.length} worktrees: ${summary}`,
      });
    }
  }

  const severityRank = (severity: ConflictSeverity): number =>
    severity === "high" ? 0 : 1;

  alerts.sort((a, b) => {
    const bySeverity = severityRank(a.severity) - severityRank(b.severity);
    if (bySeverity !== 0) return bySeverity;
    return compareStrings(a.file, b.file);
  });

  return alerts;
}

/**
 * Strictly read-only fallback scanner returning recently modified regular files
 * inside a non-git workspace directory.
 * - Uses `readdirSync(..., { withFileTypes: true })` and `lstatSync` only.
 * - Never follows symlinks and never throws on missing/unreadable paths.
 * - Skips heavy/noisy build & metadata directories and oversized files (> 2 MB by default).
 * - Sorts deterministically by `modifiedAtMs` desc, tie-break `path` asc.
 */
export function scanRecentWorkspaceFiles(
  repoPath: string,
  options?: ScanRecentFilesOptions,
): WorkspaceFileEntry[] {
  if (!repoPath || repoPath.trim().length === 0) {
    return [];
  }

  const root = resolve(repoPath);
  if (!existsSync(root)) {
    return [];
  }

  const rawMaxFiles = options?.maxFiles ?? options?.limit;
  const maxFiles =
    rawMaxFiles !== undefined && Number.isFinite(rawMaxFiles) && rawMaxFiles >= 0
      ? Math.floor(rawMaxFiles)
      : DEFAULT_RECENT_MAX_FILES;

  if (maxFiles === 0) {
    return [];
  }

  const rawMaxEntries = options?.maxEntriesScanned ?? options?.maxEntries;
  const maxEntriesScanned =
    rawMaxEntries !== undefined &&
    Number.isFinite(rawMaxEntries) &&
    rawMaxEntries >= 0
      ? Math.floor(rawMaxEntries)
      : DEFAULT_RECENT_MAX_ENTRIES;

  const maxDepth =
    options?.maxDepth !== undefined &&
    Number.isFinite(options.maxDepth) &&
    options.maxDepth >= 0
      ? Math.floor(options.maxDepth)
      : DEFAULT_RECENT_MAX_DEPTH;

  const maxFileSizeBytes =
    options?.maxFileSizeBytes !== undefined &&
    Number.isFinite(options.maxFileSizeBytes) &&
    options.maxFileSizeBytes >= 0
      ? Math.floor(options.maxFileSizeBytes)
      : DEFAULT_RECENT_MAX_FILE_SIZE_BYTES;

  const results: WorkspaceFileEntry[] = [];
  const queue: Array<{ dir: string; relPrefix: string; depth: number }> = [
    { dir: root, relPrefix: "", depth: 0 },
  ];

  let queueIdx = 0;
  let entriesScanned = 0;

  while (queueIdx < queue.length && entriesScanned < maxEntriesScanned) {
    const current = queue[queueIdx];
    queueIdx += 1;
    if (!current) break;

    let dirents;
    try {
      dirents = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    dirents.sort((a, b) => compareStrings(a.name, b.name));

    for (const dirent of dirents) {
      if (entriesScanned >= maxEntriesScanned) {
        break;
      }

      if (dirent.isSymbolicLink()) {
        continue;
      }
      if (dirent.isDirectory() && SKIPPED_SCAN_DIRS.has(dirent.name)) {
        continue;
      }
      if (dirent.isFile() && SKIPPED_SCAN_FILES.has(dirent.name)) {
        continue;
      }

      const absPath = join(current.dir, dirent.name);
      const relPath =
        current.relPrefix.length > 0
          ? `${current.relPrefix}/${dirent.name}`
          : dirent.name;

      let stat;
      try {
        stat = lstatSync(absPath);
      } catch {
        continue;
      }

      if (stat.isSymbolicLink()) {
        continue;
      }

      if (stat.isDirectory()) {
        if (SKIPPED_SCAN_DIRS.has(dirent.name)) {
          continue;
        }
        entriesScanned += 1;
        if (current.depth < maxDepth) {
          queue.push({
            dir: absPath,
            relPrefix: relPath,
            depth: current.depth + 1,
          });
        }
        continue;
      }

      if (!stat.isFile()) {
        continue;
      }

      if (SKIPPED_SCAN_FILES.has(dirent.name)) {
        continue;
      }

      entriesScanned += 1;

      if (stat.size > maxFileSizeBytes) {
        continue;
      }

      const modifiedAtMs = Math.round(stat.mtimeMs);
      results.push({
        path: toPosixRepoPath(relPath),
        absolutePath: resolve(absPath),
        sizeBytes: stat.size,
        modifiedAt: new Date(modifiedAtMs).toISOString(),
        modifiedAtMs,
      });
    }
  }

  results.sort((a, b) => {
    if (a.modifiedAtMs !== b.modifiedAtMs) {
      return b.modifiedAtMs - a.modifiedAtMs;
    }
    return compareStrings(a.path, b.path);
  });

  return results.slice(0, maxFiles);
}

async function runGitCommand(
  args: string[],
  timeoutMs: number = DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  gitBin: string = "git",
): Promise<GitCommandResult> {
  const proc = Bun.spawn([gitBin, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
    },
  });

  const stdoutStream =
    proc.stdout && typeof proc.stdout !== "number" ? proc.stdout : null;
  const stderrStream =
    proc.stderr && typeof proc.stderr !== "number" ? proc.stderr : null;

  const stdoutPromise = stdoutStream
    ? Bun.readableStreamToText(stdoutStream).catch(() => "")
    : Promise.resolve("");
  const stderrPromise = stderrStream
    ? Bun.readableStreamToText(stderrStream).catch(() => "")
    : Promise.resolve("");

  let timedOut = false;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill("SIGTERM");
      } catch {
        // Process may have already exited
      }
      killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Process may have already exited
        }
      }, GIT_KILL_GRACE_MS);
      const killTimerObj = killTimer as unknown as { unref?: () => void };
      if (typeof killTimerObj.unref === "function") {
        killTimerObj.unref();
      }
      if (stdoutStream && !stdoutStream.locked) {
        void stdoutStream.cancel().catch(() => {});
      }
      if (stderrStream && !stderrStream.locked) {
        void stderrStream.cancel().catch(() => {});
      }
      reject(new Error(`git ${args.join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    const [exitCode, stdout, stderr] = await Promise.race([
      Promise.all([proc.exited, stdoutPromise, stderrPromise]),
      timeoutPromise,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
    }
    if (!timedOut) {
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
    } else {
      void proc.exited
        .catch(() => undefined)
        .finally(() => {
          if (killTimer !== undefined) {
            clearTimeout(killTimer);
          }
        });
    }
  }
}

/**
 * Out-of-band Git worktree & conflict radar collector.
 */
export class GitWorktreeCollector implements WorktreeCollector {
  readonly name = "git";
  private readonly repoPath: string;
  private readonly commandTimeoutMs: number;
  private readonly gitBin: string;

  constructor(options: GitWorktreeCollectorOptions) {
    this.repoPath = options.repoPath;
    this.commandTimeoutMs =
      options.commandTimeoutMs !== undefined &&
      Number.isFinite(options.commandTimeoutMs) &&
      options.commandTimeoutMs > 0
        ? Math.floor(options.commandTimeoutMs)
        : DEFAULT_GIT_COMMAND_TIMEOUT_MS;
    this.gitBin =
      options.gitBin && options.gitBin.trim().length > 0
        ? options.gitBin
        : "git";
  }

  async collect(): Promise<CollectorOutput<GitWorktreeData>> {
    if (!existsSync(this.repoPath)) {
      return {
        data: { worktrees: [], conflicts: [] },
        health: {
          ok: false,
          source: this.repoPath,
          error: `Repository path not found: ${this.repoPath}`,
        },
      };
    }

    let listResult: GitCommandResult;
    try {
      listResult = await runGitCommand(
        ["-C", this.repoPath, "worktree", "list", "--porcelain"],
        this.commandTimeoutMs,
        this.gitBin,
      );
    } catch (error) {
      return {
        data: { worktrees: [], conflicts: [] },
        health: {
          ok: false,
          source: this.repoPath,
          error: `Failed to execute git: ${formatErrorMessage(error)}`,
        },
      };
    }

    if (listResult.exitCode !== 0) {
      return {
        data: { worktrees: [], conflicts: [] },
        health: {
          ok: false,
          source: this.repoPath,
          error:
            listResult.stderr.trim() ||
            `git worktree list exited with code ${listResult.exitCode}`,
        },
      };
    }

    const parsedWorktrees = parseWorktreeListPorcelain(listResult.stdout);
    const statusErrors: string[] = [];

    const enrichedWorktrees = await Promise.all(
      parsedWorktrees.map(async (wt): Promise<WorktreeInfo> => {
        if (wt.bare || wt.prunable) {
          return wt;
        }
        if (!existsSync(wt.path)) {
          return { ...wt, prunable: true, changes: [], isDirty: false };
        }

        try {
          const statusResult = await runGitCommand(
            ["-C", wt.path, "status", "--porcelain=v1", "-z", "-uall"],
            this.commandTimeoutMs,
            this.gitBin,
          );
          if (statusResult.exitCode !== 0) {
            const detail =
              statusResult.stderr.trim() ||
              `git status exited with code ${statusResult.exitCode}`;
            statusErrors.push(`${wt.path}: ${detail}`);
            return { ...wt, changes: [], isDirty: false };
          }
          const changes = parseGitStatusPorcelain(statusResult.stdout, wt.path);
          return {
            ...wt,
            changes,
            isDirty: changes.length > 0,
          };
        } catch (error) {
          statusErrors.push(`${wt.path}: ${formatErrorMessage(error)}`);
          return { ...wt, changes: [], isDirty: false };
        }
      }),
    );

    enrichedWorktrees.sort((a, b) => {
      if (a.isMain !== b.isMain) {
        return a.isMain ? -1 : 1;
      }
      return compareStrings(a.path, b.path);
    });

    const conflicts = detectConflicts(enrichedWorktrees);

    if (statusErrors.length > 0) {
      statusErrors.sort(compareStrings);
      return {
        data: {
          worktrees: enrichedWorktrees,
          conflicts,
        },
        health: {
          ok: false,
          source: this.repoPath,
          error: `git status failed for ${statusErrors.join("; ")}`,
        },
      };
    }

    return {
      data: {
        worktrees: enrichedWorktrees,
        conflicts,
      },
      health: {
        ok: true,
        source: this.repoPath,
      },
    };
  }
}
