import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
} from "../config.ts";
import type {
  AgentCollector,
  AgentNode,
  AgentRole,
  AgentStatus,
  AgyCollectorOptions,
  CollectorOutput,
  RawConversationSummaryRow,
} from "../types.ts";

const TRANSIENT_RETRY_DELAY_MS = 50;
const SQL_LOOKBACK_SLACK_MS = 60_000;
const MAX_PREVIEW_NAME_LENGTH = 80;

interface TableInfoRow {
  name: string;
}

interface SqliteMasterRow {
  name: string;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toBoolean(value: number | boolean | string | null | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "1" || normalized === "true";
  }
  return false;
}

function toNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isWalAbsentOrEmpty(walPath: string): boolean {
  if (!existsSync(walPath)) {
    return true;
  }
  try {
    return statSync(walPath).size === 0;
  } catch {
    return false;
  }
}

function isCantOpenSqliteError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const rec = error as { code?: unknown; errno?: unknown };
    const code = typeof rec.code === "string" ? rec.code.toUpperCase() : "";
    if (code === "SQLITE_CANTOPEN" || code.startsWith("SQLITE_CANTOPEN_")) {
      return true;
    }
    if (rec.errno === 14) {
      return true;
    }
  }
  const msg = formatErrorMessage(error).toUpperCase();
  return (
    msg.includes("SQLITE_CANTOPEN") ||
    msg.includes("UNABLE TO OPEN DATABASE")
  );
}

function isTransientSqliteError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const rec = error as { code?: unknown; errno?: unknown; message?: unknown };
    const code = typeof rec.code === "string" ? rec.code.toUpperCase() : "";
    if (
      code === "SQLITE_BUSY" ||
      code === "SQLITE_CANTOPEN" ||
      code === "SQLITE_LOCKED" ||
      code.startsWith("SQLITE_BUSY_") ||
      code.startsWith("SQLITE_CANTOPEN_")
    ) {
      return true;
    }
    if (rec.errno === 5 || rec.errno === 6 || rec.errno === 14) {
      return true;
    }
  }
  const msg = formatErrorMessage(error).toUpperCase();
  return (
    msg.includes("SQLITE_BUSY") ||
    msg.includes("SQLITE_CANTOPEN") ||
    msg.includes("SQLITE_LOCKED") ||
    msg.includes("DATABASE IS LOCKED") ||
    msg.includes("UNABLE TO OPEN DATABASE")
  );
}

/**
 * Deterministically maps Antigravity SQLite status columns to normalized UI state.
 */
export function mapAgentStatus(
  rawStatus: string,
  notFullyIdle: number | boolean,
  killed: number | boolean,
): AgentStatus {
  if (toBoolean(killed)) {
    return "killed";
  }

  const upper = (rawStatus ?? "").toUpperCase();

  if (upper.includes("RUNNING")) {
    return "working";
  }
  if (upper.includes("ERROR") || upper.includes("FAILED")) {
    return "error";
  }
  if (upper.includes("WAITING") || upper.includes("PENDING")) {
    return "waiting";
  }
  if (upper.includes("IDLE")) {
    return toBoolean(notFullyIdle) ? "waiting" : "idle";
  }
  if (
    upper.includes("CANCELED") ||
    upper.includes("CANCELLED") ||
    upper.includes("STOPPED")
  ) {
    return "killed";
  }

  return "unknown";
}

/**
 * Parses Antigravity UTC datetime strings (e.g. "2026-11-28 15:32:40.251428+00:00"
 * or ISO-8601) into canonical ISO-8601 UTC string and epoch milliseconds.
 */
export function parseUtcTimestamp(raw: string): {
  updatedAt: string;
  updatedAtMs: number;
} {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    return { updatedAt: "", updatedAtMs: 0 };
  }

  let normalized = trimmed.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
  normalized = normalized.replace(/(\.\d{3})\d+/, "$1");

  const hasTimezone = /(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(normalized);
  if (!hasTimezone && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(normalized)) {
    normalized += "Z";
  }

  const ms = Date.parse(normalized);
  if (Number.isFinite(ms)) {
    return {
      updatedAt: new Date(ms).toISOString(),
      updatedAtMs: ms,
    };
  }

  return { updatedAt: trimmed, updatedAtMs: 0 };
}

/**
 * Decodes JSON-encoded `workspace_uris` (`file://` URIs) into local filesystem paths.
 */
