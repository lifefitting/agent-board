import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AppConfig } from "./types.ts";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4399;
export const DEFAULT_POLL_INTERVAL_MS = 1500;
export const DEFAULT_SSE_HEARTBEAT_MS = 15000;
export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 1000;
export const DEFAULT_LOOKBACK_HOURS = 24;

export function getDefaultAgyDbPath(home: string = homedir()): string {
  return join(home, ".gemini", "antigravity-cli", "conversation_summaries.db");
}

export function getDefaultAgyBrainDir(dbPath: string): string {
  return join(dirname(dbPath), "brain");
}

function expandHome(inputPath: string, home: string): string {
  if (inputPath === "~") {
    return home;
  }
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(home, inputPath.slice(2));
  }
  return inputPath;
}

function parsePort(raw: string, source: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${source}: "${raw}" (expected integer 1-65535)`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Invalid ${source}: "${raw}" (expected integer 1-65535)`);
  }
  return value;
}

function parsePositiveInt(raw: string, source: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${source}: "${raw}" (expected positive integer)`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${source}: "${raw}" (expected positive integer)`);
  }
  return value;
}

interface ParsedCliArgs {
  host?: string;
  port?: string;
  repo?: string;
  db?: string;
  brainDir?: string;
  help: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = { help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineValue = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;

    const readValue = (): string => {
      if (inlineValue !== undefined) {
        if (inlineValue.length === 0) {
          throw new Error(`Missing value for ${flag}`);
        }
        return inlineValue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case "--port":
      case "-p":
        parsed.port = readValue();
        break;
      case "--repo":
        parsed.repo = readValue();
        break;
      case "--db":
        parsed.db = readValue();
        break;
      case "--brain-dir":
        parsed.brainDir = readValue();
        break;
      case "--host":
        parsed.host = readValue();
        break;
      default:
        throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return parsed;
}

export function formatUsage(): string {
  return [
    "Usage: agent-board [options]",
    "",
    "Options:",
    `  --port, -p <port>   HTTP server port (env: PORT, default: ${DEFAULT_PORT})`,
    "  --repo <path>       Optional target git repo path (env: TARGET_REPO_PATH; omitted = auto-discover active Swarm repos, fallback: cwd)",
    "  --db <path>         Antigravity SQLite DB path (env: AGY_DB_PATH, default: ~/.gemini/antigravity-cli/conversation_summaries.db)",
    "  --brain-dir <path>  Antigravity brain root dir (env: AGY_BRAIN_DIR, default: <dirname(dbPath)>/brain)",
    `  --host <host>       Bind host address (env: HOST, default: ${DEFAULT_HOST})`,
    "  --help, -h          Show this help message",
  ].join("\n");
}

/**
 * Load runtime configuration with precedence: CLI args > Env vars > Defaults.
 */
export function loadConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): AppConfig {
  const cli = parseCliArgs(argv);

  const hostRaw = cli.host ?? env.HOST;
  const host = hostRaw && hostRaw.trim().length > 0 ? hostRaw.trim() : DEFAULT_HOST;

  const port =
    cli.port !== undefined
      ? parsePort(cli.port, "--port")
      : env.PORT !== undefined && env.PORT.trim().length > 0
        ? parsePort(env.PORT, "PORT")
        : DEFAULT_PORT;

  const repoRaw = cli.repo ?? env.TARGET_REPO_PATH;
  const repoExplicit = Boolean(repoRaw && repoRaw.trim().length > 0);
  const repoPath =
    repoExplicit && repoRaw !== undefined
      ? resolve(cwd, expandHome(repoRaw.trim(), home))
      : resolve(cwd);

  const dbRaw = cli.db ?? env.AGY_DB_PATH;
  const dbPath =
    dbRaw && dbRaw.trim().length > 0
      ? resolve(cwd, expandHome(dbRaw.trim(), home))
      : getDefaultAgyDbPath(home);

  const brainDirRaw = cli.brainDir ?? env.AGY_BRAIN_DIR;
  const brainDir =
    brainDirRaw && brainDirRaw.trim().length > 0
      ? resolve(cwd, expandHome(brainDirRaw.trim(), home))
      : getDefaultAgyBrainDir(dbPath);

  const pollIntervalMs =
    env.POLL_INTERVAL_MS !== undefined && env.POLL_INTERVAL_MS.trim().length > 0
      ? parsePositiveInt(env.POLL_INTERVAL_MS, "POLL_INTERVAL_MS")
      : DEFAULT_POLL_INTERVAL_MS;

  const lookbackHours =
    env.LOOKBACK_HOURS !== undefined && env.LOOKBACK_HOURS.trim().length > 0
      ? parsePositiveInt(env.LOOKBACK_HOURS, "LOOKBACK_HOURS")
      : DEFAULT_LOOKBACK_HOURS;

  return {
    host,
    port,
    repoPath,
    repoExplicit,
    dbPath,
    brainDir,
    pollIntervalMs,
    sseHeartbeatMs: DEFAULT_SSE_HEARTBEAT_MS,
    sqliteBusyTimeoutMs: DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    lookbackHours,
  };
}
