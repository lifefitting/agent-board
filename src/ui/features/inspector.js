import { el } from "../components/element.js";
import { createRoleIconSvg } from "../components/role-icon.js";
import { dom } from "../core/dom.js";
import { normalizeFsPath, sanitizeEventKind, sanitizeStatus, shortBasename } from "../core/format.js";
import { buildMemberLookup, getMemberAlertBadge } from "../core/selectors.js";
import { state } from "../core/state.js";
import { clearGraphSelection } from "./swarm-pane.js";
import { getEventKindLabel } from "./timeline.js";
import { renderWorktrees } from "./worktrees.js";
import { t, tRole, tStatus } from "../i18n/index.js";
import { setFullscreenPane } from "../layout/fullscreen.js";
import { applyPanelLayout, saveManualPanels } from "../layout/panels.js";

export function renderInspectorStrip(snapshot, swarm) {
  dom.inspectorStrip.replaceChildren();
  const members = Array.isArray(swarm.members) ? swarm.members : [];
  const edges = Array.isArray(swarm.edges) ? swarm.edges : [];
  const memberByName = buildMemberLookup(swarm);

  if (state.selectedNodeName) {
    const m = members.find((x) => x.name === state.selectedNodeName);
    if (!m) {
      dom.inspectorStrip.hidden = true;
      return;
    }
    dom.inspectorStrip.hidden = false;

    const top = el("div", "inspector-top");
    const ident = el("div", "inspector-ident");
    const st = sanitizeStatus(m.status);
    const dot = el("span", `status-dot status-${st}`);
    dot.style.marginTop = "0";
    ident.appendChild(dot);
    ident.appendChild(createRoleIconSvg(m.role, m.name, st, 15));
    ident.appendChild(el("span", "inspector-name mono", `@${m.name}`));
    ident.appendChild(el("span", `role-pill role-${m.role === "coordinator" ? "coordinator" : "worker"}`, tRole(m.role)));
    const stPill = el("span", `status-pill status-${st}`, tStatus(st));
    stPill.style.marginLeft = "0";
    ident.appendChild(stPill);
    top.appendChild(ident);

    const clearBtn = el("button", "ghost-btn", t("closeBtn"));
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => clearGraphSelection());
    top.appendChild(clearBtn);
    dom.inspectorStrip.appendChild(top);

    if (m.task) {
      dom.inspectorStrip.appendChild(el("div", "inspector-task", m.task));
    }

    const meta = el("div", "inspector-meta mono tabular");
    if (m.model) meta.appendChild(el("span", "inspector-chip", t("inspectorModel", { m: m.model })));
    if (m.desiredModel && m.model && m.desiredModel !== m.model) {
      meta.appendChild(el("span", "inspector-chip is-warn", t("inspectorSwitching", { m: m.desiredModel })));
    }
    meta.appendChild(el("span", "inspector-chip", t("inspectorWake", { w: m.wakeMode || "unknown" })));
    meta.appendChild(el("span", "inspector-chip", t("inspectorWorkspace", { w: m.workspaceMode || "unknown" })));

    const alertBadge = getMemberAlertBadge(m);
    const unread = Number(m.unreadCount || 0);
    const cursorSuffix = alertBadge
      ? ` (${alertBadge.text})`
      : (unread > 0 ? ` (${t("badgeUnread", { n: unread })})` : "");
    meta.appendChild(
      el(
        "span",
        `inspector-chip${alertBadge ? " is-warn" : ""}`,
        t("inspectorCursor", { read: Number(m.lastReadSeq || 0), head: Number(swarm.boardHead || 0), suffix: cursorSuffix })
      )
    );
    meta.appendChild(el("span", "inspector-chip", t("stepsShort", { n: Number(m.stepCount || 0) })));

    if (m.matchedWorktreePath) {
      const wtLink = el("button", "inspector-chip is-link mono", t("inspectorWorktree", { name: shortBasename(m.matchedWorktreePath) }));
      wtLink.type = "button";
      wtLink.title = m.matchedWorktreePath;
      wtLink.addEventListener("click", () => {
        if (state.fullscreenPane === "graph") {
          setFullscreenPane(null, { skipRender: true });
        }
        state.manualPanelState.rightPane = false;
        state.manualPanelState.worktrees = false;
        saveManualPanels();
        const normWtPath = normalizeFsPath(m.matchedWorktreePath);
        state.worktreeExpandOverrides.set(normWtPath, true);
        if (state.snapshot) {
          applyPanelLayout(state.snapshot);
          renderWorktrees(state.snapshot);
        }
        const escapedPath = (typeof CSS !== "undefined" && typeof CSS.escape === "function")
          ? CSS.escape(normWtPath)
          : normWtPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const target = dom.worktreeList.querySelector(`[data-wt-path="${escapedPath}"]`);
        if (target && typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
      meta.appendChild(wtLink);
    } else if (Array.isArray(m.workspaces) && m.workspaces.length > 0) {
      const wsChip = el("span", "inspector-chip", `ws: ${shortBasename(m.workspaces[0])}`);
      wsChip.title = m.workspaces.join("\n");
      meta.appendChild(wsChip);
    }

    dom.inspectorStrip.appendChild(meta);
    return;
  }

  if (state.selectedEdgeId) {
    const edge = edges.find((e) => e.id === state.selectedEdgeId);
    if (!edge) {
      dom.inspectorStrip.hidden = true;
      return;
    }
    dom.inspectorStrip.hidden = false;
    const top = el("div", "inspector-top");
    const ident = el("div", "inspector-ident");
    const fromMem = memberByName.get(edge.from);
    const toMem = memberByName.get(edge.to);
    ident.appendChild(createRoleIconSvg(fromMem ? fromMem.role : "worker", edge.from, fromMem ? fromMem.status : "idle", 13));
    ident.appendChild(el("span", "inspector-name mono", `@${edge.from}`));
    ident.appendChild(el("span", "ev-arrow", "→"));
    if (edge.to !== "all") {
      ident.appendChild(createRoleIconSvg(toMem ? toMem.role : "worker", edge.to, toMem ? toMem.status : "idle", 13));
    }
    ident.appendChild(el("span", "inspector-name mono", `@${edge.to}`));
    const lastKind = sanitizeEventKind(edge.lastKind);
    ident.appendChild(el("span", `ev-kind kind-${lastKind}`, getEventKindLabel(lastKind)));
    if (edge.isPeerHandoff) ident.appendChild(el("span", "inspector-chip is-warn", t("inspectorPeerHandoff")));
    ident.appendChild(
      el(
        "span",
        "inspector-chip mono tabular",
        t(edge.count === 1 ? "inspectorPosts" : "inspectorPostsPlural", { n: edge.count, seq: edge.lastSeq })
      )
    );
    top.appendChild(ident);

    const clearBtn = el("button", "ghost-btn", t("closeBtn"));
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => clearGraphSelection());
    top.appendChild(clearBtn);
    dom.inspectorStrip.appendChild(top);

    if (edge.lastSummary) {
      dom.inspectorStrip.appendChild(el("div", "inspector-task", edge.lastSummary));
    }
    return;
  }

  dom.inspectorStrip.hidden = true;
}
