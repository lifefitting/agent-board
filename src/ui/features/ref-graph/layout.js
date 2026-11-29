import { buildRoundedPolylinePath } from "../workflow-graph/layout.js";

export function computeRefGraphLayout(events, hideIsolatedFlag) {
  const asc = events.slice().sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  const bySeq = new Map();
  const parentsOf = new Map();
  const childrenOf = new Map();
  for (const ev of asc) {
    if (!ev || typeof ev.seq !== "number") continue;
    bySeq.set(ev.seq, ev);
    parentsOf.set(ev.seq, []);
    childrenOf.set(ev.seq, []);
  }

  const allEdges = [];
  const edgeKeys = new Set();
  for (const ev of asc) {
    if (!ev || !bySeq.has(ev.seq)) continue;
    const refs = Array.isArray(ev.refs) ? ev.refs : [];
    for (const rawRef of refs) {
      const rSeq = Number(rawRef);
      // Enforce strict DAG order (rSeq < ev.seq) to guarantee zero cycles defensively
      if (!Number.isFinite(rSeq) || rSeq >= ev.seq || !bySeq.has(rSeq)) continue;
      const key = `${rSeq}->${ev.seq}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      parentsOf.get(ev.seq).push(rSeq);
      childrenOf.get(rSeq).push(ev.seq);
      allEdges.push({ id: key, from: rSeq, to: ev.seq });
    }
  }
  for (const list of parentsOf.values()) list.sort((a, b) => a - b);
  for (const list of childrenOf.values()) list.sort((a, b) => a - b);

  // Partition into weakly connected components
  const visited = new Set();
  const chains = [];
  const isolated = [];
  for (const seq of bySeq.keys()) {
    if (visited.has(seq)) continue;
    const queue = [seq];
    visited.add(seq);
    const comp = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      comp.push(cur);
      for (const p of parentsOf.get(cur) || []) {
        if (!visited.has(p)) { visited.add(p); queue.push(p); }
      }
      for (const c of childrenOf.get(cur) || []) {
        if (!visited.has(c)) { visited.add(c); queue.push(c); }
      }
    }
    comp.sort((a, b) => a - b);
    if (comp.length >= 2) {
      chains.push({
        seqs: comp,
        minSeq: comp[0],
        maxSeq: comp[comp.length - 1]
      });
    } else {
      isolated.push(comp[0]);
    }
  }

  // Sort chains newest-first by maxSeq desc, isolated newest-first by seq desc
  chains.sort((a, b) => (b.maxSeq - a.maxSeq) || (b.minSeq - a.minSeq));
  isolated.sort((a, b) => b - a);

  const effectiveHideIsolated = chains.length > 0 ? Boolean(hideIsolatedFlag) : false;

  const CARD_W = 180;
  const CARD_H = 62;
  const COL_GAP = 68;
  const ROW_GAP = 16;
  const BAND_PAD_X = 16;
  const BAND_HEADER_H = 28;
  const BAND_PAD_BOTTOM = 16;
  const BAND_GAP = 16;
  const CANVAS_PAD = 14;
  const TRACK_STEP = 16;

  const bands = [];
  const nodeBoxes = new Map(); // seq -> { seq, event, x, y, w, h, depth, colIdx, rowIdx, bandId, fanIn, fanOut }
  const routedEdges = [];
  let curY = CANVAS_PAD;
  let maxBandRight = 460;
  let maxChainCols = 2;

  for (let bIdx = 0; bIdx < chains.length; bIdx++) {
    const ch = chains[bIdx];
    const compSet = new Set(ch.seqs);
    const depthOf = new Map();
    let maxDepth = 0;
    for (const s of ch.seqs) {
      const ps = (parentsOf.get(s) || []).filter((p) => compSet.has(p));
      const d = ps.length === 0 ? 0 : 1 + Math.max(...ps.map((p) => depthOf.get(p) || 0));
      depthOf.set(s, d);
      if (d > maxDepth) maxDepth = d;
    }

    const colCount = maxDepth + 1;
    if (colCount > maxChainCols) maxChainCols = colCount;
    const cols = Array.from({ length: colCount }, () => []);
    for (const s of ch.seqs) cols[depthOf.get(s)].push(s);

    // Barycenter row ordering left-to-right to minimize edge crossings
    const rowIndexOf = new Map();
    cols[0].sort((a, b) => a - b);
    cols[0].forEach((s, idx) => rowIndexOf.set(s, idx));
    for (let d = 1; d < colCount; d++) {
      cols[d].sort((a, b) => {
        const pa = (parentsOf.get(a) || []).filter((p) => rowIndexOf.has(p));
        const pb = (parentsOf.get(b) || []).filter((p) => rowIndexOf.has(p));
        const ba = pa.length > 0 ? pa.reduce((acc, p) => acc + rowIndexOf.get(p), 0) / pa.length : 0;
        const bb = pb.length > 0 ? pb.reduce((acc, p) => acc + rowIndexOf.get(p), 0) / pb.length : 0;
        if (Math.abs(ba - bb) > 1e-4) return ba - bb;
        return a - b;
      });
      cols[d].forEach((s, idx) => rowIndexOf.set(s, idx));
    }

    const compEdges = allEdges.filter((e) => compSet.has(e.from) && compSet.has(e.to));
    const skipEdges = compEdges
      .filter((e) => (depthOf.get(e.to) - depthOf.get(e.from)) > 1)
      .sort((a, b) => {
        const spanA = depthOf.get(a.to) - depthOf.get(a.from);
        const spanB = depthOf.get(b.to) - depthOf.get(b.from);
        if (spanA !== spanB) return spanA - spanB;
        return a.from - b.from || a.to - b.to;
      });

    // Allocate obstacle-free horizontal tracks in the band's top clearance corridor
    const trackEnds = [];
    const skipTrackOf = new Map();
    for (const se of skipEdges) {
      const x1 = CANVAS_PAD + BAND_PAD_X + depthOf.get(se.from) * (CARD_W + COL_GAP) + CARD_W + 14;
      const x2 = CANVAS_PAD + BAND_PAD_X + depthOf.get(se.to) * (CARD_W + COL_GAP) - 14;
      let assigned = -1;
      for (let tIdx = 0; tIdx < trackEnds.length; tIdx++) {
        if (trackEnds[tIdx] <= x1 - 14) { assigned = tIdx; break; }
      }
      if (assigned === -1) {
        assigned = trackEnds.length;
        trackEnds.push(x2);
      } else {
        trackEnds[assigned] = x2;
      }
      skipTrackOf.set(se.id, assigned);
    }

    const topCorridorH = trackEnds.length > 0 ? (trackEnds.length * TRACK_STEP + 16) : 0;
    const maxRows = Math.max(1, ...cols.map((c) => c.length));
    const contentH = maxRows * CARD_H + (maxRows - 1) * ROW_GAP;
    const bandX = CANVAS_PAD;
    const bandY = curY;
    const bandW = BAND_PAD_X * 2 + colCount * CARD_W + (colCount - 1) * COL_GAP;
    const cardsTopY = bandY + BAND_HEADER_H + topCorridorH + 6;
    const bandH = (cardsTopY - bandY) + contentH + BAND_PAD_BOTTOM;

    const bandId = `chain-${bIdx}`;
    bands.push({
      id: bandId,
      kind: "chain",
      x: bandX,
      y: bandY,
      w: bandW,
      h: bandH,
      minSeq: ch.minSeq,
      maxSeq: ch.maxSeq,
      count: ch.seqs.length,
      topCorridorY: bandY + BAND_HEADER_H + 8,
      topTrackCount: trackEnds.length
    });
    if (bandX + bandW > maxBandRight) maxBandRight = bandX + bandW;

    // Position cards symmetrically inside each depth column
    for (let d = 0; d < colCount; d++) {
      const col = cols[d];
      const colH = col.length * CARD_H + (col.length - 1) * ROW_GAP;
      const startY = cardsTopY + Math.round((contentH - colH) / 2);
      const colX = bandX + BAND_PAD_X + d * (CARD_W + COL_GAP);
      for (let r = 0; r < col.length; r++) {
        const s = col[r];
        nodeBoxes.set(s, {
          seq: s,
          event: bySeq.get(s),
          x: colX,
          y: startY + r * (CARD_H + ROW_GAP),
          w: CARD_W,
          h: CARD_H,
          depth: d,
          colIdx: d,
          rowIdx: r,
          bandId,
          fanIn: (parentsOf.get(s) || []).length,
          fanOut: (childrenOf.get(s) || []).length
        });
      }
    }

    // Spread exit/entry ports along right/left card borders cleanly
    const outOrder = new Map();
    const inOrder = new Map();
    for (const e of compEdges) {
      if (!outOrder.has(e.from)) outOrder.set(e.from, []);
      outOrder.get(e.from).push(e);
      if (!inOrder.has(e.to)) inOrder.set(e.to, []);
      inOrder.get(e.to).push(e);
    }
    for (const list of outOrder.values()) {
      list.sort((a, b) => {
        const sa = skipTrackOf.has(a.id) ? -1 : 1;
        const sb = skipTrackOf.has(b.id) ? -1 : 1;
        if (sa !== sb) return sa - sb;
        return nodeBoxes.get(a.to).y - nodeBoxes.get(b.to).y;
      });
    }
    for (const list of inOrder.values()) {
      list.sort((a, b) => {
        const sa = skipTrackOf.has(a.id) ? -1 : 1;
        const sb = skipTrackOf.has(b.id) ? -1 : 1;
        if (sa !== sb) return sa - sb;
        return nodeBoxes.get(a.from).y - nodeBoxes.get(b.from).y;
      });
    }

    // Track gutter offsets per column gutter so concurrent skip verticals stay cleanly separated
    const outGutterUsed = new Map();
    const inGutterUsed = new Map();

    for (const e of compEdges) {
      const u = nodeBoxes.get(e.from);
      const v = nodeBoxes.get(e.to);
      const oList = outOrder.get(e.from);
      const iList = inOrder.get(e.to);
      const oIdx = oList.indexOf(e);
      const iIdx = iList.indexOf(e);
      const y1 = Math.round(u.y + Math.max(12, Math.min(CARD_H - 12, (CARD_H * (oIdx + 1)) / (oList.length + 1))));
      const y2 = Math.round(v.y + Math.max(12, Math.min(CARD_H - 12, (CARD_H * (iIdx + 1)) / (iList.length + 1))));
      const x1 = u.x + CARD_W;
      const x2 = v.x - 2;

      if (v.depth === u.depth + 1) {
        // Adjacent column smooth cubic Bezier S-curve inside the 68px empty gutter
        const c1x = x1 + Math.round(COL_GAP * 0.48);
        const c2x = x2 - Math.round(COL_GAP * 0.48);
        routedEdges.push({
          edge: e,
          routeType: "adjacent",
          d: `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`,
          segments: [{ x1, y1, x2, y2 }]
        });
      } else {
        // Skip-depth obstacle-free gutter + elevated top-corridor bus (0 card piercings!)
        const tIdx = skipTrackOf.get(e.id) || 0;
        const trackY = bandY + BAND_HEADER_H + 10 + tIdx * TRACK_STEP;
        const oSlot = outGutterUsed.get(u.depth) || 0;
        outGutterUsed.set(u.depth, oSlot + 1);
        const iSlot = inGutterUsed.get(v.depth) || 0;
        inGutterUsed.set(v.depth, iSlot + 1);
        const exitX = Math.min(u.x + CARD_W + COL_GAP - 12, u.x + CARD_W + 14 + (oSlot % 4) * 9);
        const entryX = Math.max(v.x - COL_GAP + 12, v.x - 14 - (iSlot % 4) * 9);
        const pts = [
          { x: x1, y: y1 },
          { x: exitX, y: y1 },
          { x: exitX, y: trackY },
          { x: entryX, y: trackY },
          { x: entryX, y: y2 },
          { x: x2, y: y2 }
        ];
        const segments = [];
        for (let k = 0; k < pts.length - 1; k++) {
          segments.push({ x1: pts[k].x, y1: pts[k].y, x2: pts[k + 1].x, y2: pts[k + 1].y });
        }
        routedEdges.push({
          edge: e,
          routeType: "skip",
          trackY,
          d: buildRoundedPolylinePath(pts, 7),
          segments
        });
      }
    }

    curY = bandY + bandH + BAND_GAP;
  }

  // Optional Isolated Events bottom grid band
  if (!effectiveHideIsolated && isolated.length > 0) {
    const gridCols = Math.max(2, Math.min(4, maxChainCols));
    const gridRows = Math.ceil(isolated.length / gridCols);
    const bandX = CANVAS_PAD;
    const bandY = curY;
    const bandW = BAND_PAD_X * 2 + gridCols * CARD_W + (gridCols - 1) * 18;
    const cardsTopY = bandY + BAND_HEADER_H + 6;
    const bandH = (cardsTopY - bandY) + gridRows * CARD_H + (gridRows - 1) * ROW_GAP + BAND_PAD_BOTTOM;

    bands.push({
      id: "isolated",
      kind: "isolated",
      x: bandX,
      y: bandY,
      w: bandW,
      h: bandH,
      count: isolated.length
    });
    if (bandX + bandW > maxBandRight) maxBandRight = bandX + bandW;

    for (let idx = 0; idx < isolated.length; idx++) {
      const s = isolated[idx];
      const c = idx % gridCols;
      const r = Math.floor(idx / gridCols);
      nodeBoxes.set(s, {
        seq: s,
        event: bySeq.get(s),
        x: bandX + BAND_PAD_X + c * (CARD_W + 18),
        y: cardsTopY + r * (CARD_H + ROW_GAP),
        w: CARD_W,
        h: CARD_H,
        depth: 0,
        colIdx: c,
        rowIdx: r,
        bandId: "isolated",
        fanIn: 0,
        fanOut: 0
      });
    }
    curY = bandY + bandH + BAND_GAP;
  }

  const totalWidth = Math.max(460, maxBandRight + CANVAS_PAD);
  const totalHeight = Math.max(160, curY - BAND_GAP + CANVAS_PAD);

  return {
    width: totalWidth,
    height: totalHeight,
    bands,
    nodeBoxes,
    routedEdges,
    parentsOf,
    childrenOf,
    chainCount: chains.length,
    isolatedCount: isolated.length,
    edgeCount: allEdges.length,
    effectiveHideIsolated
  };
}

export function computeRefLineage(selectedSeq, parentsOf, childrenOf) {
  const ancestors = new Set();
  const descendants = new Set();
  if (selectedSeq === null || selectedSeq === undefined) {
    return { ancestors, descendants };
  }
  const upQueue = [selectedSeq];
  while (upQueue.length > 0) {
    const cur = upQueue.shift();
    for (const p of parentsOf.get(cur) || []) {
      if (!ancestors.has(p)) { ancestors.add(p); upQueue.push(p); }
    }
  }
  const downQueue = [selectedSeq];
  while (downQueue.length > 0) {
    const cur = downQueue.shift();
    for (const c of childrenOf.get(cur) || []) {
      if (!descendants.has(c)) { descendants.add(c); downQueue.push(c); }
    }
  }
  return { ancestors, descendants };
}
