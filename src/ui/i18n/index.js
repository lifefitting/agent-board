import { state } from "../core/state.js";
import { I18N } from "./messages.js";

function ownMessage(dict, key) {
  return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

export function t(key, params) {
  let str = ownMessage(I18N[state.lang] || I18N.en, key) ?? ownMessage(I18N.en, key);
  if (str === undefined) return key;
  if (params && typeof params === "object") {
    str = str.replace(/\{(\w+)\}/g, (_m, k) => (params[k] !== undefined && params[k] !== null ? String(params[k]) : ""));
  }
  return str;
}

export function tStatus(status) {
  const map = {
    working: "stWorking",
    waiting: "stWaiting",
    idle: "stIdle",
    killed: "stKilled",
    error: "stError",
    unknown: "stUnknown"
  };
  return t(map[status] || "stUnknown");
}

export function tRole(role) {
  const map = { coordinator: "roleCoordinator", worker: "roleWorker", standalone: "roleStandalone" };
  return t(map[role] || "roleStandalone");
}

export function tGitStatus(status) {
  const map = {
    modified: "gitStModified",
    added: "gitStAdded",
    deleted: "gitStDeleted",
    renamed: "gitStRenamed",
    copied: "gitStCopied",
    untracked: "gitStUntracked",
    unmerged: "gitStUnmerged",
    unknown: "gitStUnknown"
  };
  return t(map[status] || "gitStUnknown");
}