export function decodeWorkspaceUris(raw: string): string[] {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    return [];
  }

  let items: unknown;
  try {
    items = JSON.parse(trimmed);
  } catch {
    return [];
  }

  if (!Array.isArray(items)) {
    return [];
  }

  const seen = new Set<string>();
  const workspaces: string[] = [];

  for (const item of items) {
    if (typeof item !== "string") continue;
    const entry = item.trim();
    if (entry.length === 0) continue;

    let decoded = entry;
    if (entry.toLowerCase().startsWith("file://")) {
      try {
        decoded = fileURLToPath(entry);
      } catch {
        try {
          decoded = decodeURIComponent(entry.slice("file://".length));
        } catch {
          decoded = entry.slice("file://".length);
        }
      }
    }

    if (decoded.length > 0 && !seen.has(decoded)) {
      seen.add(decoded);
      workspaces.push(decoded);
    }
  }

  return workspaces;
}

function resolveDisplayName(
  row: RawConversationSummaryRow,
  isWorker: boolean,
): string {
  const agentName = (row.agent_name ?? "").trim();
  const title = (row.title ?? "").trim();
  const preview = (row.preview ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PREVIEW_NAME_LENGTH);
  const shortId = row.conversation_id.slice(0, 8);

  if (isWorker) {
    return agentName || title || preview || shortId;
  }
  return title || agentName || preview || shortId;
}

function resolveParentId(row: RawConversationSummaryRow): string | null {
  const primary = (row.parent_conversation_id ?? "").trim();
  if (primary.length > 0) {
    return primary;
  }
  const fallback = (row.fallback_parent_id ?? "").trim();
  if (fallback.length > 0) {
    return fallback;
  }
  return null;
}

function sortChildrenRecursively(
  nodes: AgentNode[],
  visited: Set<string>,
): void {
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    if (node.children.length > 1) {
      node.children.sort((a, b) => {
        const byName = compareStrings(a.name, b.name);
        if (byName !== 0) return byName;
        return compareStrings(a.id, b.id);
      });
    }
    if (node.children.length > 0) {
      sortChildrenRecursively(node.children, visited);
    }
  }
}

/**
 * Reconstructs a deterministic Swarm parent-child forest from flat SQLite rows.
 * - Promotes orphaned workers (whose parent is outside the lookback window) to
 *   top-level roots while preserving `parentId`.
 * - Guards against self-loops and multi-node cycles without dropping nodes.
 */
export function buildAgentForest(
  rows: readonly RawConversationSummaryRow[],
): AgentNode[] {
  const nodeMap = new Map<string, AgentNode>();

  for (const row of rows) {
    const id = (row.conversation_id ?? "").trim();
    if (id.length === 0) continue;

    const parentId = resolveParentId(row);
    const nestingDepth = Math.max(0, Math.floor(toNumber(row.nesting_depth)));
    const isWorker = parentId !== null || nestingDepth > 0;
    const rawStatus = row.status ?? "";
    const notFullyIdle = toBoolean(row.not_fully_idle);
    const killed = toBoolean(row.killed);
    const { updatedAt, updatedAtMs } = parseUtcTimestamp(
      row.last_modified_time ?? "",
    );

    const existing = nodeMap.get(id);
    if (existing && existing.updatedAtMs > updatedAtMs) {
      continue;
    }

    const node: AgentNode = {
      id,
      name: resolveDisplayName(row, isWorker),
      role: isWorker ? "worker" : "standalone",
      status: mapAgentStatus(rawStatus, notFullyIdle, killed),
      rawStatus,
      parentId,
      nestingDepth,
      title: (row.title ?? "").trim(),
      stepCount: Math.max(0, Math.floor(toNumber(row.step_count))),
      notFullyIdle,
      killed,
      workspaces: decodeWorkspaceUris(row.workspace_uris ?? ""),
      updatedAt,
      updatedAtMs,
      children: [],
    };

    nodeMap.set(id, node);
  }

  // Deterministic processing order so cycle-breaking is always repeatable.
  const orderedNodes = Array.from(nodeMap.values()).sort((a, b) => {
    if (a.nestingDepth !== b.nestingDepth) {
      return a.nestingDepth - b.nestingDepth;
    }
    if (a.updatedAtMs !== b.updatedAtMs) {
      return b.updatedAtMs - a.updatedAtMs;
    }
    return compareStrings(a.id, b.id);
  });

  const roots: AgentNode[] = [];
  const attachedParent = new Map<string, string>();

  const wouldCreateCycle = (childId: string, parentId: string): boolean => {
    if (childId === parentId) return true;
    let cursor: string | undefined = parentId;
    const seen = new Set<string>();
    while (cursor !== undefined) {
      if (cursor === childId) return true;
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      cursor = attachedParent.get(cursor);
    }
    return false;
  };

  for (const node of orderedNodes) {
    if (node.parentId !== null) {
      const parent = nodeMap.get(node.parentId);
      if (parent && !wouldCreateCycle(node.id, parent.id)) {
        parent.children.push(node);
        attachedParent.set(node.id, parent.id);
        continue;
      }
    }
    roots.push(node);
  }

  for (const node of nodeMap.values()) {
    const role: AgentRole =
      node.parentId !== null || node.nestingDepth > 0
        ? "worker"
        : node.children.length > 0
          ? "coordinator"
          : "standalone";
    node.role = role;
  }

  roots.sort((a, b) => {
    if (a.updatedAtMs !== b.updatedAtMs) {
      return b.updatedAtMs - a.updatedAtMs;
    }
    const byName = compareStrings(a.name, b.name);
    if (byName !== 0) return byName;
    return compareStrings(a.id, b.id);
  });

  sortChildrenRecursively(roots, new Set<string>());

  return roots;
}

