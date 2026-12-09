/**
 * Pure geometry helpers for manual layout convenience:
 * 1. Live magnetic alignment snap guidelines during single-node drag
 * 2. Multi-selection partial alignment (left/center/right/top/middle/bottom) & equal-gap distribution
 */

export type AlignAction =
  | 'left'
  | 'center-x'
  | 'right'
  | 'top'
  | 'center-y'
  | 'bottom'
  | 'distribute-x'
  | 'distribute-y';

export const ALIGN_ACTION_LABELS: Record<AlignAction, string> = {
  left: '왼쪽 맞춤',
  'center-x': '가로 중앙 맞춤',
  right: '오른쪽 맞춤',
  top: '위쪽 맞춤',
  'center-y': '세로 중앙 맞춤',
  bottom: '아래쪽 맞춤',
  'distribute-x': '가로 간격 균등',
  'distribute-y': '세로 간격 균등',
};

export interface RectNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ActiveSnapGuides {
  vertical?: { x: number; y1: number; y2: number };
  horizontal?: { y: number; x1: number; x2: number };
}

export interface SnapResult {
  x: number;
  y: number;
  guides: ActiveSnapGuides;
}

/**
 * Compute magnetic alignment snap for a single dragged node against visible sibling nodes.
 * Matches left/center/right on X and top/middle/bottom on Y within `threshold` flow pixels.
 */
export function computeSnapPosition(
  dragged: RectNode,
  others: RectNode[],
  threshold = 7
): SnapResult {
  let bestDx = threshold + 1;
  let snappedX = dragged.x;
  let verticalGuide: ActiveSnapGuides['vertical'] | undefined;

  let bestDy = threshold + 1;
  let snappedY = dragged.y;
  let horizontalGuide: ActiveSnapGuides['horizontal'] | undefined;

  const dLeft = dragged.x;
  const dCx = dragged.x + dragged.w / 2;
  const dRight = dragged.x + dragged.w;
  const dTop = dragged.y;
  const dCy = dragged.y + dragged.h / 2;
  const dBottom = dragged.y + dragged.h;

  for (const o of others) {
    if (o.id === dragged.id) continue;

    // X candidates: [draggedAnchor, otherAnchor, resultingDraggedX]
    const oLeft = o.x;
    const oCx = o.x + o.w / 2;
    const oRight = o.x + o.w;
    const xPairs: Array<[number, number, number]> = [
      [dLeft, oLeft, oLeft],
      [dCx, oCx, oCx - dragged.w / 2],
      [dRight, oRight, oRight - dragged.w],
      [dLeft, oRight, oRight],
      [dRight, oLeft, oLeft - dragged.w],
    ];
    for (const [da, oa, nextX] of xPairs) {
      const dist = Math.abs(da - oa);
      if (dist <= threshold && dist < bestDx) {
        bestDx = dist;
        snappedX = nextX;
        verticalGuide = {
          x: oa,
          y1: Math.min(dragged.y, o.y) - 24,
          y2: Math.max(dragged.y + dragged.h, o.y + o.h) + 24,
        };
      }
    }

    // Y candidates: [draggedAnchor, otherAnchor, resultingDraggedY]
    const oTop = o.y;
    const oCy = o.y + o.h / 2;
    const oBottom = o.y + o.h;
    const yPairs: Array<[number, number, number]> = [
      [dTop, oTop, oTop],
      [dCy, oCy, oCy - dragged.h / 2],
      [dBottom, oBottom, oBottom - dragged.h],
      [dTop, oBottom, oBottom],
      [dBottom, oTop, oTop - dragged.h],
    ];
    for (const [da, oa, nextY] of yPairs) {
      const dist = Math.abs(da - oa);
      if (dist <= threshold && dist < bestDy) {
        bestDy = dist;
        snappedY = nextY;
        horizontalGuide = {
          y: oa,
          x1: Math.min(dragged.x, o.x) - 24,
          x2: Math.max(dragged.x + dragged.w, o.x + o.w) + 24,
        };
      }
    }
  }

  return {
    x: snappedX,
    y: snappedY,
    guides: {
      vertical: verticalGuide,
      horizontal: horizontalGuide,
    },
  };
}

/**
 * Compute new visual positions for selected nodes given an alignment / distribution action.
 */
export function computeAlignedVisualPositions(
  items: RectNode[],
  action: AlignAction
): Record<string, { x: number; y: number }> {
  const result: Record<string, { x: number; y: number }> = {};
  if (items.length < 2) return result;

  if (action === 'left') {
    const minX = Math.min(...items.map((i) => i.x));
    for (const i of items) result[i.id] = { x: minX, y: i.y };
  } else if (action === 'right') {
    const maxR = Math.max(...items.map((i) => i.x + i.w));
    for (const i of items) result[i.id] = { x: maxR - i.w, y: i.y };
  } else if (action === 'center-x') {
    const minX = Math.min(...items.map((i) => i.x));
    const maxR = Math.max(...items.map((i) => i.x + i.w));
    const mid = (minX + maxR) / 2;
    for (const i of items) result[i.id] = { x: mid - i.w / 2, y: i.y };
  } else if (action === 'top') {
    const minY = Math.min(...items.map((i) => i.y));
    for (const i of items) result[i.id] = { x: i.x, y: minY };
  } else if (action === 'bottom') {
    const maxB = Math.max(...items.map((i) => i.y + i.h));
    for (const i of items) result[i.id] = { x: i.x, y: maxB - i.h };
  } else if (action === 'center-y') {
    const minY = Math.min(...items.map((i) => i.y));
    const maxB = Math.max(...items.map((i) => i.y + i.h));
    const mid = (minY + maxB) / 2;
    for (const i of items) result[i.id] = { x: i.x, y: mid - i.h / 2 };
  } else if (action === 'distribute-x' && items.length >= 3) {
    const sorted = [...items].sort((a, b) => a.x - b.x);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalW = sorted.reduce((acc, it) => acc + it.w, 0);
    const span = last.x + last.w - first.x;
    const gap = Math.max(24, (span - totalW) / (sorted.length - 1));
    let cursor = first.x;
    for (const it of sorted) {
      result[it.id] = { x: cursor, y: it.y };
      cursor += it.w + gap;
    }
  } else if (action === 'distribute-y' && items.length >= 3) {
    const sorted = [...items].sort((a, b) => a.y - b.y);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalH = sorted.reduce((acc, it) => acc + it.h, 0);
    const span = last.y + last.h - first.y;
    const gap = Math.max(20, (span - totalH) / (sorted.length - 1));
    let cursor = first.y;
    for (const it of sorted) {
      result[it.id] = { x: it.x, y: cursor };
      cursor += it.h + gap;
    }
  }

  return result;
}
