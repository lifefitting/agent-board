import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { collectBoardSnapshot } from "./collectors/index.ts";
import { formatUsage, loadConfig, parseCliArgs } from "./config.ts";
import {
  ALLOWED_IDES,
  MAX_OPEN_LINE,
  SSE_EVENT_SNAPSHOT,
  type AppConfig,
  type BoardSnapshot,
  type BoardSnapshotCollectors,
  type DetectedIde,
  type DetectedIdesResponse,
  type HealthResponse,
  type IdeDetectionSource,
  type OpenFileErrorCode,
  type OpenFileErrorResponse,
  type OpenFileSuccessResponse,
  type SupportedIde,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Constants & Shared Encoders
// ---------------------------------------------------------------------------

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const IDE_STARTUP_CHECK_MS = 200;
export const MAX_OPEN_BODY_BYTES = 16 * 1024;
export const MAX_SSE_CLIENTS = 64;

const textEncoder = new TextEncoder();
const SSE_HEARTBEAT_FRAME = textEncoder.encode(": keep-alive\n\n");

const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

// ---------------------------------------------------------------------------
// Exported Validation & IDE Command Helpers
// ---------------------------------------------------------------------------

export interface DetectInstalledIdesOptions {
  env?: Record<string, string | undefined>;
  home?: string;
  exists?: (path: string) => boolean;
}

export interface ValidateOpenFileOptions {
  repoPath: string;
  allowedRoots?: readonly string[];
  binaryPath?: string | null;
  resolveBinaryPath?: (ide: SupportedIde) => string | null | undefined;
}

export interface OpenFileValidationSuccess {
  ok: true;
  ide: SupportedIde;
  file: string;
  line: number;
  projectRoot: string;
  command: string[];
  commands: string[][];
}

export interface OpenFileValidationError {
  ok: false;
  status: number;
  code: OpenFileErrorCode;
  error: string;
}

export type OpenFileValidationResult =
  | OpenFileValidationSuccess
  | OpenFileValidationError;

export interface UiAsset {
  readonly body: string;
  readonly contentType: string;
}

/** The frontend the server hosts: the page at `/` and its assets under `/ui/`. */
export interface UiBundle {
  readonly indexHtml: string;
  /** Keyed by the path below `/ui/`, e.g. `styles/base.css`. */
  readonly assets: ReadonlyMap<string, UiAsset>;
}

const NO_UI_BUNDLE: UiBundle = {
  indexHtml:
    "<!doctype html><title>agent-board</title><p>agent-board is running without a UI bundle.</p>",
  assets: new Map(),
};

export interface CreateBoardServerOptions {
  collectors?: BoardSnapshotCollectors;
  /**
   * Frontend to serve. The CLI passes the bundle embedded by `src/ui/manifest.ts`;
   * it is injected rather than imported here so that importing this module never
   * loads the frontend sources.
   */
  ui?: UiBundle;
  spawnIde?: (command: string[]) => Promise<void> | void;
  detectIdes?: () => DetectedIdesResponse;
  /** Maximum concurrent SSE clients before returning 503 (default: MAX_SSE_CLIENTS = 64) */
  maxSseClients?: number;
}

export interface BoardServerHandle {
  server: BunServer;
  url: string;
  stop(): Promise<void>;
  getLatestSnapshot(): BoardSnapshot | null;
  refreshNow(): Promise<BoardSnapshot>;
}

interface IdeDefinition {
  readonly id: SupportedIde;
  readonly label: string;
  readonly defaultBin: string;
  readonly pathCommand: string;
  readonly requiresAppBundleVerification?: boolean;
  appCandidates(home: string): string[];
}

const IDE_DEFINITIONS: readonly IdeDefinition[] = [
  {
    id: "cursor",
    label: "Cursor",
    defaultBin: "cursor",
    pathCommand: "cursor",
    appCandidates: (home) => [
      "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
      join(home, "Applications", "Cursor.app", "Contents", "Resources", "app", "bin", "cursor"),
    ],
  },
  {
    id: "vscode",
    label: "VS Code",
    defaultBin: "code",
    pathCommand: "code",
    appCandidates: (home) => [
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      join(home, "Applications", "Visual Studio Code.app", "Contents", "Resources", "app", "bin", "code"),
      "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders",
    ],
  },
  {
    id: "xcode",
    label: "Xcode",
    defaultBin: "xed",
    pathCommand: "xed",
    // macOS always ships a /usr/bin/xed CLT stub even without Xcode.app installed;
    // require an actual Xcode.app bundle binary before reporting installed = true.
    requiresAppBundleVerification: true,
    appCandidates: (home) => [
      "/Applications/Xcode.app/Contents/Developer/usr/bin/xed",
      join(home, "Applications", "Xcode.app", "Contents", "Developer", "usr", "bin", "xed"),
      "/Applications/Xcode-beta.app/Contents/Developer/usr/bin/xed",
    ],
  },
  {
    id: "idea",
    label: "IDEA",
    defaultBin: "idea",
    pathCommand: "idea",
    appCandidates: (home) => [
      "/Applications/IntelliJ IDEA.app/Contents/MacOS/idea",
      "/Applications/IntelliJ IDEA CE.app/Contents/MacOS/idea",
      "/Applications/IntelliJ IDEA Ultimate.app/Contents/MacOS/idea",
      join(home, "Applications", "IntelliJ IDEA.app", "Contents", "MacOS", "idea"),
      join(home, "Applications", "IntelliJ IDEA CE.app", "Contents", "MacOS", "idea"),
      join(home, "Library", "Application Support", "JetBrains", "Toolbox", "scripts", "idea"),
    ],
  },
  {
    id: "antigravity",
    label: "Antigravity",
    defaultBin: "antigravity",
    pathCommand: "antigravity",
    appCandidates: (home) => [
      "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity",
      join(home, "Applications", "Antigravity.app", "Contents", "Resources", "app", "bin", "antigravity"),
    ],
  },
  {
    id: "zed",
    label: "Zed",
    defaultBin: "zed",
    pathCommand: "zed",
    appCandidates: (home) => [
      "/Applications/Zed.app/Contents/MacOS/cli",
      join(home, "Applications", "Zed.app", "Contents", "MacOS", "cli"),
      "/Applications/Zed Preview.app/Contents/MacOS/cli",
    ],
  },
  {
    id: "windsurf",
    label: "Windsurf",
    defaultBin: "windsurf",
    pathCommand: "windsurf",
    appCandidates: (home) => [
      "/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf",
      join(home, "Applications", "Windsurf.app", "Contents", "Resources", "app", "bin", "windsurf"),
    ],
  },
  {
    id: "webstorm",
    label: "WebStorm",
    defaultBin: "webstorm",
    pathCommand: "webstorm",
    appCandidates: (home) => [
      "/Applications/WebStorm.app/Contents/MacOS/webstorm",
      join(home, "Applications", "WebStorm.app", "Contents", "MacOS", "webstorm"),
      join(home, "Library", "Application Support", "JetBrains", "Toolbox", "scripts", "webstorm"),
    ],
  },
];

const IDE_DEFAULT_BINS: Record<SupportedIde, string> = {
  cursor: "cursor",
  vscode: "code",
  xcode: "xed",
  idea: "idea",
  antigravity: "antigravity",
  zed: "zed",
  windsurf: "windsurf",
  webstorm: "webstorm",
};

function defaultExecutableExists(filePath: string): boolean {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) {
      return false;
    }
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableInPath(
  binName: string,
  pathEnv: string | undefined,
  exists: (path: string) => boolean,
): string | null {
  if (!pathEnv || pathEnv.trim().length === 0) {
    return null;
  }
  for (const rawEntry of pathEnv.split(":")) {
    const dir = rawEntry.trim();
    if (dir.length === 0) {
      continue;
    }
    const candidate = join(dir, binName);
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Read-only detection of locally installed IDEs across PATH and standard
 * macOS `.app` bundle / JetBrains Toolbox locations, ordered by `ALLOWED_IDES`.
 */
export function detectInstalledIdes(
  options?: DetectInstalledIdesOptions,
): DetectedIdesResponse {
  const env = options?.env ?? process.env;
  const home = options?.home ?? homedir();
  const exists = options?.exists ?? defaultExecutableExists;
  const pathEnv = env.PATH;

  const ides: DetectedIde[] = IDE_DEFINITIONS.map((def) => {
    const pathBin = findExecutableInPath(def.pathCommand, pathEnv, exists);
    const appBin = def.appCandidates(home).find((candidate) => exists(candidate)) ?? null;

    if (def.requiresAppBundleVerification) {
      if (appBin === null) {
        return {
          id: def.id,
          label: def.label,
          installed: false,
          binaryPath: null,
          source: null,
        };
      }
      if (pathBin !== null) {
        return {
          id: def.id,
          label: def.label,
          installed: true,
          binaryPath: pathBin,
          source: "path" satisfies IdeDetectionSource,
        };
      }
      return {
        id: def.id,
        label: def.label,
        installed: true,
        binaryPath: appBin,
        source: "app" satisfies IdeDetectionSource,
      };
    }

    if (pathBin !== null) {
      return {
        id: def.id,
        label: def.label,
        installed: true,
        binaryPath: pathBin,
        source: "path" satisfies IdeDetectionSource,
      };
    }

    if (appBin !== null) {
      return {
        id: def.id,
        label: def.label,
        installed: true,
        binaryPath: appBin,
        source: "app" satisfies IdeDetectionSource,
      };
    }

    return {
      id: def.id,
      label: def.label,
      installed: false,
      binaryPath: null,
      source: null,
    };
  });

  const defaultIde = ides.find((entry) => entry.installed)?.id ?? null;
  return { ides, defaultIde };
}

function isSupportedIde(value: unknown): value is SupportedIde {
  return (
    typeof value === "string" &&
    (ALLOWED_IDES as readonly string[]).includes(value)
  );
}

/**
 * Build the ordered list of non-shell argv commands for opening a project folder
 * (when provided) and jumping directly to `file` at `line` in a supported IDE.
 * Strictly argv-only (never invokes a shell).
 */
export function buildIdeCommands(
  ide: SupportedIde,
  file: string,
  line: number,
  projectRoot?: string,
  binaryPath?: string,
): string[][] {
  const bin =
    binaryPath && binaryPath.trim().length > 0
      ? binaryPath
      : IDE_DEFAULT_BINS[ide];
  const rootArg =
    projectRoot && projectRoot.trim().length > 0 ? projectRoot : undefined;

  switch (ide) {
    case "cursor":
    case "vscode":
    case "antigravity":
    case "windsurf":
      return [
        rootArg
          ? [bin, rootArg, "--goto", `${file}:${line}`]
          : [bin, "--goto", `${file}:${line}`],
      ];
    case "zed":
      return [
        rootArg ? [bin, rootArg, `${file}:${line}`] : [bin, `${file}:${line}`],
      ];
    case "idea":
    case "webstorm":
      return [
        rootArg
          ? [bin, rootArg, "--line", String(line), file]
          : [bin, "--line", String(line), file],
      ];
    case "xcode":
      return rootArg
        ? [
            [bin, rootArg],
            [bin, "-l", String(line), file],
          ]
        : [[bin, "-l", String(line), file]];
  }
}

/**
 * Build the primary (or final) argv command for launching a supported local IDE.
 * Strictly argv-only (never invokes a shell).
 */
export function buildIdeCommand(
  ide: SupportedIde,
  file: string,
  line: number,
  projectRoot?: string,
  binaryPath?: string,
): string[] {
  const commands = buildIdeCommands(ide, file, line, projectRoot, binaryPath);
  return commands[commands.length - 1]!;
}

/**
 * Path-boundary check verifying `canonicalTarget` resides strictly inside
 * `canonicalRoot` (preventing sibling prefix collisions like `/repo-evil`).
 */
export function isPathWithinRoot(
  canonicalTarget: string,
  canonicalRoot: string,
): boolean {
  if (canonicalTarget === canonicalRoot) {
    return true;
  }
  const prefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : canonicalRoot + sep;
  return canonicalTarget.startsWith(prefix);
}

/**
 * Canonicalize a non-existent path by resolving its nearest existing ancestor
 * with `realpathSync` and re-appending remaining segments. This lets us reject
 * out-of-root paths consistently with 403 even when the target does not exist
 * (and handles platform symlinks such as `/tmp` -> `/private/tmp`).
 */
function canonicalizePathOrAncestor(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    const trailingSegments: string[] = [];
    let current = targetPath;
    while (true) {
      const parent = dirname(current);
      if (parent === current) {
        return targetPath;
      }
      trailingSegments.unshift(basename(current));
      current = parent;
      try {
        const realParent = realpathSync(current);
        return resolve(realParent, ...trailingSegments);
      } catch {
        // Continue walking up to find nearest existing ancestor.
      }
    }
  }
}

function canonicalizeAllowedRoots(roots: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const root of roots) {
    if (!root || root.trim().length === 0) {
      continue;
    }
    try {
      unique.add(realpathSync(resolve(root)));
    } catch {
      // Ignore missing/prunable worktree roots.
    }
  }
  return Array.from(unique);
}

function selectDeepestMatchingRoot(
  canonicalTarget: string,
  canonicalRoots: readonly string[],
): string | undefined {
  let best: string | undefined;
  for (const root of canonicalRoots) {
    if (!isPathWithinRoot(canonicalTarget, root)) {
      continue;
    }
    if (best === undefined || root.length > best.length) {
      best = root;
    }
  }
  return best;
}

/**
 * Validate and canonicalize a `POST /api/open` payload against all security
 * rules defined in `src/types.ts`.
 */
export function validateOpenFileRequest(
  payload: unknown,
  options: ValidateOpenFileOptions,
): OpenFileValidationResult {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      error: "Request body must be a JSON object",
    };
  }

  const body = payload as Record<string, unknown>;

  // Rule 1: Strict IDE allow-list
  if (!isSupportedIde(body.ide)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_IDE",
      error: `Invalid "ide": expected one of ${ALLOWED_IDES.join(", ")}`,
    };
  }
  const ide: SupportedIde = body.ide;

  // Rule 2: Non-empty file path, no NUL/control characters, must not start with "-"
  const rawFile = body.file;
  if (
    typeof rawFile !== "string" ||
    rawFile.trim().length === 0 ||
    CONTROL_CHAR_REGEX.test(rawFile) ||
    rawFile.startsWith("-")
  ) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_PATH",
      error:
        'Invalid "file": must be a non-empty path without control characters or a leading "-"',
    };
  }

  // Rule 3: Optional 1-based line number within [1, MAX_OPEN_LINE]
  let line = 1;
  if (body.line !== undefined) {
    const rawLine = body.line;
    if (
      typeof rawLine !== "number" ||
      !Number.isSafeInteger(rawLine) ||
      rawLine < 1 ||
      rawLine > MAX_OPEN_LINE
    ) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_LINE",
        error: `Invalid "line": must be an integer between 1 and ${MAX_OPEN_LINE}`,
      };
    }
    line = rawLine;
  }

  // Rule 6 (syntax check): Optional projectRoot must be a safe non-empty path string
  const rawProjectRoot = body.projectRoot;
  if (rawProjectRoot !== undefined) {
    if (
      typeof rawProjectRoot !== "string" ||
      rawProjectRoot.trim().length === 0 ||
      CONTROL_CHAR_REGEX.test(rawProjectRoot) ||
      rawProjectRoot.startsWith("-")
    ) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_PATH",
        error:
          'Invalid "projectRoot": must be a non-empty path without control characters or a leading "-"',
      };
    }
  }

  // Rules 4 & 5: Resolve target, canonicalize target & allowed roots, verify
  // allowed-root containment and regular-file existence.
  const rawAllowedRoots = options.allowedRoots ?? [options.repoPath];
  const canonicalRoots = canonicalizeAllowedRoots(rawAllowedRoots);
  const candidatePath = resolve(options.repoPath, rawFile);

  let canonicalTarget: string;
  try {
    canonicalTarget = realpathSync(candidatePath);
  } catch {
    const projectedPath = canonicalizePathOrAncestor(candidatePath);
    const projectedInsideRoot = canonicalRoots.some((root) =>
      isPathWithinRoot(projectedPath, root),
    );
    if (!projectedInsideRoot) {
      return {
        ok: false,
        status: 403,
        code: "PATH_OUTSIDE_ALLOWED_ROOTS",
        error: "Target file path is outside allowed repository/worktree roots",
      };
    }
    return {
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
      error: "Target file does not exist",
    };
  }

  const insideAllowedRoot = canonicalRoots.some((root) =>
    isPathWithinRoot(canonicalTarget, root),
  );
  if (!insideAllowedRoot) {
    return {
      ok: false,
      status: 403,
      code: "PATH_OUTSIDE_ALLOWED_ROOTS",
      error: "Target file path is outside allowed repository/worktree roots",
    };
  }

  try {
    const stats = statSync(canonicalTarget);
    if (!stats.isFile()) {
      return {
        ok: false,
        status: 404,
        code: "FILE_NOT_FOUND",
        error: "Target path is not a regular file",
      };
    }
  } catch {
    return {
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
      error: "Target file does not exist",
    };
  }

  // Rule 6 (filesystem validation / auto-derivation): Resolve canonical projectRoot
  let canonicalProjectRoot: string;
  if (typeof rawProjectRoot === "string") {
    const candidateRootPath = resolve(options.repoPath, rawProjectRoot);
    let resolvedRoot: string;
    try {
      resolvedRoot = realpathSync(candidateRootPath);
    } catch {
      const projectedRoot = canonicalizePathOrAncestor(candidateRootPath);
      const projectedRootAllowed = canonicalRoots.some((root) =>
        isPathWithinRoot(projectedRoot, root),
      );
      if (!projectedRootAllowed) {
        return {
          ok: false,
          status: 403,
          code: "PATH_OUTSIDE_ALLOWED_ROOTS",
          error: "projectRoot is outside allowed repository/worktree roots",
        };
      }
      return {
        ok: false,
        status: 400,
        code: "INVALID_PATH",
        error: "projectRoot does not exist",
      };
    }

    const rootInsideAllowed = canonicalRoots.some((root) =>
      isPathWithinRoot(resolvedRoot, root),
    );
    if (!rootInsideAllowed) {
      return {
        ok: false,
        status: 403,
        code: "PATH_OUTSIDE_ALLOWED_ROOTS",
        error: "projectRoot is outside allowed repository/worktree roots",
      };
    }

    try {
      const rootStats = statSync(resolvedRoot);
      if (!rootStats.isDirectory()) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_PATH",
          error: "projectRoot must be an existing directory",
        };
      }
    } catch {
      return {
        ok: false,
        status: 400,
        code: "INVALID_PATH",
        error: "projectRoot must be an existing directory",
      };
    }

    if (!isPathWithinRoot(canonicalTarget, resolvedRoot)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_PATH",
        error: "projectRoot must contain the target file",
      };
    }

    canonicalProjectRoot = resolvedRoot;
  } else {
    const autoRoot = selectDeepestMatchingRoot(canonicalTarget, canonicalRoots);
    if (!autoRoot) {
      return {
        ok: false,
        status: 403,
        code: "PATH_OUTSIDE_ALLOWED_ROOTS",
        error: "Target file path is outside allowed repository/worktree roots",
      };
    }
    canonicalProjectRoot = autoRoot;
  }

  // Rule 7: Construct argv-only IDE command(s) using detected binaryPath if available.
  // When `resolveBinaryPath` (or explicit `binaryPath`) is supplied, reject uninstalled IDEs
  // rather than falling back to bare default binary names (e.g. macOS /usr/bin/xed CLT stub).
  let resolvedBinaryPath: string | undefined;
  if (options.binaryPath !== undefined) {
    if (options.binaryPath === null || options.binaryPath.trim().length === 0) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_IDE",
        error: `IDE "${ide}" is not installed on this machine`,
      };
    }
    resolvedBinaryPath = options.binaryPath;
  } else if (options.resolveBinaryPath !== undefined) {
    const detectedBin = options.resolveBinaryPath(ide);
    if (!detectedBin || detectedBin.trim().length === 0) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_IDE",
        error: `IDE "${ide}" is not installed on this machine`,
      };
    }
    resolvedBinaryPath = detectedBin;
  }
  const commands = buildIdeCommands(
    ide,
    canonicalTarget,
    line,
    canonicalProjectRoot,
    resolvedBinaryPath,
  );
  const command = commands[commands.length - 1]!;
  return {
    ok: true,
    ide,
    file: canonicalTarget,
    line,
    projectRoot: canonicalProjectRoot,
    command,
    commands,
  };
}

