import dagre from '@dagrejs/dagre';
import { Edge, Node, Position } from '@xyflow/react';

export type LayoutMode = 'original' | 'dagre-lr' | 'dagre-tb';

const NODE_WIDTH = 248;
const NODE_HEIGHT = 112;

export function applyFlowLayout<T extends Record<string, unknown>>(
  nodes: Node<T>[],
  edges: Edge[],
  mode: LayoutMode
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

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  const isLR = mode === 'dagre-lr';
  g.setGraph({
    rankdir: isLR ? 'LR' : 'TB',
    nodesep: isLR ? 48 : 56,
    ranksep: isLR ? 110 : 88,
    marginx: 32,
    marginy: 32,
  });

  nodes.forEach((node) => {
    g.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  });
  edges.forEach((edge) => {
    if (edge.source !== edge.target) {
      g.setEdge(edge.source, edge.target);
    }
  });

  dagre.layout(g);

  return nodes.map((node) => {
    const pos = g.node(node.id);
    return {
      ...node,
      sourcePosition: isLR ? Position.Right : Position.Bottom,
      targetPosition: isLR ? Position.Left : Position.Top,
      position: {
        x: pos ? pos.x - NODE_WIDTH / 2 : node.position.x,
        y: pos ? pos.y - NODE_HEIGHT / 2 : node.position.y,
      },
    };
  });
}