function buildSelectQuery(
  columns: ReadonlySet<string>,
  hasParentsTable: boolean,
): string {
  const selectCol = (name: string, fallbackSql: string): string =>
    columns.has(name)
      ? `COALESCE(cs.${name}, ${fallbackSql}) AS ${name}`
      : `${fallbackSql} AS ${name}`;

  const fields = [
    "cs.conversation_id AS conversation_id",
    selectCol("title", "''"),
    selectCol("preview", "''"),
    selectCol("step_count", "0"),
    selectCol("last_modified_time", "''"),
    selectCol("workspace_uris", "'[]'"),
    selectCol("status", "''"),
    selectCol("agent_name", "''"),
    selectCol("parent_conversation_id", "''"),
    selectCol("nesting_depth", "0"),
    selectCol("not_fully_idle", "0"),
    selectCol("killed", "0"),
    selectCol("last_user_input_time", "''"),
    selectCol("app_data_dir", "''"),
    selectCol("group_id", "''"),
    hasParentsTable
      ? "cp.parent_id AS fallback_parent_id"
      : "NULL AS fallback_parent_id",
  ];

  const joinClause = hasParentsTable
    ? "LEFT JOIN conversation_parents cp ON cp.conversation_id = cs.conversation_id"
    : "";

  const whereClause = columns.has("last_modified_time")
    ? "WHERE julianday(cs.last_modified_time) >= julianday(?)"
    : "";

  const orderClause = columns.has("last_modified_time")
    ? "ORDER BY julianday(cs.last_modified_time) DESC, cs.conversation_id ASC"
    : "ORDER BY cs.conversation_id ASC";

  return [
    `SELECT ${fields.join(", ")}`,
    "FROM conversation_summaries cs",
    joinClause,
    whereClause,
    orderClause,
  ]
    .filter((part) => part.length > 0)
    .join(" ");
}

/**
 * Out-of-band, strictly read-only SQLite collector for Antigravity swarm topology.
 */
export class AgyCollector implements AgentCollector {
  readonly name = "agy";
  private readonly dbPaths: readonly string[];
  private readonly busyTimeoutMs: number;
  private readonly lookbackHours: number;
  private readonly nowMs: () => number;