// ---------------------------------------------------------------------------
// IDE Process Launcher (Argv-Only, No Shell)
// ---------------------------------------------------------------------------

async function defaultSpawnIde(command: string[]): Promise<void> {
  if (command.length === 0) {
    throw new Error("Empty IDE command");
  }

  const proc = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });

  let timerId: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    proc.exited
      .then((code) => ({ kind: "exited" as const, code }))
      .catch(() => ({ kind: "exited" as const, code: -1 })),
    new Promise<{ kind: "running" }>((resolveTimer) => {
      timerId = setTimeout(
        () => resolveTimer({ kind: "running" }),
        IDE_STARTUP_CHECK_MS,
      );
    }),
  ]);

  if (timerId !== undefined) {
    clearTimeout(timerId);
  }

  if (outcome.kind === "exited") {
    if (outcome.code !== 0) {
      let stderrText = "";
      if (proc.stderr && typeof proc.stderr !== "number") {
        try {
          stderrText = (await Bun.readableStreamToText(proc.stderr)).trim();
        } catch {
          // Ignore stderr read failures
        }
      }
      throw new Error(
        stderrText.length > 0
          ? `${command[0]} exited with code ${outcome.code}: ${stderrText}`
          : `${command[0]} exited with code ${outcome.code}`,
      );
    }
    if (proc.stderr && typeof proc.stderr !== "number") {
      void proc.stderr.cancel().catch(() => {});
    }
    return;
  }

  // Process stayed alive past startup check (detached GUI launch): release
  // pipe handles and unref so the daemon can exit cleanly on SIGINT/SIGTERM.
  if (proc.stderr && typeof proc.stderr !== "number") {
    void proc.stderr.cancel().catch(() => {});
  }
  proc.unref();
}

