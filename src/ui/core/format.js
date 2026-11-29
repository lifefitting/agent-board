import { MAX_OPEN_LINE } from "./constants.js";
import { t } from "../i18n/index.js";

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function truncateText(str, maxLen) {
  const s = String(str == null ? "" : str).replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(1, maxLen - 1)) + "…";
}

export function formatClockTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "--:--:--";
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function formatBoardTime(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/(\d{2}:\d{2}:\d{2})/);
  return m ? m[1] : s;
}

export function formatRelativeTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 5) return t("relJustNow");
  if (diffSec < 60) return t("relSec", { n: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("relMin", { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("relHr", { n: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return t("relDay", { n: diffDay });
  return new Date(ms).toISOString().slice(0, 10);
}

export function normalizeFsPath(p) {
  if (typeof p !== "string") return "";
  const trimmed = p.trim();
  if (!trimmed) return "";
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
}

export function shortBasename(p) {
  if (!p || typeof p !== "string") return "";
  const trimmed = p.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function splitDirAndBase(relPath) {
  const s = String(relPath || "");
  const idx = s.lastIndexOf("/");
  if (idx === -1) return { dir: "", base: s };
  return { dir: s.slice(0, idx + 1), base: s.slice(idx + 1) };
}

export function sanitizeStatus(status) {
  const valid = new Set(["working", "waiting", "idle", "killed", "error", "unknown"]);
  return valid.has(status) ? status : "unknown";
}

export function sanitizeRole(role) {
  const valid = new Set(["coordinator", "worker", "standalone"]);
  return valid.has(role) ? role : "standalone";
}

export function sanitizeGitStatus(status) {
  const valid = new Set(["modified", "added", "deleted", "renamed", "copied", "untracked", "unmerged", "unknown"]);
  return valid.has(status) ? status : "unknown";
}

export function sanitizeEventKind(kind) {
  const valid = new Set(["brief", "done", "stall", "blocked", "message", "broadcast"]);
  return valid.has(kind) ? kind : "message";
}

export function formatPorcelainCode(code) {
  const raw = typeof code === "string" ? code : "??";
  if (raw.length === 2) return raw;
  if (raw.length === 1) return " " + raw;
  return raw.slice(0, 2);
}

export function parseLineNumber(rawValue) {
  if (rawValue === undefined || rawValue === null) return { ok: true, line: 1 };
  const trimmed = String(rawValue).trim();
  if (trimmed === "") return { ok: true, line: 1 };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: t("toastInvalidLineInt", { max: MAX_OPEN_LINE }) };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_OPEN_LINE) {
    return { ok: false, error: t("toastInvalidLineRange", { max: MAX_OPEN_LINE }) };
  }
  return { ok: true, line: n };
}

export function deriveRelativeDisplay(filePath, rootPath) {
  const normFile = normalizeFsPath(filePath);
  const normRoot = normalizeFsPath(rootPath);
  if (normRoot && normFile.startsWith(normRoot + "/")) {
    return normFile.slice(normRoot.length + 1);
  }
  return shortBasename(normFile || filePath);
}
