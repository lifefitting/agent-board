export const IDE_STORAGE_KEY = "agent-board:default-ide";

export const PANELS_STORAGE_KEY = "agent-board:panels";

export const LANG_STORAGE_KEY = "agent-board:lang";

export const TIMELINE_HEIGHT_STORAGE_KEY = "agent-board:timeline-height";

export const RIGHT_PANE_WIDTH_STORAGE_KEY = "agent-board:right-pane-width";

export const FULLSCREEN_PANES = new Set(["graph", "timeline", "right", "conflicts", "worktrees", "detail"]);

export const IDE_PRIORITY_ORDER = ["cursor", "vscode", "xcode", "idea", "antigravity", "zed", "windsurf", "webstorm"];

export const ALLOWED_IDES = new Set(IDE_PRIORITY_ORDER);

export const IDE_DEFAULT_LABELS = {
  cursor: "Cursor",
  vscode: "VS Code",
  xcode: "Xcode",
  idea: "IDEA",
  antigravity: "Antigravity",
  zed: "Zed",
  windsurf: "Windsurf",
  webstorm: "WebStorm"
};

export const ALLOWED_LANGS = new Set(["zh", "en"]);

export const MAX_OPEN_LINE = 1000000;

export const MIN_TIMELINE_HEIGHT_PX = 140;

export const MIN_RIGHT_PANE_WIDTH_PX = 260;

export const MIN_GRAPH_ZOOM = 0.5;

export const MAX_GRAPH_ZOOM = 1.8;

export const SVG_NS = "http://www.w3.org/2000/svg";

export const STATUS_COLORS = {
  working: "#34d399",
  waiting: "#fbbf24",
  idle: "#64748b",
  killed: "#be123c",
  error: "#ef4444",
  unknown: "#4b5563"
};

export const EDGE_STYLES = {
  brief: { color: "#38bdf8", dash: "", width: 1.6, peerWidth: 2.0, label: "brief" },
  done: { color: "#34d399", dash: "", width: 2.1, peerWidth: 2.6, label: "done" },
  message: { color: "#fbbf24", dash: "", width: 1.9, peerWidth: 2.5, label: "" },
  blocked: { color: "#fb923c", dash: "6 4", width: 2.1, peerWidth: 2.5, label: "blk" },
  stall: { color: "#f87171", dash: "5 4", width: 2.0, peerWidth: 2.2, label: "stall" },
  broadcast: { color: "#94a3b8", dash: "3 3", width: 1.5, peerWidth: 1.5, label: "all" }
};

export const REF_KIND_COLORS = {
  brief: { fill: "rgba(56, 189, 248, 0.16)", stroke: "#38bdf8", text: "#7dd3fc" },
  done: { fill: "rgba(16, 185, 129, 0.18)", stroke: "#34d399", text: "#6ee7b7" },
  message: { fill: "rgba(245, 158, 11, 0.16)", stroke: "#fbbf24", text: "#fde68a" },
  stall: { fill: "rgba(239, 68, 68, 0.2)", stroke: "#f87171", text: "#fecaca" },
  blocked: { fill: "rgba(249, 115, 22, 0.18)", stroke: "#fb923c", text: "#fed7aa" },
  broadcast: { fill: "rgba(100, 116, 139, 0.2)", stroke: "#94a3b8", text: "#cbd5e1" }
};
