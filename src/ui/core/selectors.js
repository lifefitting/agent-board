import { normalizeFsPath } from "./format.js";
import { state } from "./state.js";
import { t } from "../i18n/index.js";

export function collectParentAgentIds(nodes, out) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (node && Array.isArray(node.children) && node.children.length > 0) {
      out.push(node.id);
      collectParentAgentIds(node.children, out);
    }
  }
}

export function buildRepoMatchRoots(snapshot, repoCtx) {
  const source = repoCtx || snapshot;
  const roots = new Set();
  const repo = normalizeFsPath(source && source.repoPath);
  if (repo) roots.add(repo);
  if (source && Array.isArray(source.worktrees)) {
    for (const wt of source.worktrees) {
      const p = normalizeFsPath(wt && wt.path);
      if (p) roots.add(p);
    }
  }
  return Array.from(roots);
}

export function pathMatchesRoots(candidate, roots) {
  const norm = normalizeFsPath(candidate);
  if (!norm || roots.length === 0) return false;
  for (const root of roots) {
    if (norm === root || norm.startsWith(root + "/")) return true;
  }
  return false;
}

export function swarmMatchesRepo(swarm, roots) {
  if (!swarm || roots.length === 0) return false;
  if (pathMatchesRoots(swarm.repoPath, roots)) return true;
  if (Array.isArray(swarm.members)) {
    for (const m of swarm.members) {
      if (!m) continue;
      if (pathMatchesRoots(m.matchedWorktreePath, roots)) return true;
      if (Array.isArray(m.workspaces)) {
        for (const ws of m.workspaces) {
          if (pathMatchesRoots(ws, roots)) return true;
        }
      }
    }
  }
  return false;
}

export function findRepoSnapshot(snapshot, targetRepoPath) {
  if (!snapshot || !snapshot.repos || !targetRepoPath) return null;
  if (snapshot.repos[targetRepoPath]) return snapshot.repos[targetRepoPath];
  const norm = normalizeFsPath(targetRepoPath);
  for (const [key, val] of Object.entries(snapshot.repos)) {
    if (normalizeFsPath(key) === norm || (val && normalizeFsPath(val.repoPath) === norm)) {
      return val;
    }
  }
  return null;
}

export function getActiveRepoContext(snapshot, activeSwarmOverride) {
  if (!snapshot) {
    return {
      repoPath: "",
      worktrees: [],
      conflicts: [],
      recentFiles: [],
      health: null,
      autoDetected: false,
      fromSwarm: false
    };
  }
  const activeSwarm = activeSwarmOverride !== undefined
    ? activeSwarmOverride
    : resolveActiveSwarm(snapshot).active;

  if (activeSwarm && activeSwarm.repoPath) {
    const matched = findRepoSnapshot(snapshot, activeSwarm.repoPath);
    if (matched) {
      const matchedRepoPath = matched.repoPath || activeSwarm.repoPath;
      const switchedFromTopRepo = Boolean(
        snapshot.repoPath &&
        normalizeFsPath(matchedRepoPath) !== normalizeFsPath(snapshot.repoPath)
      );
      return {
        repoPath: matchedRepoPath,
        worktrees: Array.isArray(matched.worktrees) ? matched.worktrees : [],
        conflicts: Array.isArray(matched.conflicts) ? matched.conflicts : [],
        recentFiles: Array.isArray(matched.recentFiles) ? matched.recentFiles : [],
        health: matched.health || (snapshot.health && snapshot.health.git) || null,
        autoDetected: Boolean(snapshot.repoAutoDetected) || switchedFromTopRepo,
        fromSwarm: true
      };
    }
  }

  return {
    repoPath: snapshot.repoPath || "",
    worktrees: Array.isArray(snapshot.worktrees) ? snapshot.worktrees : [],
    conflicts: Array.isArray(snapshot.conflicts) ? snapshot.conflicts : [],
    recentFiles: Array.isArray(snapshot.recentFiles) ? snapshot.recentFiles : [],
    health: (snapshot.health && snapshot.health.git) || null,
    autoDetected: Boolean(snapshot.repoAutoDetected),
    fromSwarm: false
  };
}

