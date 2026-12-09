import dagre from '@dagrejs/dagre';
import { Edge, Node, Position } from '@xyflow/react';
import { ScenarioEdgeDto, ScenarioNodeDto } from '../types/studio';

export type LayoutMode = 'original' | 'dagre-lr' | 'dagre-tb';

const NODE_WIDTH = 266;
const NODE_HEIGHT = 122;

/** Natural sort rank for IVR branch labels so sibling branches line up cleanly without twisting. */
function branchSortKey(edge: Edge, meta?: ScenarioEdgeDto): [number, string] {
  const tt = meta?.tag_type || '';
  const tv = (meta?.tag_value || '').toLowerCase();
  const lbl = String(edge.label || meta?.label || '').toLowerCase();

  // Disabled / error / else branches go last
  if (meta && !meta.enabled) return [99, lbl];
  if (tv === 'over' || lbl.includes('초과') || lbl.includes('오류')) return [95, lbl];
  if (!tv && (tt === 'A' || tt === 'T' || tt === 'D' || tt === 'S' || tt === 'C')) return [90, lbl];

  if (tt === 'A') {
    const order: Record<string, number> = {
      define: 1,
      holiday: 2,
      normal: 3,
      mon: 4,
      tue: 5,
      wed: 6,
      thu: 7,
      fri: 8,
      sat: 9,
      sun: 10,
    };
    return [order[tv] ?? 20, tv];
  }
  if (tt === 'D') {
    const dtmfOrder = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '*', '#'];
    const idx = dtmfOrder.indexOf(tv);
    return [idx >= 0 ? idx + 1 : 30, tv];
  }
  if (tt === 'T') {
    return [10, tv.padStart(8, '0')];
  }
  if (tt === 'S') {
    return [15, tv.padStart(10, '0')];
  }
  return [50, lbl];
}

/** Check whether two 2D line segments strictly intersect (excluding shared endpoints). */
function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

/** Fast crossing + total edge-length cost evaluator to pick the cleanest Dagre layout automatically. */
function scoreLayout(
  posMap: Map<string, { x: number; y: number }>,
  activeEdges: Array<{ source: string; target: string }>
): number {
  const segs: Array<{ u: string; v: string; x1: number; y1: number; x2: number; y2: number }> = [];
  let totalLen = 0;
  for (const e of activeEdges) {
    const p1 = posMap.get(e.source);
    const p2 = posMap.get(e.target);
    if (!p1 || !p2) continue;
    segs.push({ u: e.source, v: e.target, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
    totalLen += Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }
  let crossings = 0;
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const b = segs[j];
      if (a.u === b.u || a.u === b.v || a.v === b.u || a.v === b.v) continue;
      if (segmentsCross(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)) {
        crossings += 1;
      }
    }
  }
  // Heavily penalize crossings; use normalized total edge length as tie-breaker
  return crossings * 10000 + totalLen * 0.01;
}

