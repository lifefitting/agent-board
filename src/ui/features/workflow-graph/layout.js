import { EDGE_STYLES } from "../../core/constants.js";
import { sanitizeEventKind } from "../../core/format.js";
import { findSwarmHubNames } from "../../core/selectors.js";
import { t } from "../../i18n/index.js";

export function buildRoundedPolylinePath(rawPoints, radius) {
  const pts = [];
  for (const p of rawPoints) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > 0.25 || Math.abs(prev.y - p.y) > 0.25) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  // Remove collinear middle points
  const clean = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0 || i === pts.length - 1) {
      clean.push(pts[i]);
      continue;
    }
    const a = clean[clean.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const sameX = Math.abs(a.x - b.x) < 0.25 && Math.abs(b.x - c.x) < 0.25;
    const sameY = Math.abs(a.y - b.y) < 0.25 && Math.abs(b.y - c.y) < 0.25;
    if (!sameX && !sameY) clean.push(b);
  }
  if (clean.length < 2) return "";

  let d = `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`;
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const cur = clean[i];
    const next = clean[i + 1];
    const v1x = prev.x - cur.x;
    const v1y = prev.y - cur.y;
    const v2x = next.x - cur.x;
    const v2y = next.y - cur.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    const r = Math.min(radius, len1 * 0.48, len2 * 0.48);
    if (r < 1) {
      d += ` L ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
    } else {
      const bx = cur.x + (v1x / len1) * r;
      const by = cur.y + (v1y / len1) * r;
      const ax = cur.x + (v2x / len2) * r;
      const ay = cur.y + (v2y / len2) * r;
      d += ` L ${bx.toFixed(1)} ${by.toFixed(1)} Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}, ${ax.toFixed(1)} ${ay.toFixed(1)}`;
    }
  }
  const last = clean[clean.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function evalCubicBezier(x1, y1, cx1, cy1, cx2, cy2, x2, y2, t) {
  const u = 1 - t;
  const u2 = u * u;
  const u3 = u2 * u;
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: u3 * x1 + 3 * u2 * t * cx1 + 3 * u * t2 * cx2 + t3 * x2,
    y: u3 * y1 + 3 * u2 * t * cy1 + 3 * u * t2 * cy2 + t3 * y2
  };
}

export function formatEdgePillLabel(edge) {
  const kind = sanitizeEventKind(edge.lastKind);
  const cnt = Number(edge.count || 1);
  const seq = Number(edge.lastSeq || 0);
  if (kind === "message") {
    return cnt > 1 ? `×${cnt} #${seq}` : `#${seq}`;
  }
  const prefix = (EDGE_STYLES[kind] && EDGE_STYLES[kind].label) || kind;
  return cnt > 1 ? `${prefix} ×${cnt} #${seq}` : `${prefix} #${seq}`;
}

