import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { Crosshair, Eye, EyeOff, Maximize2, Search, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { ScenarioDetailDto } from '../../types/studio';
import { applyFlowLayout, LayoutMode } from '../../utils/layout';
import { SegmentedTabs } from '../SegmentedTabs';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';

const NODE_TYPES = { wiseNode: WiseNodeCard };

interface ScenarioCanvasInnerProps {
  scenario: ScenarioDetailDto;
  layoutMode: LayoutMode;
  onChangeLayoutMode: (m: LayoutMode) => void;
  showOrphans: boolean;
  onToggleOrphans: () => void;
  selectedNodeKey: string | null;
  focusNodeKey: string | null;
  activeAudioPath?: string | null;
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
  onChangeLayoutMode,
  showOrphans,
  onToggleOrphans,
  selectedNodeKey,
  focusNodeKey,
  activeAudioPath,
  onSelectNode,
  onPlayVoice,
  onJumpScenario,
}) => {
  const { isDark } = useTheme();
  const { fitView, setCenter, zoomTo } = useReactFlow();
  const [nodeQuery, setNodeQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape' && selectedNodeKey) {
        onSelectNode(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedNodeKey, onSelectNode]);

  const warningsByNode = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const w of scenario.warnings) {
      if (w.node_key && w.code !== 'ORPHAN_NODE') {
        map[w.node_key] = [...(map[w.node_key] || []), w.message];
      }
    }
    return map;
  }, [scenario.warnings]);

  const branchCountByNode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of scenario.edges) {
      if (e.enabled) map[e.source] = (map[e.source] || 0) + 1;
    }
    return map;
  }, [scenario.edges]);

  const matchedKeys = useMemo(() => {
    const q = nodeQuery.trim().toLowerCase();
    if (!q) return [];
    return scenario.nodes
      .filter((n) => {
        if (!showOrphans && n.is_orphan) return false;
        if (n.key.toLowerCase() === q || `#${n.key}`.toLowerCase() === q) return true;
        if (n.kind_label.toLowerCase().includes(q) || n.memo.toLowerCase().includes(q)) return true;
        if (n.link_scenario?.toLowerCase().includes(q)) return true;
        if (n.transfer_info?.dn?.toLowerCase().includes(q) || n.transfer_info?.pop_data?.toLowerCase().includes(q))
          return true;
        return n.voices.some(
          (v) => v.file_path.toLowerCase().includes(q) || (v.script_text || '').toLowerCase().includes(q)
        );
      })
      .map((n) => n.key);
  }, [nodeQuery, scenario.nodes, showOrphans]);

  const matchedSet = useMemo(() => new Set(matchedKeys), [matchedKeys]);

  const { computedNodes, computedEdges } = useMemo(() => {
    const visibleNodes = scenario.nodes.filter((n) => showOrphans || !n.is_orphan);
    const visibleKeySet = new Set(visibleNodes.map((n) => n.key));

    const rawNodes: Node<WiseFlowNodeData>[] = visibleNodes.map((n) => {
      const warns = warningsByNode[n.key] || [];
      return {
        id: n.key,
        type: 'wiseNode',
        position: { x: n.x * 1.5, y: n.y * 1.3 },
        selected: n.key === selectedNodeKey,
        data: {
          node: n,
          branchCount: branchCountByNode[n.key] || 0,
          hasWarning: warns.length > 0,
          warningMsg: warns.join('\n'),
          isHighlighted: n.key === focusNodeKey || matchedSet.has(n.key),
          activeAudioPath,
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
            opacity: e.enabled ? 0.92 : 0.35,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 15, height: 15 },
          labelStyle: { fontWeight: 700, fontSize: 10.5 },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 6,
        };
      });

    const laidOut = applyFlowLayout(rawNodes, rawEdges, layoutMode);
    return { computedNodes: laidOut, computedEdges: rawEdges };
  }, [
    scenario,
    layoutMode,
    showOrphans,
    warningsByNode,
    branchCountByNode,
    selectedNodeKey,
    focusNodeKey,
    matchedSet,
    activeAudioPath,
    onPlayVoice,
    onJumpScenario,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setNodes(computedNodes);
    setEdges(computedEdges);
  }, [computedNodes, computedEdges, setNodes, setEdges]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      fitView({ padding: 0.14, duration: 220 });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scenario.file_name, layoutMode, showOrphans, fitView]);

  useEffect(() => {
    if (!focusNodeKey) return;
    const target = nodes.find((n) => n.id === focusNodeKey);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 280 });
    }
  }, [focusNodeKey, nodes, setCenter]);

  const jumpToKey = (k: string) => {
    onSelectNode(k);
    const target = nodes.find((n) => n.id === k);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 260 });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {/* Dedicated non-overlapping Canvas Toolbar */}
      <div className="studio-toolbar" style={{ padding: '6px 12px', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <SegmentedTabs
            value={layoutMode}
            onChange={onChangeLayoutMode}
            tone="oxe"
            items={[
              { value: 'original', label: '원본 배치' },
              { value: 'dagre-lr', label: '좌→우' },
              { value: 'dagre-tb', label: '위→아래' },
            ]}
          />
          {scenario.stats.orphan_count > 0 && (
            <button type="button" className="studio-btn is-sm" onClick={onToggleOrphans}>
              {showOrphans ? <Eye size={13} /> : <EyeOff size={13} />}
              고아 {scenario.stats.orphan_count}
            </button>
          )}
          <button
            type="button"
            className="studio-btn is-sm"
            onClick={() => fitView({ padding: 0.14, duration: 220 })}
            title="전체 맞춤"
          >
            <Crosshair size={12} />
            맞춤
          </button>
          <button
            type="button"
            className="studio-btn is-sm mono"
            onClick={() => zoomTo(0.95, { duration: 220 })}
            title="1:1 확대"
          >
            <Maximize2 size={12} />
            100%
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              height: 30,
              borderRadius: 8,
              background: 'var(--input-bg)',
              border: '1px solid var(--border)',
            }}
          >
            <Search size={12} style={{ color: 'var(--muted)' }} />
            <input
              ref={searchInputRef}
              type="text"
              value={nodeQuery}
              onChange={(e) => setNodeQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matchedKeys.length > 0) jumpToKey(matchedKeys[0]);
                else if (e.key === 'Escape') {
                  setNodeQuery('');
                  searchInputRef.current?.blur();
                }
              }}
              placeholder="노드·멘트·#ID (Ctrl+K)"
              style={{
                width: 155,
                border: 'none',
                background: 'transparent',
                color: 'var(--text)',
                fontSize: 12,
                outline: 'none',
              }}
            />
            {nodeQuery && (
              <>
                <span className="pill pill-chip mono" style={{ fontSize: 10, padding: '1px 5px' }}>
                  {matchedKeys.length}
                </span>
                {matchedKeys.slice(0, 3).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="studio-btn is-sm mono"
                    style={{ height: 20, padding: '0 5px', fontSize: 10 }}
                    onClick={() => jumpToKey(k)}
                  >
                    #{k}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setNodeQuery('')}
                  style={{ border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', display: 'flex' }}
                >
                  <X size={12} />
                </button>
              </>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10.5, fontWeight: 600, color: 'var(--muted)' }}>
            {[
              { label: '음성', color: 'var(--primary)' },
              { label: '요일/시간', color: 'var(--warn-fg)' },
              { label: '콜전환', color: 'var(--err-fg)' },
              { label: '서버', color: 'var(--oxe)' },
            ].map((it) => (
              <span key={it.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}>
                <span style={{ width: 7, height: 7, borderRadius: 999, background: it.color }} />
                {it.label}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Pure React Flow Viewport */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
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
          minZoom={0.12}
          maxZoom={2.2}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} color="var(--border)" />
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            bgColor={isDark ? '#141726' : '#ffffff'}
            maskColor={isDark ? 'rgba(9, 12, 22, 0.72)' : 'rgba(243, 244, 250, 0.72)'}
            style={{ width: 152, height: 104 }}
            nodeColor={(n) => {
              const d = n.data as unknown as WiseFlowNodeData | undefined;
              if (d?.node?.is_orphan) return isDark ? '#64748b' : '#94a3b8';
              if (d?.hasWarning) return isDark ? '#fcd34d' : '#d97706';
              return isDark ? '#7265ff' : '#5b4ef5';
            }}
          />
        </ReactFlow>
      </div>
    </div>
  );
};

export const ScenarioCanvas: React.FC<ScenarioCanvasInnerProps> = (props) => (
  <ReactFlowProvider>
    <ScenarioCanvasInner {...props} />
  </ReactFlowProvider>
);
