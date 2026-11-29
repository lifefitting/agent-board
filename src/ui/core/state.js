import { loadSavedIde, loadSavedLang, loadSavedPanels, loadSavedRightPaneWidth, loadSavedTimelineHeight } from "./storage.js";

export const state = {
  lang: loadSavedLang(),
  ide: loadSavedIde(),
  detectedIdes: [],
  idesLoaded: false,
  snapshot: null,
  hasSseSnapshot: false,
  connState: "connecting",
  lastSyncMs: 0,
  collapsedAgentIds: new Set(),
  worktreeExpandOverrides: new Map(), // worktree.path -> boolean
  fileLineValues: new Map(),          // change.absolutePath -> string
  filterQuery: "",
  dirtyOnly: false,
  agentScope: "all",                  // "all" | "repo"
  viewModeOverride: null,             // null (auto) | "graph" | "tree"
  selectedSwarmId: null,              // SwarmGraph.swarmId
  selectedNodeName: null,             // SwarmMemberNode.name
  selectedEdgeId: null,               // SwarmEdge.id
  showPeerFlow: true,                 // Default ON: pure worker-to-worker peer handoffs
  showCoordEdges: false,              // Default OFF: top-bus coordinator edges (auto-reveals on click)
  showMonitorEdges: false,            // Default OFF: monitor stall edges (auto-reveals on click)
  timelineKindFilter: "all",          // "all" | "handoffs" | "alerts"
  timelineViewMode: "list",           // "list" | "refs"
  hideIsolatedRefs: true,             // true = hide 0-ref isolated events when >=1 chain exists
  timelineOrder: "desc",              // "desc" | "asc"
  selectedEventSeq: null,             // number | null (persisted across SSE updates)
  lastRenderedTimelineEvents: [],     // ordered filtered SwarmEvent[] for Prev/Next nav
  manualPanelState: loadSavedPanels(), // { graph, timeline, conflicts, worktrees, rightPane }: boolean | null
  timelineHeightPx: loadSavedTimelineHeight(), // number | null
  rightPaneWidthPx: loadSavedRightPaneWidth(), // number | null
  fullscreenPane: null, // "graph" | "timeline" | "right" | "conflicts" | "worktrees" | "detail" | null
  canvasFullscreen: false,
  graphZoom: 1,
  lastGraphLayout: { width: 0, height: 0 },
  timelineFullscreen: false,
  refGraphZoom: 1,
  lastRefGraphLayout: { width: 0, height: 0 },
  prevConflictCount: 0,
  closedDuringConflict: { rightPane: false, conflicts: false },
  guideOpen: false,
  healthBannerExpanded: true,
  eventSource: null,
  reconnectTimer: null
};