// ---------------------------------------------------------------------------
// Internal HTTP & SSE Helpers
// ---------------------------------------------------------------------------

interface SseClient {
  send(chunk: Uint8Array): boolean;
  close(): void;
  lastSentHash: string | null;
}

function jsonResponse<T>(data: T, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function formatSseSnapshotFrame(snapshot: BoardSnapshot): Uint8Array {
  return textEncoder.encode(
    `event: ${SSE_EVENT_SNAPSHOT}\nid: ${snapshot.hash}\ndata: ${JSON.stringify(snapshot)}\n\n`,
  );
}

function normalizeHostName(host: string): string {
  const trimmed = host.trim().toLowerCase();
  return trimmed.startsWith("[") && trimmed.endsWith("]")
    ? trimmed.slice(1, -1)
    : trimmed;
}

function parseHostHeader(
  raw: string,
): { hostname: string; port: string | null } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[\s/@?#\\]/.test(trimmed)) {
    return null;
  }

  let explicitPort: string | null = null;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx < 0) return null;
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.length > 0) {
      if (!/^:\d+$/.test(rest)) return null;
      explicitPort = rest.slice(1);
    }
  } else {
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx >= 0) {
      const portPart = trimmed.slice(colonIdx + 1);
      if (!/^\d+$/.test(portPart)) return null;
      explicitPort = portPart;
    }
  }

  try {
    const parsed = new URL(`http://${trimmed}`);
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    return {
      hostname: normalizeHostName(parsed.hostname),
      port: explicitPort,
    };
  } catch {
    return null;
  }
}