export function isNonGitFilesMode(repoCtx) {
  return Boolean(repoCtx && repoCtx.worktrees.length === 0 && repoCtx.recentFiles.length > 0);
}

export function getMemberAlertBadge(member) {
  if (!member || member.killed || member.status === "killed") return null;
  const lastRead = Number(member.lastReadSeq || 0);
  const lastNudged = Number(member.lastNudgedSeq || 0);
  if (lastNudged > lastRead) {
    return { text: t("badgeStalled"), kind: "stalled", lag: lastNudged - lastRead };
  }
  const unread = Number(member.unreadCount || 0);
  if (member.status === "working" && unread > 0) {
    return { text: t("badgeUnread", { n: unread }), kind: "unread", lag: unread };
  }
  return null;
}

export function classifySwarmEdge(edge, coordName, monitorName) {
  if (!edge) return "peer";
  if (monitorName && (edge.from === monitorName || edge.to === monitorName)) return "monitor";
  if (edge.from === "monitor" || edge.to === "monitor") return "monitor";
  if (coordName && (edge.from === coordName || edge.to === coordName)) return "coordinator";
  if (edge.from === "coordinator" || edge.to === "coordinator") return "coordinator";
  return "peer";
}

export function getCoordinatorReceipt(member, allEdges, coordName) {
  if (!member || !coordName || member.name === coordName) return null;
  let fromWorker = null;
  let toWorker = null;
  for (const e of allEdges) {
    if (!e) continue;
    if (e.from === member.name && e.to === coordName) fromWorker = e;
    else if (e.from === coordName && e.to === member.name) toWorker = e;
  }
  if (fromWorker && fromWorker.lastKind === "done" && (!toWorker || fromWorker.lastSeq >= toWorker.lastSeq)) {
    return { text: t("receiptDone", { seq: fromWorker.lastSeq }), tone: "done" };
  }
  if (member.status === "working") {
    return {
      text: toWorker ? t("receiptWorkSeq", { seq: toWorker.lastSeq }) : t("receiptWorking"),
      tone: "working"
    };
  }
  if (toWorker && (!fromWorker || toWorker.lastSeq >= fromWorker.lastSeq)) {
    return {
      text: toWorker.lastKind === "brief"
        ? t("receiptBrief", { seq: toWorker.lastSeq })
        : t("receiptMsg", { seq: toWorker.lastSeq }),
      tone: "brief"
    };
  }
  if (fromWorker) {
    return { text: `↖ #${fromWorker.lastSeq}`, tone: "muted" };
  }
  return null;
}

export function getScopeRepoContext(snapshot) {
  if (!snapshot) return getActiveRepoContext(snapshot, null);
  const all = Array.isArray(snapshot.swarms) ? snapshot.swarms : [];
  if (state.selectedSwarmId) {
    const selected = all.find((s) => s && s.swarmId === state.selectedSwarmId) || null;
    if (selected && selected.repoPath) {
      const matched = findRepoSnapshot(snapshot, selected.repoPath);
      if (matched) return getActiveRepoContext(snapshot, selected);
      return {
        repoPath: selected.repoPath,
        worktrees: [],
        conflicts: [],
        recentFiles: [],
        health: (snapshot.health && snapshot.health.git) || null,
        autoDetected: Boolean(snapshot.repoAutoDetected),
        fromSwarm: true
      };
    }
  }
  return getActiveRepoContext(snapshot, null);
}

export function getScopedSwarms(snapshot) {
  const all = Array.isArray(snapshot && snapshot.swarms) ? snapshot.swarms : [];
  const roots = buildRepoMatchRoots(snapshot, getScopeRepoContext(snapshot));
  if (state.agentScope === "repo") {
    return all.filter((sw) => swarmMatchesRepo(sw, roots));
  }
  return all;
}