export function rectsOverlap(a, b, pad) {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

export function computeSwarmLayoutAndRoutes(swarm, visibleEdges) {
  const CARD_W = 220;
  const CARD_H = 84;
  const COORD_W = 248;
  const COORD_H = 68;
  const MON_W = 192;
  const MON_H = 44;
  const LANE_PAD_X = 16;
  const LANE_PAD_TOP = 50;
  const LANE_PAD_BOTTOM = 16;
  const CARD_GAP_Y = 26;
  const LANE_W = CARD_W + LANE_PAD_X * 2; // 252
  const COL_GAP_X = 96;
  const CANVAS_PAD_X = 68;
  const CANVAS_PAD_Y = 18;

  const members = Array.isArray(swarm.members) ? swarm.members : [];
  const byName = new Map();
  for (const m of members) {
    if (m && m.name) byName.set(m.name, m);
  }

  const { coordMember: coordinator, monitorMember: monitor } = findSwarmHubNames(swarm);
  const placed = new Set();
  if (coordinator) placed.add(coordinator.name);
  if (monitor) placed.add(monitor.name);

  const lanes = [];
  const rawThreads = Array.isArray(swarm.threads) ? swarm.threads : [];
  for (const t of rawThreads) {
    if (!t) continue;
    const laneMembers = [];
    for (const name of (Array.isArray(t.members) ? t.members : [])) {
      const m = byName.get(name);
      if (m && !placed.has(m.name)) {
        placed.add(m.name);
        laneMembers.push(m);
      }
    }
    if (laneMembers.length > 0) {
      lanes.push({
        id: t.id || `lane-${lanes.length}`,
        stageNum: String(lanes.length + 1).padStart(2, "0"),
        title: t.title || t.id || "Stage",
        goal: t.goal || "",
        members: laneMembers
      });
    }
  }

  const unassigned = members.filter((m) => m && !placed.has(m.name));
  if (unassigned.length > 0) {
    for (const m of unassigned) placed.add(m.name);
    lanes.push({
      id: "__unassigned__",
      stageNum: String(lanes.length + 1).padStart(2, "0"),
      title: lanes.length > 0 ? t("stageWorkers") : t("stageSwarmWorkers"),
      goal: t("stageRosterGoal"),
      members: unassigned
    });
  }

  // Preliminary column lookup to count top-bus and bottom-bus tracks accurately
  const colOf = new Map();
  const rowOf = new Map();
  const isHubName = new Set();
  if (coordinator) isHubName.add(coordinator.name);
  if (monitor) isHubName.add(monitor.name);
  for (let c = 0; c < lanes.length; c++) {
    for (let r = 0; r < lanes[c].members.length; r++) {
      colOf.set(lanes[c].members[r].name, c);
      rowOf.set(lanes[c].members[r].name, r);
    }
  }

  const hubDirectEdges = [];
  const topBusEdges = [];
  const skipBusEdges = [];
  const adjEdges = [];
  const sameColEdges = [];

  for (const edge of visibleEdges) {
    const fromHub = isHubName.has(edge.from);
    const toHub = isHubName.has(edge.to);
    if (fromHub && toHub) {
      hubDirectEdges.push(edge);
    } else if (fromHub || toHub) {
      topBusEdges.push(edge);
    } else {
      const fc = colOf.get(edge.from);
      const tc = colOf.get(edge.to);
      if (fc === undefined || tc === undefined) continue;
      const span = Math.abs(fc - tc);
      if (span === 0) sameColEdges.push(edge);
      else if (span === 1) adjEdges.push(edge);
      else skipBusEdges.push(edge);
    }
  }

  const hasRow0 = Boolean(coordinator || monitor);
  const ROW0_H = coordinator ? COORD_H : (monitor ? MON_H : 0);
  const row0Bottom = hasRow0 ? CANVAS_PAD_Y + ROW0_H : CANVAS_PAD_Y;
  const TOP_TRACK_STEP = 26;
  const TOP_BUS_H = !hasRow0
    ? 0
    : (topBusEdges.length > 0 ? 30 + topBusEdges.length * TOP_TRACK_STEP + 24 : 28);
  const row1Top = row0Bottom + TOP_BUS_H;

  const pipelineW = lanes.length > 0
    ? lanes.length * LANE_W + Math.max(0, lanes.length - 1) * COL_GAP_X
    : COORD_W;
  const minRow0W = (coordinator ? COORD_W : 0) + (monitor ? MON_W : 0) + (coordinator && monitor ? 104 : 0);
  const effectiveW = Math.max(pipelineW, minRow0W);
  const startPipelineX = CANVAS_PAD_X + Math.round((effectiveW - pipelineW) / 2);

  const nodes = new Map();
  const laneRects = [];

  // Row 0: Coordinator (top-center) + Monitor (compact top-right pill)
  if (coordinator) {
    let coordX = CANVAS_PAD_X + Math.round((effectiveW - COORD_W) / 2);
    if (monitor) {
      const monX = CANVAS_PAD_X + effectiveW - MON_W;
      if (coordX + COORD_W + 96 > monX) {
        coordX = Math.max(CANVAS_PAD_X, monX - 96 - COORD_W);
      }
    }
    nodes.set(coordinator.name, {
      member: coordinator,
      x: coordX,
      y: CANVAS_PAD_Y,
      w: COORD_W,
      h: COORD_H,
      col: -1,
      row: -1,
      isHub: true,
      isMonitor: false
    });
  }
  if (monitor) {
    const monX = CANVAS_PAD_X + effectiveW - MON_W;
    const monY = CANVAS_PAD_Y + Math.round((ROW0_H - MON_H) / 2);
    nodes.set(monitor.name, {
      member: monitor,
      x: monX,
      y: monY,
      w: MON_W,
      h: MON_H,
      col: -2,
      row: -1,
      isHub: true,
      isMonitor: true
    });
  }

  // Row 1: Numbered Stage Swimlanes
  let maxLaneBottom = row1Top + CARD_H + LANE_PAD_TOP + LANE_PAD_BOTTOM;
  for (let c = 0; c < lanes.length; c++) {
    const lane = lanes[c];
    const laneX = startPipelineX + c * (LANE_W + COL_GAP_X);
    const innerH = lane.members.length * CARD_H + Math.max(0, lane.members.length - 1) * CARD_GAP_Y;
    const laneH = LANE_PAD_TOP + innerH + LANE_PAD_BOTTOM;
    laneRects.push({
      ...lane,
      x: laneX,
      y: row1Top,
      w: LANE_W,
      h: laneH,
      col: c
    });
    for (let r = 0; r < lane.members.length; r++) {
      const m = lane.members[r];
      nodes.set(m.name, {
        member: m,
        x: laneX + LANE_PAD_X,
        y: row1Top + LANE_PAD_TOP + r * (CARD_H + CARD_GAP_Y),
        w: CARD_W,
        h: CARD_H,
        col: c,
        row: r,
        isHub: false,
        isMonitor: false
      });
    }
    maxLaneBottom = Math.max(maxLaneBottom, row1Top + laneH);
  }

  const BOT_TRACK_STEP = 28;
  const BOTTOM_BUS_H = skipBusEdges.length > 0
    ? 34 + skipBusEdges.length * BOT_TRACK_STEP + 26
    : 22;

  const width = CANVAS_PAD_X * 2 + effectiveW;
  const height = Math.max(240, maxLaneBottom + BOTTOM_BUS_H);

  // Gutter drop-channel allocator (strictly outside all card bounding boxes!)
  const leftGutterCount = new Map();
  const rightGutterCount = new Map();
  const cardLeftPortCount = new Map();
  const cardRightPortCount = new Map();

  function allocLeftGutterX(col) {
    const idx = leftGutterCount.get(col) || 0;
    leftGutterCount.set(col, idx + 1);
    const lane = laneRects[col];
    const minX = col === 0 ? 14 : laneRects[col - 1].x + LANE_W + 52;
    const maxX = lane.x - 10;
    return Math.max(minX, maxX - (idx % 6) * 6);
  }

  function allocRightGutterX(col) {
    const idx = rightGutterCount.get(col) || 0;
    rightGutterCount.set(col, idx + 1);
    const lane = laneRects[col];
    const minX = lane.x + LANE_W + 10;
    const maxX = col === lanes.length - 1 ? width - 14 : laneRects[col + 1].x - 52;
    return Math.min(maxX, minX + (idx % 6) * 6);
  }

  function allocCardPortY(nodeName, side, zoneBase, zoneStep) {
    const map = side === "left" ? cardLeftPortCount : cardRightPortCount;
    const key = `${nodeName}:${zoneBase}`;
    const idx = map.get(key) || 0;
    map.set(key, idx + 1);
    const n = nodes.get(nodeName);
    const rawY = n.y + zoneBase + (idx % 3) * zoneStep;
    return Math.max(n.y + 12, Math.min(n.y + n.h - 12, rawY));
  }

  const visiblePairSet = new Set(visibleEdges.map((e) => `${e.from}->${e.to}`));
  const routedEdges = [];

  // 1. Row-0 direct Hub <-> Hub edges (e.g., monitor -> coordinator)
  for (const edge of hubDirectEdges) {
    const fn = nodes.get(edge.from);
    const tn = nodes.get(edge.to);
    const hasRev = visiblePairSet.has(`${edge.to}->${edge.from}`);
    const revSign = edge.from > edge.to ? 1 : -1;
    const leftToRight = fn.x < tn.x;
    const x1 = leftToRight ? fn.x + fn.w : fn.x;
    const x2 = leftToRight ? tn.x : tn.x + tn.w;
    const baseY = Math.max(fn.y, tn.y) + Math.min(fn.h, tn.h) * 0.5;
    const y = baseY + (hasRev ? revSign * 9 : 0);
    const d = `M ${x1.toFixed(1)} ${y.toFixed(1)} L ${x2.toFixed(1)} ${y.toFixed(1)}`;
    const t = hasRev ? (revSign > 0 ? 0.62 : 0.38) : 0.5;
    routedEdges.push({
      edge,
      routeType: "hubDirect",
      d,
      lx: x1 + (x2 - x1) * t,
      ly: y,
      trackY: y,
      minX: Math.min(x1, x2) + 8,
      maxX: Math.max(x1, x2) - 8
    });
  }

  // 2. Top-Bus Hub <-> Row-1 Worker edges (strictly via Corridor A + empty column gutters!)
  topBusEdges.sort((a, b) => {
    const wa = isHubName.has(a.from) ? a.to : a.from;
    const wb = isHubName.has(b.from) ? b.to : b.from;
    const ca = colOf.get(wa) ?? 0;
    const cb = colOf.get(wb) ?? 0;
    if (ca !== cb) return ca - cb;
    const ra = rowOf.get(wa) ?? 0;
    const rb = rowOf.get(wb) ?? 0;
    if (ra !== rb) return ra - rb;
    return a.id.localeCompare(b.id);
  });

  // Pre-compute hub bottom port spread sorted by worker column for clean fan-out
  const hubBuckets = new Map();
  for (const edge of topBusEdges) {
    const hubName = isHubName.has(edge.from) ? edge.from : edge.to;
    if (!hubBuckets.has(hubName)) hubBuckets.set(hubName, []);
    hubBuckets.get(hubName).push(edge);
  }
  const hubPortXMap = new Map();
  for (const [hubName, list] of hubBuckets.entries()) {
    const hn = nodes.get(hubName);
    const span = Math.max(16, hn.w - 44);
    for (let i = 0; i < list.length; i++) {
      const frac = list.length === 1 ? 0.5 : i / (list.length - 1);
      hubPortXMap.set(list[i].id, hn.x + 22 + frac * span);
    }
  }

  for (let i = 0; i < topBusEdges.length; i++) {
    const edge = topBusEdges[i];
    const fromIsHub = isHubName.has(edge.from);
    const hubNode = nodes.get(fromIsHub ? edge.from : edge.to);
    const workerNode = nodes.get(fromIsHub ? edge.to : edge.from);
    const trackY = row0Bottom + 26 + i * TOP_TRACK_STEP;
    const hubX = hubPortXMap.get(edge.id) || (hubNode.x + hubNode.w * 0.5);
    const hubBottomY = hubNode.y + hubNode.h;

    let pts;
    let dropX;
    if (fromIsHub) {
      dropX = allocLeftGutterX(workerNode.col);
      const portY = allocCardPortY(workerNode.member.name, "left", 18, 8);
      pts = [
        { x: hubX, y: hubBottomY },
        { x: hubX, y: trackY },
        { x: dropX, y: trackY },
        { x: dropX, y: portY },
        { x: workerNode.x, y: portY }
      ];
    } else {
      dropX = allocRightGutterX(workerNode.col);
      const portY = allocCardPortY(workerNode.member.name, "right", 18, 8);
      pts = [
        { x: workerNode.x + workerNode.w, y: portY },
        { x: dropX, y: portY },
        { x: dropX, y: trackY },
        { x: hubX, y: trackY },
        { x: hubX, y: hubBottomY }
      ];
    }

    const d = buildRoundedPolylinePath(pts, 10);
    const segMidX = (hubX + dropX) * 0.5;
    routedEdges.push({
      edge,
      routeType: "topBus",
      d,
      lx: segMidX,
      ly: trackY,
      trackY,
      minX: 16,
      maxX: width - 16
    });
  }

  // 3. Adjacent-Column Peer Edges (strictly inside the 96px inter-column gutter!)
  for (const edge of adjEdges) {
    const fn = nodes.get(edge.from);
    const tn = nodes.get(edge.to);
    const hasRev = visiblePairSet.has(`${edge.to}->${edge.from}`);
    const revSign = edge.from > edge.to ? 1 : -1;
    const forward = fn.col < tn.col;
    const x1 = forward ? fn.x + fn.w : fn.x;
    const x2 = forward ? tn.x : tn.x + tn.w;
    const portOff = hasRev ? revSign * 14 : 0;
    const y1 = Math.max(fn.y + 16, Math.min(fn.y + fn.h - 16, fn.y + fn.h * 0.5 + portOff));
    const y2 = Math.max(tn.y + 16, Math.min(tn.y + tn.h - 16, tn.y + tn.h * 0.5 + portOff));
    const dx = Math.abs(x2 - x1) * 0.46;
    const cx1 = forward ? x1 + dx : x1 - dx;
    const cx2 = forward ? x2 - dx : x2 + dx;
    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const preferredT = hasRev ? (revSign > 0 ? 0.62 : 0.38) : 0.5;
    const pt = evalCubicBezier(x1, y1, cx1, y1, cx2, y2, x2, y2, preferredT);
    routedEdges.push({
      edge,
      routeType: "adj",
      d,
      lx: pt.x,
      ly: pt.y,
      preferredT,
      bezier: { x1, y1, cx1, cy1: y1, cx2, cy2: y2, x2, y2 },
      minX: Math.min(x1, x2) + 8,
      maxX: Math.max(x1, x2) - 8
    });
  }

  // 4. Same-Column Peer Edges (compact rounded arc in column's right gutter!)
  for (const edge of sameColEdges) {
    const fn = nodes.get(edge.from);
    const tn = nodes.get(edge.to);
    const hasRev = visiblePairSet.has(`${edge.to}->${edge.from}`);
    const revSign = edge.from > edge.to ? 1 : -1;
    const arcX = allocRightGutterX(fn.col);
    const y1 = allocCardPortY(edge.from, "right", 44, 10);
    const y2 = allocCardPortY(edge.to, "right", 44, 10);
    const pts = [
      { x: fn.x + fn.w, y: y1 },
      { x: arcX, y: y1 },
      { x: arcX, y: y2 },
      { x: tn.x + tn.w, y: y2 }
    ];
    const d = buildRoundedPolylinePath(pts, 11);
    const preferredT = hasRev ? (revSign > 0 ? 0.62 : 0.38) : 0.5;
    routedEdges.push({
      edge,
      routeType: "sameCol",
      d,
      lx: arcX,
      ly: y1 + (y2 - y1) * preferredT,
      preferredT,
      arcX,
      y1,
      y2
    });
  }

  // 5. Skip-Column Peer Edges (dedicated Bottom Routing Bus below all swimlanes!)
  skipBusEdges.sort((a, b) => {
    const spanA = Math.abs((colOf.get(a.from) ?? 0) - (colOf.get(a.to) ?? 0));
    const spanB = Math.abs((colOf.get(b.from) ?? 0) - (colOf.get(b.to) ?? 0));
    if (spanA !== spanB) return spanA - spanB;
    return a.id.localeCompare(b.id);
  });

  for (let k = 0; k < skipBusEdges.length; k++) {
    const edge = skipBusEdges[k];
    const fn = nodes.get(edge.from);
    const tn = nodes.get(edge.to);
    const busY = maxLaneBottom + 30 + k * BOT_TRACK_STEP;
    const forward = fn.col < tn.col;
    let pts;
    let dropA;
    let dropB;
    if (forward) {
      dropA = allocRightGutterX(fn.col);
      dropB = allocLeftGutterX(tn.col);
      const yA = allocCardPortY(edge.from, "right", 62, 7);
      const yB = allocCardPortY(edge.to, "left", 62, 7);
      pts = [
        { x: fn.x + fn.w, y: yA },
        { x: dropA, y: yA },
        { x: dropA, y: busY },
        { x: dropB, y: busY },
        { x: dropB, y: yB },
        { x: tn.x, y: yB }
      ];
    } else {
      dropA = allocLeftGutterX(fn.col);
      dropB = allocRightGutterX(tn.col);
      const yA = allocCardPortY(edge.from, "left", 66, 7);
      const yB = allocCardPortY(edge.to, "right", 66, 7);
      pts = [
        { x: fn.x, y: yA },
        { x: dropA, y: yA },
        { x: dropA, y: busY },
        { x: dropB, y: busY },
        { x: dropB, y: yB },
        { x: tn.x + tn.w, y: yB }
      ];
    }
    const d = buildRoundedPolylinePath(pts, 11);
    routedEdges.push({
      edge,
      routeType: "skipBus",
      d,
      lx: (dropA + dropB) * 0.5,
      ly: busY,
      trackY: busY,
      minX: Math.min(dropA, dropB) + 12,
      maxX: Math.max(dropA, dropB) - 12
    });
  }

  // 6. Deterministic 2D Label Collision Resolver (0 pill-pill & 0 pill-card overlaps!)
  const cardBoxes = Array.from(nodes.values()).map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
  const placedPills = [];

  for (const r of routedEdges) {
    const label = formatEdgePillLabel(r.edge);
    const pw = Math.max(32, Math.ceil(label.length * 6.0 + 11));
    const ph = 17;
    r.label = label;
    r.pw = pw;
    r.ph = ph;

    const candidates = [];
    if (r.routeType === "topBus" || r.routeType === "skipBus" || r.routeType === "hubDirect") {
      const offsets = [0, 34, -34, 68, -68, 102, -102, 136, -136, 174, -174, 212, -212];
      for (const dx of offsets) {
        const cx = Math.max(pw / 2 + 8, Math.min(width - pw / 2 - 8, r.lx + dx));
        candidates.push({ x: cx, y: r.trackY });
      }
    } else if (r.routeType === "adj" && r.bezier) {
      const b = r.bezier;
      const ts = [r.preferredT, 0.5, 0.34, 0.66, 0.24, 0.76];
      const dys = [0, -21, 21, -42, 42, -63, 63];
      for (const dy of dys) {
        for (const t of ts) {
          const p = evalCubicBezier(b.x1, b.y1, b.cx1, b.cy1, b.cx2, b.cy2, b.x2, b.y2, t);
          const cx = Math.max(r.minX + pw / 2, Math.min(r.maxX - pw / 2, p.x));
          const cy = Math.max(ph / 2 + 8, Math.min(height - ph / 2 - 8, p.y + dy));
          candidates.push({ x: cx, y: cy });
        }
      }
    } else if (r.routeType === "sameCol") {
      const ts = [r.preferredT, 0.5, 0.3, 0.7, 0.18, 0.82];
      const dxs = [0, 18, -18, 34];
      for (const dx of dxs) {
        for (const t of ts) {
          candidates.push({
            x: Math.max(pw / 2 + 8, Math.min(width - pw / 2 - 8, r.arcX + dx)),
            y: r.y1 + (r.y2 - r.y1) * t
          });
        }
      }
    } else {
      candidates.push({ x: r.lx, y: r.ly });
    }

    let chosen = candidates[0] || { x: r.lx, y: r.ly };
    for (const cand of candidates) {
      const box = { x: cand.x - pw / 2, y: cand.y - ph / 2, w: pw, h: ph };
      const hitPill = placedPills.some((p) => rectsOverlap(box, p, 3));
      const hitCard = cardBoxes.some((c) => rectsOverlap(box, c, 3));
      if (!hitPill && !hitCard) {
        chosen = cand;
        break;
      }
    }
    r.lx = chosen.x;
    r.ly = chosen.y;
    placedPills.push({ x: chosen.x - pw / 2, y: chosen.y - ph / 2, w: pw, h: ph });
  }

  return {
    width,
    height,
    nodes,
    laneRects,
    routedEdges,
    hasRow0,
    row0Bottom,
    row1Top,
    maxLaneBottom,
    topBusCount: topBusEdges.length,
    skipBusCount: skipBusEdges.length
  };
}