function isAllowedRequestHost(
  req: Request,
  allowedHosts: ReadonlySet<string>,
  serverPort: number,
): boolean {
  const hostHeader = req.headers.get("host");
  if (hostHeader === null) {
    return false;
  }
  const parsed = parseHostHeader(hostHeader);
  if (!parsed) {
    return false;
  }
  if (!allowedHosts.has(parsed.hostname)) {
    return false;
  }
  if (parsed.port !== null && parsed.port !== String(serverPort)) {
    return false;
  }
  return true;
}

function isAllowedApiOriginAndFetchSite(
  req: Request,
  reqUrl: URL,
  allowedHosts: ReadonlySet<string>,
  serverPort: number,
): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (
    secFetchSite !== null &&
    secFetchSite.trim().toLowerCase() === "cross-site"
  ) {
    return false;
  }

  const originHeader = req.headers.get("origin");
  if (originHeader === null) {
    return true;
  }

  const trimmedOrigin = originHeader.trim();
  if (trimmedOrigin.length === 0 || trimmedOrigin.toLowerCase() === "null") {
    return false;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmedOrigin);
  } catch {
    return false;
  }

  if (
    parsedOrigin.origin === "null" ||
    parsedOrigin.origin !== trimmedOrigin.toLowerCase()
  ) {
    return false;
  }
  if (parsedOrigin.protocol !== reqUrl.protocol) {
    return false;
  }
  if (!allowedHosts.has(normalizeHostName(parsedOrigin.hostname))) {
    return false;
  }
  const originPort =
    parsedOrigin.port || (parsedOrigin.protocol === "https:" ? "443" : "80");
  if (originPort !== String(serverPort)) {
    return false;
  }
  return true;
}