export function resolveActiveSwarm(snapshot) {
  const scoped = getScopedSwarms(snapshot);
  if (scoped.length === 0) return { scoped, active: null };

  if (state.selectedSwarmId) {
    const existing = scoped.find((s) => s.swarmId === state.selectedSwarmId);
    if (existing) return { scoped, active: existing };
  }

  const roots = buildRepoMatchRoots(snapshot, getScopeRepoContext(snapshot));
  const repoPreferred = scoped.find((s) => swarmMatchesRepo(s, roots)) || scoped[0];
  return { scoped, active: repoPreferred };
}

export function getEffectiveViewMode(snapshot) {
  const { scoped } = resolveActiveSwarm(snapshot);
  if (scoped.length === 0) return "tree";
  if (state.viewModeOverride === "tree") return "tree";
  return "graph";
}

export function getLinkedWorktreeSelection(snapshot) {
  if (!snapshot || getEffectiveViewMode(snapshot) !== "graph" || !state.selectedNodeName) {
    return null;
  }
  const { active } = resolveActiveSwarm(snapshot);
  if (!active || !Array.isArray(active.members)) return null;
  const member = active.members.find((m) => m.name === state.selectedNodeName);
  if (!member || !member.matchedWorktreePath) return null;
  return {
    worktreePath: normalizeFsPath(member.matchedWorktreePath),
    workerName: member.name
  };
}

export function findSwarmHubNames(swarm) {
  const members = Array.isArray(swarm && swarm.members) ? swarm.members : [];
  const coord = members.find((m) => m && m.name === "coordinator") ||
    members.find((m) => m && m.role === "coordinator") || null;
  const coordName = coord ? coord.name : "coordinator";
  const mon = members.find((m) => m && m.name === "monitor" && m.name !== coordName) || null;
  return {
    coordMember: coord,
    coordName,
    monitorMember: mon,
    monitorName: mon ? mon.name : "monitor"
  };
}

export function getVisibleSwarmEdges(swarm, nodeNames) {
  const allEdges = Array.isArray(swarm && swarm.edges) ? swarm.edges : [];
  const { coordName, monitorName } = findSwarmHubNames(swarm);
  const effectiveCoord = state.showCoordEdges || state.selectedNodeName === coordName;
  const effectiveMonitor = state.showMonitorEdges || state.selectedNodeName === monitorName;
  const counts = { peer: 0, coordinator: 0, monitor: 0 };
  const visible = [];

  for (const edge of allEdges) {
    if (!edge || !nodeNames.has(edge.from) || !nodeNames.has(edge.to)) continue;
    const cat = classifySwarmEdge(edge, coordName, monitorName);
    counts[cat] += 1;
    if (cat === "peer" && state.showPeerFlow) visible.push(edge);
    else if (cat === "coordinator" && effectiveCoord) visible.push(edge);
    else if (cat === "monitor" && effectiveMonitor) visible.push(edge);
  }
  return { visible, counts, effectiveCoord, effectiveMonitor, coordName, monitorName };
}

export function buildMemberLookup(swarm) {
  const map = new Map();
  const members = Array.isArray(swarm && swarm.members) ? swarm.members : [];
  for (const m of members) {
    if (m && m.name) map.set(m.name, m);
  }
  return map;
}

export function isGitQuietSnapshot(snapshot) {
  if (!snapshot) return false;
  const repoCtx = getActiveRepoContext(snapshot);
  if (isNonGitFilesMode(repoCtx)) return false;
  const worktrees = repoCtx.worktrees;
  const conflicts = repoCtx.conflicts;
  const dirtyCount = worktrees.filter((w) => w && w.isDirty).length;
  return worktrees.length === 0 || (dirtyCount === 0 && conflicts.length === 0);
}

export function isPanelCollapsed(panelKey, snapshot) {
  const manual = state.manualPanelState[panelKey];
  if (typeof manual === "boolean") return manual;
  if (panelKey === "rightPane" || panelKey === "worktrees") {
    return isGitQuietSnapshot(snapshot);
  }
  return false;
}