  constructor(options: AgyCollectorOptions) {
    this.dbPaths =
      options.dbPaths !== undefined && options.dbPaths.length > 0
        ? Array.from(new Set(options.dbPaths))
        : [options.dbPath];
    this.busyTimeoutMs =
      options.busyTimeoutMs !== undefined &&
      Number.isFinite(options.busyTimeoutMs) &&
      options.busyTimeoutMs >= 0
        ? Math.floor(options.busyTimeoutMs)
        : DEFAULT_SQLITE_BUSY_TIMEOUT_MS;
    this.lookbackHours =
      options.lookbackHours !== undefined &&
      Number.isFinite(options.lookbackHours) &&
      options.lookbackHours >= 0
        ? options.lookbackHours
        : DEFAULT_LOOKBACK_HOURS;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private queryRowsOnce(
    dbPath: string,
    cutoffMs: number,
    immutableReadOnly = false,
  ): { rows: RawConversationSummaryRow[]; hasLastModifiedTime: boolean } {
    let db: Database | null = null;
    try {
      const target = immutableReadOnly
        ? `${pathToFileURL(resolve(dbPath)).href}?mode=ro&immutable=1`
        : dbPath;
      db = new Database(target, { readonly: true });
      db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);

      const summaryColumnsRaw = db
        .query<TableInfoRow, []>("PRAGMA table_info(conversation_summaries)")
        .all();

      if (summaryColumnsRaw.length === 0) {
        throw new Error("Table 'conversation_summaries' not found in database");
      }

      const summaryColumns = new Set(summaryColumnsRaw.map((col) => col.name));
      if (!summaryColumns.has("conversation_id")) {
        throw new Error(
          "Column 'conversation_id' missing in table 'conversation_summaries'",
        );
      }

      const parentsTable = db
        .query<SqliteMasterRow, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_parents' LIMIT 1",
        )
        .get();

      let hasUsableParentsTable = false;
      if (parentsTable !== null) {
        const parentCols = new Set(
          db
            .query<TableInfoRow, []>("PRAGMA table_info(conversation_parents)")
            .all()
            .map((col) => col.name),
        );
        hasUsableParentsTable =
          parentCols.has("conversation_id") && parentCols.has("parent_id");
      }

      const sql = buildSelectQuery(summaryColumns, hasUsableParentsTable);
      const hasLastModifiedTime = summaryColumns.has("last_modified_time");
      if (hasLastModifiedTime) {
        const sqlCutoffIso = new Date(
          cutoffMs - SQL_LOOKBACK_SLACK_MS,
        ).toISOString();
        return {
          rows: db
            .query<RawConversationSummaryRow, [string]>(sql)
            .all(sqlCutoffIso),
          hasLastModifiedTime: true,
        };
      }

      return {
        rows: db.query<RawConversationSummaryRow, []>(sql).all(),
        hasLastModifiedTime: false,
      };
    } finally {
      if (db !== null) {
        try {
          db.close();
        } catch {
          // Ignore close errors on read-only handle
        }
      }
    }
  }

  /** Reads one DB with the transient-retry and closed-WAL fallbacks; throws on failure. */
  private async queryRows(
    dbPath: string,
    cutoffMs: number,
  ): Promise<{ rows: RawConversationSummaryRow[]; hasLastModifiedTime: boolean }> {
    let lastError: unknown = null;
    const shmPath = `${dbPath}-shm`;
    const walPath = `${dbPath}-wal`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return this.queryRowsOnce(dbPath, cutoffMs, false);
      } catch (error) {
        lastError = error;

        // A checkpointed/closed WAL-mode DB without -shm (and absent or empty
        // -wal) cannot be opened via plain readonly mode because SQLite refuses
        // to create -shm. Fall back strictly read-only via ?mode=ro&immutable=1
        // without writing or creating any sidecar files — never bypass a non-empty -wal.
        if (
          isCantOpenSqliteError(error) &&
          !existsSync(shmPath) &&
          isWalAbsentOrEmpty(walPath)
        ) {
          try {
            return this.queryRowsOnce(dbPath, cutoffMs, true);
          } catch (immutableError) {
            lastError = immutableError;
            break;
          }
        }

        if (attempt === 0 && isTransientSqliteError(error)) {
          await Bun.sleep(TRANSIENT_RETRY_DELAY_MS);
          continue;
        }

        if (
          isCantOpenSqliteError(error) &&
          !existsSync(shmPath) &&
          isWalAbsentOrEmpty(walPath)
        ) {
          try {
            return this.queryRowsOnce(dbPath, cutoffMs, true);
          } catch (immutableError) {
            lastError = immutableError;
          }
        }
        break;
      }
    }

    throw lastError;
  }

  async collect(): Promise<CollectorOutput<AgentNode[]>> {
    // Antigravity writes to a different data directory per launch mode, so a
    // candidate DB that does not exist is normal as long as another one does.
    const presentDbPaths = this.dbPaths.filter((dbPath) => existsSync(dbPath));
    if (presentDbPaths.length === 0) {
      const searched = this.dbPaths.join(", ");
      return {
        data: [],
        health: {
          ok: false,
          source: searched,
          error: `Database file not found: ${searched}`,
        },
      };
    }

    const cutoffMs = this.nowMs() - this.lookbackHours * 3_600_000;
    const filteredRows: RawConversationSummaryRow[] = [];
    const failures: string[] = [];

    for (const dbPath of presentDbPaths) {
      try {
        const result = await this.queryRows(dbPath, cutoffMs);
        if (result.hasLastModifiedTime) {
          for (const row of result.rows) {
            const rawTs = (row.last_modified_time ?? "").trim();
            if (rawTs.length === 0) continue;
            const { updatedAtMs } = parseUtcTimestamp(rawTs);
            if (updatedAtMs >= cutoffMs) {
              filteredRows.push(row);
            }
          }
        } else {
          for (const row of result.rows) {
            filteredRows.push(row);
          }
        }
      } catch (error) {
        const message = formatErrorMessage(error);
        failures.push(
          presentDbPaths.length > 1 ? `${dbPath}: ${message}` : message,
        );
      }
    }

    // A conversation present in several DBs keeps its most recently modified row.
    const source = presentDbPaths.join(", ");
    return {
      data: buildAgentForest(filteredRows),
      health:
        failures.length === 0
          ? { ok: true, source }
          : { ok: false, source, error: failures.join("; ") },
    };
  }
}