async function readRequestTextWithLimit(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: true }> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }

  if (!req.body) {
    const text = await req.text();
    if (textEncoder.encode(text).byteLength > maxBytes) {
      return { ok: false, tooLarge: true };
    }
    return { ok: true, text };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

export function getAllowedRoots(
  repoPath: string,
  snapshot: BoardSnapshot | null,
  options?: { repoExplicit?: boolean },
): string[] {
  const roots = new Set<string>();
  const addRoot = (candidate: string | undefined | null): void => {
    if (candidate && candidate.trim().length > 0) {
      roots.add(candidate);
    }
  };

  if (!snapshot || !snapshot.repoAutoDetected || options?.repoExplicit === true) {
    addRoot(repoPath);
  }
  if (snapshot) {
    addRoot(snapshot.repoPath);
    for (const worktree of snapshot.worktrees) {
      addRoot(worktree.path);
    }
    if (snapshot.repos) {
      for (const repoSnap of Object.values(snapshot.repos)) {
        addRoot(repoSnap.repoPath);
        for (const worktree of repoSnap.worktrees) {
          addRoot(worktree.path);
        }
      }
    }
  }
  return Array.from(roots);
}

// ---------------------------------------------------------------------------
// Server Factory
// ---------------------------------------------------------------------------

export function createBoardServer(
  config: AppConfig,
  options?: CreateBoardServerOptions,
): BoardServerHandle {
  const startedAtMs = Date.now();
  const ui = options?.ui ?? NO_UI_BUNDLE;
  const spawnIde = options?.spawnIde ?? defaultSpawnIde;
  const detectIdes = options?.detectIdes ?? (() => detectInstalledIdes());
  const maxSseClients =
    options?.maxSseClients !== undefined &&
    Number.isSafeInteger(options.maxSseClients) &&
    options.maxSseClients > 0
      ? options.maxSseClients
      : MAX_SSE_CLIENTS;

  let latestSnapshot: BoardSnapshot | null = null;
  let latestCollectedAtMs = 0;
  let inFlightRefresh: Promise<BoardSnapshot> | null = null;
  let stopped = false;

  const allowedHosts = new Set<string>(["127.0.0.1", "localhost", "::1"]);
  const normalizedConfigHost = normalizeHostName(config.host);
  if (normalizedConfigHost.length > 0) {
    allowedHosts.add(normalizedConfigHost);
  }

  const clients = new Set<SseClient>();

  // Collection is demand-driven: the poll and heartbeat timers exist only while
  // at least one SSE client is connected, so an unwatched board spawns no `git`
  // processes and reads no files. Requests that arrive while idle refresh on
  // demand (see `getFreshSnapshot`).
  const pollingEnabled =
    Number.isFinite(config.pollIntervalMs) && config.pollIntervalMs > 0;
  const heartbeatEnabled =
    Number.isFinite(config.sseHeartbeatMs) && config.sseHeartbeatMs > 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  function syncTimers(): void {
    const active = !stopped && clients.size > 0;

    if (active && pollingEnabled && pollTimer === null) {
      pollTimer = setInterval(() => {
        if (stopped || inFlightRefresh !== null) {
          return;
        }
        void runCoalescedCollect().catch(() => {
          // Non-fatal background polling error.
        });
      }, config.pollIntervalMs);
    } else if (!active && pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    if (active && heartbeatEnabled && heartbeatTimer === null) {
      heartbeatTimer = setInterval(() => {
        for (const client of Array.from(clients)) {
          client.send(SSE_HEARTBEAT_FRAME);
        }
      }, config.sseHeartbeatMs);
    } else if (!active && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function sendSnapshotToClient(client: SseClient, snapshot: BoardSnapshot): void {
    if (client.lastSentHash === snapshot.hash) {
      return;
    }
    const frame = formatSseSnapshotFrame(snapshot);
    if (client.send(frame)) {
      client.lastSentHash = snapshot.hash;
    }
  }

  function broadcastSnapshot(snapshot: BoardSnapshot): void {
    if (clients.size === 0) {
      return;
    }
    const frame = formatSseSnapshotFrame(snapshot);
    for (const client of Array.from(clients)) {
      if (client.lastSentHash === snapshot.hash) {
        continue;
      }
      if (client.send(frame)) {
        client.lastSentHash = snapshot.hash;
      }
    }
  }

  async function collectOnce(): Promise<BoardSnapshot> {
    const snapshot = await collectBoardSnapshot(config, options?.collectors);
    const previousHash = latestSnapshot?.hash ?? null;
    latestSnapshot = snapshot;
    latestCollectedAtMs = Date.now();
    if (!stopped && snapshot.hash !== previousHash) {
      broadcastSnapshot(snapshot);
    }
    return snapshot;
  }

  function runCoalescedCollect(): Promise<BoardSnapshot> {
    if (inFlightRefresh !== null) {
      return inFlightRefresh;
    }
    const promise = collectOnce().finally(() => {
      if (inFlightRefresh === promise) {
        inFlightRefresh = null;
      }
    });
    inFlightRefresh = promise;
    return promise;
  }

  /**
   * Returns the cached snapshot while it is at most one poll interval old, and
   * otherwise collects a new one. This keeps answers current while no SSE
   * client is connected and background polling is therefore paused.
   */
  async function getFreshSnapshot(): Promise<BoardSnapshot> {
    const cached = latestSnapshot;
    if (cached !== null) {
      const isFresh =
        !pollingEnabled ||
        Date.now() - latestCollectedAtMs <= config.pollIntervalMs;
      if (isFresh) {
        return cached;
      }
    }
    try {
      return await runCoalescedCollect();
    } catch (error) {
      if (cached !== null) {
        return cached;
      }
      throw error;
    }
  }

  async function refreshNow(): Promise<BoardSnapshot> {
    if (stopped) {
      if (latestSnapshot !== null) {
        return latestSnapshot;
      }
      throw new Error("Server is stopped");
    }
    if (inFlightRefresh === null) {
      return runCoalescedCollect();
    }
    await inFlightRefresh.catch(() => undefined);
    if (stopped) {
      if (latestSnapshot !== null) {
        return latestSnapshot;
      }
      throw new Error("Server is stopped");
    }
    return runCoalescedCollect();
  }

  function handleSseStream(req: Request): Response {
    if (stopped) {
      return jsonResponse({ ok: false, error: "Server is shutting down" }, 503);
    }
    if (clients.size >= maxSseClients) {
      return jsonResponse(
        { ok: false, error: "Too many concurrent SSE clients" },
        503,
      );
    }

    let closed = false;
    let clientRef: SseClient | null = null;
    let onAbort: (() => void) | null = null;

    const cleanup = () => {
      if (closed) {
        return;
      }
      closed = true;
      if (onAbort !== null) {
        req.signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
      if (clientRef !== null) {
        clients.delete(clientRef);
        clientRef = null;
        syncTimers();
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const client: SseClient = {
          lastSentHash: null,
          send(chunk: Uint8Array): boolean {
            if (closed) {
              return false;
            }
            if (
              typeof controller.desiredSize === "number" &&
              controller.desiredSize <= 0
            ) {
              return false;
            }
            try {
              controller.enqueue(chunk);
              return true;
            } catch {
              cleanup();
              return false;
            }
          },
          close() {
            if (closed) {
              return;
            }
            cleanup();
            try {
              controller.close();
            } catch {
              // Stream already closed or errored
            }
          },
        };

        clientRef = client;
        clients.add(client);

        onAbort = () => {
          client.close();
        };

        if (req.signal.aborted) {
          client.close();
          return;
        }
        req.signal.addEventListener("abort", onAbort, { once: true });
        syncTimers();

        // The cached snapshot may predate an idle period, so refresh it before
        // the first frame instead of showing stale state.
        void getFreshSnapshot()
          .then((snapshot) => {
            if (!closed && clients.has(client)) {
              sendSnapshotToClient(client, snapshot);
            }
          })
          .catch(() => {
            // Non-fatal: keep SSE connection alive for subsequent polls
          });
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: SSE_HEADERS,
    });
  }

  async function handleOpenFile(req: Request): Promise<Response> {
    const contentType = req.headers.get("content-type") ?? "";
    const mediaType = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
    if (mediaType !== "application/json") {
      return jsonResponse<OpenFileErrorResponse>(
        {
          ok: false,
          code: "INVALID_JSON",
          error: "Content-Type must be application/json",
        },
        415,
      );
    }

    let rawBody: string;
    try {
      const bodyResult = await readRequestTextWithLimit(req, MAX_OPEN_BODY_BYTES);
      if (!bodyResult.ok) {
        return jsonResponse<OpenFileErrorResponse>(
          {
            ok: false,
            code: "INVALID_JSON",
            error: "Request body too large",
          },
          413,
        );
      }
      rawBody = bodyResult.text;
    } catch {
      return jsonResponse<OpenFileErrorResponse>(
        {
          ok: false,
          code: "INVALID_JSON",
          error: "Request body must be valid JSON",
        },
        400,
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return jsonResponse<OpenFileErrorResponse>(
        {
          ok: false,
          code: "INVALID_JSON",
          error: "Request body must be valid JSON",
        },
        400,
      );
    }

    // Ensure a current snapshot so discovered worktrees are included in
    // allowedRoots even if POST /api/open arrives first or while polling is idle.
    try {
      await getFreshSnapshot();
    } catch {
      // Fall back to config.repoPath if collector fails
    }

    const allowedRoots = getAllowedRoots(config.repoPath, latestSnapshot, {
      repoExplicit: config.repoExplicit,
    });
    const effectiveRepoPath =
      latestSnapshot?.repoPath && latestSnapshot.repoPath.trim().length > 0
        ? latestSnapshot.repoPath
        : config.repoPath;
    const validation = validateOpenFileRequest(payload, {
      repoPath: effectiveRepoPath,
      allowedRoots,
      resolveBinaryPath: (ide) =>
        detectIdes().ides.find((entry) => entry.id === ide && entry.installed)
          ?.binaryPath ?? null,
    });

    if (!validation.ok) {
      return jsonResponse<OpenFileErrorResponse>(
        {
          ok: false,
          code: validation.code,
          error: validation.error,
        },
        validation.status,
      );
    }

    try {
      for (const cmd of validation.commands) {
        await spawnIde(cmd);
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message.length > 0
          ? err.message
          : `Failed to launch ${validation.ide}`;
      return jsonResponse<OpenFileErrorResponse>(
        {
          ok: false,
          code: "SPAWN_FAILED",
          error: message,
        },
        500,
      );
    }

    return jsonResponse<OpenFileSuccessResponse>(
      {
        ok: true,
        ide: validation.ide,
        file: validation.file,
        line: validation.line,
        projectRoot: validation.projectRoot,
        command: validation.command,
        commands: validation.commands,
      },
      200,
    );
  }

  const server: BunServer = Bun.serve({
    hostname: config.host,
    port: config.port,
    // Disable Bun's 10s idle timeout so long-lived SSE connections stay open.
    idleTimeout: 0,
    async fetch(req: Request, bunServer: BunServer): Promise<Response> {
      const reqUrl = new URL(req.url);
      const pathname = reqUrl.pathname;
      const method = req.method.toUpperCase();
      const boundPort = bunServer?.port ?? server.port;

      if (!isAllowedRequestHost(req, allowedHosts, boundPort)) {
        return jsonResponse({ ok: false, error: "Forbidden host" }, 403);
      }

      if (
        pathname.startsWith("/api/") &&
        !isAllowedApiOriginAndFetchSite(req, reqUrl, allowedHosts, boundPort)
      ) {
        return jsonResponse({ ok: false, error: "Forbidden origin" }, 403);
      }

      if (pathname === "/") {
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        return new Response(ui.indexHtml, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      if (pathname === "/api/snapshot") {
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        const snapshot = await getFreshSnapshot();
        return jsonResponse(snapshot, 200);
      }

      if (pathname.startsWith("/ui/")) {
        // Only paths present in the bundle are served, so there is no
        // filesystem access and no path traversal surface.
        const asset = ui.assets.get(pathname.slice("/ui/".length));
        if (asset === undefined) {
          return jsonResponse({ ok: false, error: "Not found" }, 404);
        }
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        return new Response(asset.body, {
          status: 200,
          headers: {
            "Content-Type": asset.contentType,
            "Cache-Control": "no-store",
          },
        });
      }

      if (pathname === "/api/health") {
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        const health: HealthResponse = {
          ok: true,
          uptimeMs: Math.max(0, Date.now() - startedAtMs),
          clients: clients.size,
          lastHash: latestSnapshot?.hash ?? null,
          repoPath: latestSnapshot?.repoPath ?? config.repoPath,
          dbPath: config.dbPath,
        };
        return jsonResponse(health, 200);
      }

      if (pathname === "/api/events") {
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        return handleSseStream(req);
      }

      if (pathname === "/api/ides") {
        if (method !== "GET") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "GET",
          });
        }
        return jsonResponse<DetectedIdesResponse>(detectIdes(), 200);
      }

      if (pathname === "/api/open") {
        if (method !== "POST") {
          return jsonResponse({ ok: false, error: "Method not allowed" }, 405, {
            Allow: "POST",
          });
        }
        return handleOpenFile(req);
      }

      return jsonResponse({ ok: false, error: "Not found" }, 404);
    },
    error(): Response {
      return jsonResponse({ ok: false, error: "Internal server error" }, 500);
    },
  });

  // Prime initial snapshot immediately so early requests and /api/health have data.
  void runCoalescedCollect().catch(() => {
    // Non-fatal: collector errors surface through snapshot.health.
  });

  const url =
    server.url.origin && server.url.origin !== "null"
      ? server.url.origin
      : server.url.toString().replace(/\/+$/, "");

  async function stop(): Promise<void> {
    if (stopped) {
      return;
    }
    stopped = true;
    for (const client of Array.from(clients)) {
      client.close();
    }
    clients.clear();
    syncTimers();
    await server.stop(true);
  }

  return {
    server,
    url,
    stop,
    getLatestSnapshot: () => latestSnapshot,
    refreshNow,
  };
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function startCli(ui: UiBundle): void {
  const argv = process.argv.slice(2);

  let parsedArgs: ReturnType<typeof parseCliArgs>;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n\n${formatUsage()}\n`);
    process.exit(1);
  }

  if (parsedArgs.help) {
    process.stdout.write(`${formatUsage()}\n`);
    process.exit(0);
  }

  let config: AppConfig;
  try {
    config = loadConfig(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n\n${formatUsage()}\n`);
    process.exit(1);
  }

  let handle: BoardServerHandle;
  try {
    handle = createBoardServer(config, { ui });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Failed to start agent-board: ${message}\n`);
    process.exit(1);
  }

  const repoLine = config.repoExplicit
    ? `  repo: ${config.repoPath} (explicit)`
    : `  repo: auto-detect from Swarm sessions (fallback: ${config.repoPath})`;

  process.stdout.write(
    [
      `agent-board listening on ${handle.url}`,
      repoLine,
      `  db:   ${(config.dbPaths ?? [config.dbPath]).join("\n        ")}`,
      `  poll: ${config.pollIntervalMs}ms | heartbeat: ${config.sseHeartbeatMs}ms`,
    ].join("\n") + "\n",
  );

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(`\nReceived ${signal}, shutting down agent-board...\n`);
    void handle
      .stop()
      .then(() => {
        process.exit(0);
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Error during shutdown: ${message}\n`);
        process.exit(1);
      });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

if (import.meta.main) {
  // Loaded only when run as the program: the manifest embeds every frontend file
  // as text, which must not happen in a process that also runs those files as
  // modules (the UI tests do).
  const { UI_ASSETS, UI_INDEX_HTML } = await import("./ui/manifest.ts");
  startCli({ indexHtml: UI_INDEX_HTML, assets: UI_ASSETS });
}
