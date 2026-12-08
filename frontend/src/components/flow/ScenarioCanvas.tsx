import React, { useEffect, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Edge,
  MarkerType,
  MiniMap,
  Node,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ScenarioDetailDto } from '../../types/studio';
import { applyFlowLayout, LayoutMode } from '../../utils/layout';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';

const NODE_TYPES = { wiseNode: WiseNodeCard };

interface ScenarioCanvasInnerProps {
  scenario: ScenarioDetailDto;
  layoutMode: LayoutMode;
  showOrphans: boolean;
  selectedNodeKey: string | null;
  focusNodeKey: string | null;
  onSelectNode: (nodeKey: string | null) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario: (fileName: string) => void;
}

function edgeColor(tagType: string, tagValue: string): string {
  if (tagType === 'D' && tagValue.toUpperCase() === 'OVER') return 'var(--err-fg)';
  if (tagType === 'D') return 'var(--primary)';
  if (tagType === 'A' || tagType === 'T') return 'var(--warn-fg)';
  if (tagType === 'S' || tagType === 'C') return 'var(--oxe)';
  return 'var(--muted)';
}

const ScenarioCanvasInner: React.FC<ScenarioCanvasInnerProps> = ({
  scenario,
  layoutMode,
  showOrphans,
  selectedNodeKey,
  focusNodeKey,
  onSelectNode,
  onPlayVoice,
  onJumpScenario,
}) => {
  const { fitView, setCenter } = useReactFlow();

  const warningsByNode = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const w of scenario.warnings) {
      if (w.node_key && w.code !== 'ORPHAN_NODE') {
        map[w.node_key] = [...(map[w.node_key] || []), w.message];
      }
    }
    return map;
  }, [scenario.warnings]);

  const { computedNodes, computedEdges } = useMemo(() => {
    const visibleNodes = scenario.nodes.filter((n) => showOrphans || !n.is_orphan);
    const visibleKeySet = new Set(visibleNodes.map((n) => n.key));

    const rawNodes: Node<WiseFlowNodeData>[] = visibleNodes.map((n) => {
      const warns = warningsByNode[n.key] || [];
      return {
        id: n.key,
        type: 'wiseNode',
        position: { x: n.x * 1.45, y: n.y * 1.25 },
        selected: n.key === selectedNodeKey,
        data: {
          node: n,
          hasWarning: warns.length > 0,
          warningMsg: warns.join('\n'),
          isHighlighted: n.key === focusNodeKey,
          onPlayVoice,
          onJumpScenario,
          __origPos: { x: n.x, y: n.y },
        },
      };
    });

    const rawEdges: Edge[] = scenario.edges
      .filter((e) => visibleKeySet.has(e.source) && visibleKeySet.has(e.target))
      .map((e) => {
        const stroke = edgeColor(e.tag_type, e.tag_value);
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'smoothstep',
          label: e.label,
          animated: e.tag_type === 'A' && (e.tag_value === 'define' || e.tag_value === 'holiday'),
          style: {
            stroke,
            strokeWidth: e.tag_type === 'N' ? 1.5 : 1.9,
            opacity: e.enabled ? 0.9 : 0.35,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 15, height: 15 },
          labelStyle: { fontWeight: 700, fontSize: 10.5 },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 6,
        };
      });

    const laidOut = applyFlowLayout(rawNodes, rawEdges, layoutMode);
    return { computedNodes: laidOut, computedEdges: rawEdges };
  }, [scenario, layoutMode, showOrphans, warningsByNode, selectedNodeKey, focusNodeKey, onPlayVoice, onJumpScenario]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setNodes(computedNodes);
    setEdges(computedEdges);
    const raf = window.requestAnimationFrame(() => {
      fitView({ padding: 0.14, duration: 220 });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [computedNodes, computedEdges, setNodes, setEdges, fitView]);

  useEffect(() => {
    if (!focusNodeKey) return;
    const target = nodes.find((n) => n.id === focusNodeKey);
    if (target) {
      setCenter(target.position.x + 122, target.position.y + 56, { zoom: 1.05, duration: 280 });
    }
  }, [focusNodeKey, nodes, setCenter]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onNodeClick={(_e, node) => onSelectNode(node.id)}
      onPaneClick={() => onSelectNode(null)}
      nodesConnectable={false}
      elementsSelectable={true}
      fitView
      minZoom={0.15}
      maxZoom={2.2}
      proOptions={{ hideAttribution: true }}
    >
      <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} color="var(--border)" />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeColor={(n) => {
          const d = n.data as unknown as WiseFlowNodeData | undefined;
          if (d?.node?.is_orphan) return 'var(--muted)';
          if (d?.hasWarning) return 'var(--warn-fg)';
          return 'var(--primary)';
        }}
      />
    </ReactFlow>
  );
};

export const ScenarioCanvas: React.FC<ScenarioCanvasInnerProps> = (props) => (
  <ReactFlowProvider>
    <ScenarioCanvasInner {...props} />
  </ReactFlowProvider>
);