export function applyFlowLayout<T extends Record<string, unknown>>(
  nodes: Node<T>[],
  edges: Edge[],
  mode: LayoutMode,
  edgeMetaById?: Map<string, ScenarioEdgeDto>,
  lockedIds?: Set<string>
): Node<T>[] {
  if (mode === 'original') {
    return nodes.map((n) => {
      const orig = (n.data as Record<string, unknown>).__origPos as { x: number; y: number } | undefined;
      return {
        ...n,
        position: orig ? { x: orig.x * 1.45, y: orig.y * 1.25 } : n.position,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
      };
    });
  }

  const isLR = mode === 'dagre-lr';
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // 1. Filter valid edges & sort by natural branch order; collapse parallel (u, v) edges cleanly
  const sortedEdges = [...edges]
    .filter((e) => e.source !== e.target && nodeById.has(e.source) && nodeById.has(e.target))
    .sort((a, b) => {
      const ka = branchSortKey(a, edgeMetaById?.get(a.id));
      const kb = branchSortKey(b, edgeMetaById?.get(b.id));
      if (ka[0] !== kb[0]) return ka[0] - kb[0];
      return ka[1].localeCompare(kb[1]);
    });

  // Partition connected main graph vs isolated/orphan/memo nodes so orphans NEVER cut across main flow
  const degree = new Map<string, number>();
  const inDegree = new Map<string, number>();
  const outAdj = new Map<string, string[]>();
  const uniquePairs: Array<{ source: string; target: string; enabled: boolean; count: number }> = [];
  const pairIndex = new Map<string, number>();

  for (const e of sortedEdges) {
    const meta = edgeMetaById?.get(e.id);
    const enabled = meta ? meta.enabled : true;
    const key = `${e.source}->${e.target}`;
    const existingIdx = pairIndex.get(key);
    if (existingIdx !== undefined) {
      uniquePairs[existingIdx].count += 1;
      uniquePairs[existingIdx].enabled = uniquePairs[existingIdx].enabled || enabled;
      continue;
    }
    pairIndex.set(key, uniquePairs.length);
    uniquePairs.push({ source: e.source, target: e.target, enabled, count: 1 });

    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    const list = outAdj.get(e.source) || [];
    list.push(e.target);
    outAdj.set(e.source, list);
  }

  const connectedNodes: Node<T>[] = [];
  const isolatedNodes: Node<T>[] = [];
  for (const n of nodes) {
    const dto = (n.data as Record<string, unknown>)?.node as ScenarioNodeDto | undefined;
    if ((degree.get(n.id) || 0) === 0 || dto?.is_memo) {
      isolatedNodes.push(n);
    } else {
      connectedNodes.push(n);
    }
  }

  // BFS topological visit order starting from START4 / roots so Dagre receives a clean tree-first order
  const roots = connectedNodes
    .filter((n) => {
      const dto = (n.data as Record<string, unknown>)?.node as ScenarioNodeDto | undefined;
      return dto?.tablekind === 0 || (inDegree.get(n.id) || 0) === 0;
    })
    .sort((a, b) => {
      const da = (a.data as Record<string, unknown>)?.node as ScenarioNodeDto | undefined;
      const db = (b.data as Record<string, unknown>)?.node as ScenarioNodeDto | undefined;
      return (da?.tablekind === 0 ? -1 : 0) - (db?.tablekind === 0 ? -1 : 0);
    });

  const orderedConnected: Node<T>[] = [];
  const visited = new Set<string>();
  const queue: string[] = roots.map((r) => r.id);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const nObj = nodeById.get(cur);
    if (nObj && !isolatedNodes.includes(nObj)) orderedConnected.push(nObj);
    for (const nxt of outAdj.get(cur) || []) {
      if (!visited.has(nxt)) queue.push(nxt);
    }
  }
  for (const n of connectedNodes) {
    if (!visited.has(n.id)) orderedConnected.push(n);
  }

  // Detect DFS back-edges (retry loops) so they get lower layout weight and don't twist the main spine
  const backEdgeSet = new Set<string>();
  const dfsColor = new Map<string, 0 | 1 | 2>();
  const runDfs = (u: string) => {
    dfsColor.set(u, 1);
    for (const v of outAdj.get(u) || []) {
      const c = dfsColor.get(v) || 0;
      if (c === 1) {
        backEdgeSet.add(`${u}->${v}`);
      } else if (c === 0) {
        runDfs(v);
      }
    }
    dfsColor.set(u, 2);
  };
  for (const r of orderedConnected) {
    if ((dfsColor.get(r.id) || 0) === 0) runDfs(r.id);
  }

  const connectedIdSet = new Set(orderedConnected.map((n) => n.id));
  const activeEdges = uniquePairs.filter((e) => connectedIdSet.has(e.source) && connectedIdSet.has(e.target));

  // Evaluate candidate Dagre strategies and pick the layout with the MINIMUM edge crossings!
  type Candidate = { ranker: 'network-simplex' | 'tight-tree' | 'longest-path'; align?: 'UL' | 'DL' };
  const candidates: Candidate[] = [
    { ranker: 'network-simplex' },
    { ranker: 'network-simplex', align: 'UL' },
    { ranker: 'tight-tree' },
    { ranker: 'longest-path' },
  ];

  let bestPosMap = new Map<string, { x: number; y: number }>();
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({
      rankdir: isLR ? 'LR' : 'TB',
      ranker: cand.ranker,
      acyclicer: 'greedy',
      ...(cand.align ? { align: cand.align } : {}),
      nodesep: isLR ? 54 : 66,
      ranksep: isLR ? 138 : 108,
      edgesep: 28,
      marginx: 36,
      marginy: 36,
    });

    for (const node of orderedConnected) {
      const w = node.measured?.width || NODE_WIDTH;
      const h = node.measured?.height || NODE_HEIGHT;
      g.setNode(node.id, { width: Math.max(w, NODE_WIDTH), height: Math.max(h, NODE_HEIGHT) });
    }

    for (const e of activeEdges) {
      const pairKey = `${e.source}->${e.target}`;
      const isBack = backEdgeSet.has(pairKey);
      const tgtIn = inDegree.get(e.target) || 1;
      // Lower weight on retry back-edges and high-fan-in hub sinks so primary flows stay straight & uncrossed
      const weight = !e.enabled ? 1 : isBack ? 1 : tgtIn >= 4 ? 1 : 3;
      g.setEdge(e.source, e.target, { weight, minlen: 1 });
    }

    dagre.layout(g);

    const posMap = new Map<string, { x: number; y: number }>();
    for (const node of orderedConnected) {
      const p = g.node(node.id);
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        posMap.set(node.id, { x: p.x - (p.width || NODE_WIDTH) / 2, y: p.y - (p.height || NODE_HEIGHT) / 2 });
      }
    }

    const score = scoreLayout(posMap, activeEdges);
    if (score < bestScore) {
      bestScore = score;
      bestPosMap = posMap;
    }
  }

  // =========================================================================
  // Lock-Anchored Adjustment: Keep locked nodes 100% fixed & anchor unlocked
  // nodes cleanly around them so edges stay compact and never rubber-band!
  // =========================================================================
  const effectiveLocked = new Set<string>(
    lockedIds ? Array.from(lockedIds).filter((id) => nodeById.has(id)) : []
  );

  if (effectiveLocked.size > 0 && bestPosMap.size > 0) {
    const lockedConnectedIds = orderedConnected
      .map((n) => n.id)
      .filter((id) => effectiveLocked.has(id) && bestPosMap.has(id));

    if (lockedConnectedIds.length > 0) {
      // 1. Snapshot ideal Dagre positions (relative vectors)
      const dagreOrig = new Map<string, { x: number; y: number }>();
      for (const [k, p] of bestPosMap.entries()) dagreOrig.set(k, { x: p.x, y: p.y });

      // 2. Rigidly translate the entire connected layout to the centroid of locked anchors
      let sumDx = 0;
      let sumDy = 0;
      for (const aid of lockedConnectedIds) {
        const cur = nodeById.get(aid)!.position;
        const dg = dagreOrig.get(aid)!;
        sumDx += cur.x - dg.x;
        sumDy += cur.y - dg.y;
      }
      const shiftX = sumDx / lockedConnectedIds.length;
      const shiftY = sumDy / lockedConnectedIds.length;

      for (const node of orderedConnected) {
        if (effectiveLocked.has(node.id)) {
          bestPosMap.set(node.id, { x: node.position.x, y: node.position.y });
        } else {
          const dg = dagreOrig.get(node.id)!;
          bestPosMap.set(node.id, { x: dg.x + shiftX, y: dg.y + shiftY });
        }
      }

      // 3. When 2+ locked anchors exist, smoothly interpolate unlocked nodes via inverse-graph-distance
      //    harmonic anchor deltas + relative-edge spring relaxation so wires never stretch awkwardly!
      if (lockedConnectedIds.length >= 2) {
        const undirAdj = new Map<string, string[]>();
        for (const e of activeEdges) {
          const a = undirAdj.get(e.source) || [];
          a.push(e.target);
          undirAdj.set(e.source, a);
          const b = undirAdj.get(e.target) || [];
          b.push(e.source);
          undirAdj.set(e.target, b);
        }

        // BFS shortest graph distance from each locked anchor
        const distFromAnchor = new Map<string, Map<string, number>>();
        const anchorResidual = new Map<string, { dx: number; dy: number }>();
        for (const aid of lockedConnectedIds) {
          const cur = nodeById.get(aid)!.position;
          const dg = dagreOrig.get(aid)!;
          anchorResidual.set(aid, { dx: cur.x - (dg.x + shiftX), dy: cur.y - (dg.y + shiftY) });

          const dmap = new Map<string, number>([[aid, 0]]);
          const q: string[] = [aid];
          while (q.length > 0) {
            const u = q.shift()!;
            const du = dmap.get(u)!;
            for (const v of undirAdj.get(u) || []) {
              if (!dmap.has(v)) {
                dmap.set(v, du + 1);
                q.push(v);
              }
            }
          }
          distFromAnchor.set(aid, dmap);
        }

        // Apply inverse-distance weighted residual shift to every unlocked connected node
        for (const node of orderedConnected) {
          if (effectiveLocked.has(node.id)) continue;
          const base = bestPosMap.get(node.id)!;
          let wSum = 0;
          let wDx = 0;
          let wDy = 0;
          for (const aid of lockedConnectedIds) {
            const d = distFromAnchor.get(aid)?.get(node.id);
            if (d === undefined || d === 0) continue;
            const w = 1 / Math.pow(d, 1.8);
            const res = anchorResidual.get(aid)!;
            wSum += w;
            wDx += w * res.dx;
            wDy += w * res.dy;
          }
          if (wSum > 0) {
            bestPosMap.set(node.id, { x: base.x + wDx / wSum, y: base.y + wDy / wSum });
          }
        }

        // Light iterative spring relaxation preserving Dagre's intended directional edge vectors
        for (let iter = 0; iter < 14; iter++) {
          const nextStep = new Map<string, { x: number; y: number }>();
          for (const node of orderedConnected) {
            if (effectiveLocked.has(node.id)) continue;
            const curP = bestPosMap.get(node.id)!;
            const dgU = dagreOrig.get(node.id)!;
            const nbrs = undirAdj.get(node.id) || [];
            if (nbrs.length === 0) continue;
            let sumTx = 0;
            let sumTy = 0;
            let cnt = 0;
            for (const nb of nbrs) {
              const pNb = bestPosMap.get(nb);
              const dgNb = dagreOrig.get(nb);
              if (!pNb || !dgNb) continue;
              // Ideal position of `node` relative to `nb` according to Dagre
              const wt = effectiveLocked.has(nb) ? 2.2 : 1.0;
              sumTx += wt * (pNb.x + (dgU.x - dgNb.x));
              sumTy += wt * (pNb.y + (dgU.y - dgNb.y));
              cnt += wt;
            }
            if (cnt > 0) {
              const alpha = 0.35;
              nextStep.set(node.id, {
                x: curP.x + alpha * (sumTx / cnt - curP.x),
                y: curP.y + alpha * (sumTy / cnt - curP.y),
              });
            }
          }
          for (const [k, p] of nextStep.entries()) bestPosMap.set(k, p);
        }
      }

      // 4. Clean non-overlap pass (ONLY unlocked nodes ever shift away from locked or sibling boxes)
      const dims = new Map<string, { w: number; h: number }>();
      for (const n of orderedConnected) {
        dims.set(n.id, {
          w: Math.max(n.measured?.width || NODE_WIDTH, NODE_WIDTH) + 34,
          h: Math.max(n.measured?.height || NODE_HEIGHT, NODE_HEIGHT) + 28,
        });
      }
      for (let pass = 0; pass < 10; pass++) {
        let movedAny = false;
        for (let i = 0; i < orderedConnected.length; i++) {
          const aId = orderedConnected[i].id;
          const aLocked = effectiveLocked.has(aId);
          for (let j = i + 1; j < orderedConnected.length; j++) {
            const bId = orderedConnected[j].id;
            const bLocked = effectiveLocked.has(bId);
            if (aLocked && bLocked) continue;
            const pa = bestPosMap.get(aId)!;
            const pb = bestPosMap.get(bId)!;
            const da = dims.get(aId)!;
            const db = dims.get(bId)!;
            const dx = pb.x + db.w / 2 - (pa.x + da.w / 2);
            const dy = pb.y + db.h / 2 - (pa.y + da.h / 2);
            const ox = (da.w + db.w) / 2 - Math.abs(dx);
            const oy = (da.h + db.h) / 2 - Math.abs(dy);
            if (ox > 0 && oy > 0) {
              movedAny = true;
              const pushHoriz = isLR ? oy > ox * 1.45 : ox < oy;
              if (pushHoriz) {
                const sgn = dx >= 0 ? 1 : -1;
                if (aLocked) {
                  pb.x += sgn * ox;
                } else if (bLocked) {
                  pa.x -= sgn * ox;
                } else {
                  pa.x -= sgn * (ox / 2);
                  pb.x += sgn * (ox / 2);
                }
              } else {
                const sgn = dy >= 0 ? 1 : -1;
                if (aLocked) {
                  pb.y += sgn * oy;
                } else if (bLocked) {
                  pa.y -= sgn * oy;
                } else {
                  pa.y -= sgn * (oy / 2);
                  pb.y += sgn * (oy / 2);
                }
              }
            }
          }
        }
        if (!movedAny) break;
      }
    }
  }

  // Place isolated / orphan / memo nodes in a clean neat grid BELOW the main flow (preserving locked isolated nodes!)
  if (isolatedNodes.length > 0) {
    const unlockedIsolated: Node<T>[] = [];
    for (const n of isolatedNodes) {
      if (effectiveLocked.has(n.id)) {
        bestPosMap.set(n.id, { x: n.position.x, y: n.position.y });
      } else {
        unlockedIsolated.push(n);
      }
    }

    if (unlockedIsolated.length > 0) {
      let minX = 36;
      let maxY = 36;
      if (bestPosMap.size > 0) {
        minX = Math.min(...Array.from(bestPosMap.values()).map((p) => p.x));
        maxY = Math.max(...Array.from(bestPosMap.values()).map((p) => p.y)) + NODE_HEIGHT + 92;
      }
      const cols = Math.max(3, Math.ceil(Math.sqrt(unlockedIsolated.length)));
      const lockedBoxes = Array.from(effectiveLocked).map((id) => {
        const ln = nodeById.get(id)!;
        return {
          x: ln.position.x,
          y: ln.position.y,
          w: Math.max(ln.measured?.width || NODE_WIDTH, NODE_WIDTH) + 32,
          h: Math.max(ln.measured?.height || NODE_HEIGHT, NODE_HEIGHT) + 24,
        };
      });
      let slot = 0;
      for (const n of unlockedIsolated) {
        let cx = 0;
        let cy = 0;
        for (let attempt = 0; attempt < 40; attempt++) {
          const col = slot % cols;
          const row = Math.floor(slot / cols);
          slot += 1;
          cx = Math.round(minX + col * (NODE_WIDTH + 48));
          cy = Math.round(maxY + row * (NODE_HEIGHT + 44));
          const hitsLocked = lockedBoxes.some(
            (b) => cx < b.x + b.w && cx + NODE_WIDTH > b.x && cy < b.y + b.h && cy + NODE_HEIGHT > b.y
          );
          if (!hitsLocked) break;
        }
        bestPosMap.set(n.id, { x: cx, y: cy });
      }
    }
  }

  return nodes.map((node) => {
    if (effectiveLocked.has(node.id)) {
      return {
        ...node,
        sourcePosition: isLR ? Position.Right : Position.Bottom,
        targetPosition: isLR ? Position.Left : Position.Top,
        position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
      };
    }
    const pos = bestPosMap.get(node.id);
    return {
      ...node,
      sourcePosition: isLR ? Position.Right : Position.Bottom,
      targetPosition: isLR ? Position.Left : Position.Top,
      position: pos ? { x: Math.round(pos.x), y: Math.round(pos.y) } : node.position,
    };
  });
}
