import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Connection,
  Controls,
  Edge,
  MarkerType,
  MiniMap,
  Node,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Crosshair, Eye, EyeOff, LayoutGrid, Maximize2, Search, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { EditorGraphState } from '../../editor/commandHistory';
import { ScenarioEdgeDto, ScenarioNodeDto } from '../../types/studio';
import { applyFlowLayout } from '../../utils/layout';
import { CanvasContextMenu, ContextMenuTarget } from './CanvasContextMenu';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';

const NODE_TYPES = { wiseNode: WiseNodeCard };
const SCALE_X = 1.45;
const SCALE_Y = 1.25;

interface ScenarioCanvasInnerProps {
  scenarioIdKey: string;
  graph: EditorGraphState;
  showOrphans: boolean;
  onToggleOrphans: () => void;
  selectedNodeKey: string | null;
  selectedEdgeId: string | null;
  focusNodeKey: string | null;
  activeAudioPath?: string | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  hasClipboard: boolean;
  onSelectNode: (nodeKey: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario: (fileName: string) => void;
  // Interactive editing callbacks (backed by CommandHistory)
  onConnectNodes: (sourceKey: string, targetKey: string) => void;
  onMoveNodes: (moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>, label?: string) => void;
  onAddNodeAt: (tablekind: number, rawPos: { x: number; y: number }) => void;
  onAddConnectedNode: (
    sourceNode: ScenarioNodeDto,
    tablekind: number,
    edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }
  ) => void;
  onDuplicateNode: (nodeKey: string) => void;
  onCopyNode: (nodeKey: string) => void;
  onPasteAt: (rawPos: { x: number; y: number }) => void;
  onDeleteNode: (nodeKey: string) => void;
  onToggleEdgeEnabled: (edge: ScenarioEdgeDto) => void;
  onDeleteEdge: (edgeId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
}

function edgeColor(tagType: string, tagValue: string, isSelected: boolean): string {
  if (isSelected) return 'var(--primary)';
  if (tagType === 'D' && tagValue.toUpperCase() === 'OVER') return 'var(--err-fg)';
  if (tagType === 'D') return 'var(--primary)';
  if (tagType === 'A' || tagType === 'T') return 'var(--warn-fg)';
  if (tagType === 'S' || tagType === 'C') return 'var(--oxe)';
  return 'var(--muted)';
}

function isEditableInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

const ScenarioCanvasInner: React.FC<ScenarioCanvasInnerProps> = ({
  scenarioIdKey,
  graph,
  showOrphans,
  onToggleOrphans,
  selectedNodeKey,
  selectedEdgeId,
  focusNodeKey,
  activeAudioPath,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  hasClipboard,
  onSelectNode,
  onSelectEdge,
  onPlayVoice,
  onJumpScenario,
  onConnectNodes,
  onMoveNodes,
  onAddNodeAt,
  onAddConnectedNode,
  onDuplicateNode,
  onCopyNode,
  onPasteAt,
  onDeleteNode,
  onToggleEdgeEnabled,
  onDeleteEdge,
  onUndo,
  onRedo,
}) => {
  const { isDark } = useTheme();
  const { fitView, setCenter, zoomTo, screenToFlowPosition } = useReactFlow();

  const [searchOpen, setSearchOpen] = useState(false);
  const [nodeQuery, setNodeQuery] = useState('');
  const [handleDir, setHandleDir] = useState<'lr' | 'tb'>('lr');
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Visual position cache: keeps dagre initial readability without mutating untouched XML coords,
  // while immediately syncing any dragged / Undo / Redo / newly added node positions!
  const visualPosRef = useRef<Record<string, { x: number; y: number }>>({});
  const lastModelCoordsRef = useRef<Record<string, { x: number; y: number }>>({});
  const lastScenarioKeyRef = useRef<string>('');
  const dragStartRef = useRef<Record<string, { modelX: number; modelY: number; flowX: number; flowY: number }>>({});

  const warningsByNode = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const w of graph.warnings) {
      if (w.node_key && w.code !== 'ORPHAN_NODE') {
        map[w.node_key] = [...(map[w.node_key] || []), w.message];
      }
    }
    return map;
  }, [graph.warnings]);

  const missingHolidaySet = useMemo(() => {
    const s = new Set<string>();
    for (const w of graph.warnings) {
      if (w.code === 'MISSING_HOLIDAY_BRANCH' && w.node_key) s.add(w.node_key);
    }
    return s;
  }, [graph.warnings]);

  const branchCountByNode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of graph.edges) {
      if (e.enabled) map[e.source] = (map[e.source] || 0) + 1;
    }
    return map;
  }, [graph.edges]);

  const matchedKeys = useMemo(() => {
    const q = nodeQuery.trim().toLowerCase();
    if (!q) return [];
    return graph.nodes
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
  }, [nodeQuery, graph.nodes, showOrphans]);

  const matchedSet = useMemo(() => new Set(matchedKeys), [matchedKeys]);
  const orphanCount = useMemo(() => graph.nodes.filter((n) => n.is_orphan).length, [graph.nodes]);

  const { computedNodes, computedEdges } = useMemo(() => {
    const visibleNodes = graph.nodes.filter((n) => showOrphans || !n.is_orphan);
    const visibleKeySet = new Set(visibleNodes.map((n) => n.key));
    const isFreshScenario = lastScenarioKeyRef.current !== scenarioIdKey;

    const rawEdges: Edge[] = graph.edges
      .filter((e) => visibleKeySet.has(e.source) && visibleKeySet.has(e.target))
      .map((e) => {
        const isSel = e.id === selectedEdgeId;
        const stroke = edgeColor(e.tag_type, e.tag_value, isSel);
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'smoothstep',
          selected: isSel,
          label: e.label,
          animated: isSel || (e.tag_type === 'A' && (e.tag_value === 'define' || e.tag_value === 'holiday')),
          style: {
            stroke,
            strokeWidth: isSel ? 2.8 : e.tag_type === 'N' ? 1.5 : 1.9,
            opacity: e.enabled ? 0.94 : 0.32,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 15, height: 15 },
          labelStyle: { fontWeight: 700, fontSize: 10.5 },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 6,
        };
      });

    if (isFreshScenario) {
      // Initial tidy Dagre LR placement on first open of a scenario
      const seedNodes: Node<WiseFlowNodeData>[] = graph.nodes.map((n) => ({
        id: n.key,
        type: 'wiseNode',
        position: { x: n.x * SCALE_X, y: n.y * SCALE_Y },
        data: {
          node: n,
          branchCount: 0,
          hasWarning: false,
          onPlayVoice,
          __origPos: { x: n.x, y: n.y },
        },
      }));
      const allEdges: Edge[] = graph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
      }));
      const laidOut = applyFlowLayout(seedNodes, allEdges, 'dagre-lr');
      const nextVis: Record<string, { x: number; y: number }> = {};
      const nextModel: Record<string, { x: number; y: number }> = {};
      for (const ln of laidOut) {
        nextVis[ln.id] = { x: ln.position.x, y: ln.position.y };
      }
      for (const n of graph.nodes) {
        nextModel[n.key] = { x: n.x, y: n.y };
      }
      visualPosRef.current = nextVis;
      lastModelCoordsRef.current = nextModel;
      lastScenarioKeyRef.current = scenarioIdKey;
      setHandleDir('lr');
    } else {
      // Sync newly added nodes or nodes whose model (x, y) changed via MoveNodesCommand / Undo / Redo
      for (const n of graph.nodes) {
        const prevM = lastModelCoordsRef.current[n.key];
        if (!prevM || !visualPosRef.current[n.key]) {
          // Brand new or pasted node -> use its model coords scaled to flow space
          visualPosRef.current[n.key] = { x: n.x * SCALE_X, y: n.y * SCALE_Y };
        } else if (prevM.x !== n.x || prevM.y !== n.y) {
          // Moved via drag, auto-layout, or Undo/Redo -> apply exact delta or target
          visualPosRef.current[n.key] = { x: n.x * SCALE_X, y: n.y * SCALE_Y };
        }
        lastModelCoordsRef.current[n.key] = { x: n.x, y: n.y };
      }
    }

    const srcPos = handleDir === 'lr' ? Position.Right : Position.Bottom;
    const tgtPos = handleDir === 'lr' ? Position.Left : Position.Top;

    const finalNodes: Node<WiseFlowNodeData>[] = visibleNodes.map((n) => {
      const warns = warningsByNode[n.key] || [];
      const vpos = visualPosRef.current[n.key] || { x: n.x * SCALE_X, y: n.y * SCALE_Y };
      return {
        id: n.key,
        type: 'wiseNode',
        position: vpos,
        selected: n.key === selectedNodeKey,
        sourcePosition: srcPos,
        targetPosition: tgtPos,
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

    return { computedNodes: finalNodes, computedEdges: rawEdges };
  }, [
    scenarioIdKey,
    graph,
    showOrphans,
    handleDir,
    warningsByNode,
    branchCountByNode,
    selectedNodeKey,
    selectedEdgeId,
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
    const t = window.setTimeout(() => {
      fitView({ padding: 0.14, duration: 220 });
    }, 90);
    return () => window.clearTimeout(t);
  }, [scenarioIdKey, fitView]);

  useEffect(() => {
    if (!focusNodeKey) return;
    const target = nodes.find((n) => n.id === focusNodeKey);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 260 });
    }
  }, [focusNodeKey, nodes, setCenter]);

  const runAutoLayout = useCallback(
    (mode: 'dagre-lr' | 'dagre-tb') => {
      const seedNodes: Node<WiseFlowNodeData>[] = graph.nodes.map((n) => ({
        id: n.key,
        type: 'wiseNode',
        position: visualPosRef.current[n.key] || { x: n.x * SCALE_X, y: n.y * SCALE_Y },
        data: { node: n, branchCount: 0, hasWarning: false, onPlayVoice, __origPos: { x: n.x, y: n.y } },
      }));
      const allEdges: Edge[] = graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target }));
      const laidOut = applyFlowLayout(seedNodes, allEdges, mode);
      const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      for (const ln of laidOut) {
        const orig = graph.nodes.find((n) => n.key === ln.id);
        if (!orig) continue;
        const toX = Math.round(ln.position.x / SCALE_X);
        const toY = Math.round(ln.position.y / SCALE_Y);
        visualPosRef.current[ln.id] = { x: toX * SCALE_X, y: toY * SCALE_Y };
        moves.push({ key: ln.id, from: { x: orig.x, y: orig.y }, to: { x: toX, y: toY } });
      }
      setHandleDir(mode === 'dagre-lr' ? 'lr' : 'tb');
      if (moves.length > 0) {
        onMoveNodes(moves, mode === 'dagre-lr' ? '자동 정렬 (좌→우)' : '자동 정렬 (위→아래)');
      }
      window.requestAnimationFrame(() => fitView({ padding: 0.14, duration: 240 }));
    },
    [graph.nodes, graph.edges, onMoveNodes, onPlayVoice, fitView]
  );

  // Global Editor Keyboard Shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z, Ctrl+C/V/D, Delete, Ctrl+K, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 20);
        return;
      }

      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (searchOpen) {
          setSearchOpen(false);
          setNodeQuery('');
          return;
        }
        if (selectedNodeKey) onSelectNode(null);
        if (selectedEdgeId) onSelectEdge(null);
        return;
      }

      // Never hijack typing inside text inputs / textareas
      if (isEditableInput(e.target)) return;

      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        onUndo();
        return;
      }
      if ((mod && key === 'y') || (mod && e.shiftKey && key === 'z')) {
        e.preventDefault();
        onRedo();
        return;
      }
      if (mod && key === 'c' && selectedNodeKey) {
        e.preventDefault();
        onCopyNode(selectedNodeKey);
        return;
      }
      if (mod && key === 'v' && hasClipboard) {
        e.preventDefault();
        const centerFlow = screenToFlowPosition({ x: window.innerWidth * 0.52, y: window.innerHeight * 0.48 });
        onPasteAt({ x: Math.round(centerFlow.x / SCALE_X), y: Math.round(centerFlow.y / SCALE_Y) });
        return;
      }
      if (mod && key === 'd' && selectedNodeKey) {
        e.preventDefault();
        onDuplicateNode(selectedNodeKey);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEdgeId) {
          e.preventDefault();
          onDeleteEdge(selectedEdgeId);
        } else if (selectedNodeKey) {
          e.preventDefault();
          onDeleteNode(selectedNodeKey);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    contextMenu,
    searchOpen,
    selectedNodeKey,
    selectedEdgeId,
    hasClipboard,
    onSelectNode,
    onSelectEdge,
    onUndo,
    onRedo,
    onCopyNode,
    onPasteAt,
    onDuplicateNode,
    onDeleteNode,
    onDeleteEdge,
    screenToFlowPosition,
  ]);

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (conn.source && conn.target) {
        onConnectNodes(conn.source, conn.target);
      }
    },
    [onConnectNodes]
  );

  const handleNodeDragStart = useCallback(
    (_evt: unknown, draggedNode: Node) => {
      const m = graph.nodes.find((n) => n.key === draggedNode.id);
      if (!m) return;
      dragStartRef.current[draggedNode.id] = {
        modelX: m.x,
        modelY: m.y,
        flowX: draggedNode.position.x,
        flowY: draggedNode.position.y,
      };
    },
    [graph.nodes]
  );

  const handleNodeDragStop = useCallback(
    (_evt: unknown, draggedNode: Node) => {
      const start = dragStartRef.current[draggedNode.id];
      delete dragStartRef.current[draggedNode.id];
      if (!start) return;
      const dx = draggedNode.position.x - start.flowX;
      const dy = draggedNode.position.y - start.flowY;
      if (Math.hypot(dx, dy) < 3) return;
      const toModelX = Math.round(draggedNode.position.x / SCALE_X);
      const toModelY = Math.round(draggedNode.position.y / SCALE_Y);
      visualPosRef.current[draggedNode.id] = { x: toModelX * SCALE_X, y: toModelY * SCALE_Y };
      onMoveNodes([
        {
          key: draggedNode.id,
          from: { x: start.modelX, y: start.modelY },
          to: { x: toModelX, y: toModelY },
        },
      ]);
    },
    [onMoveNodes]
  );

  const jumpToKey = (k: string) => {
    onSelectEdge(null);
    onSelectNode(k);
    const target = nodes.find((n) => n.id === k);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 240 });
    }
  };

  return (
    <div
      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={(_e, node) => {
          setContextMenu(null);
          onSelectEdge(null);
          onSelectNode(node.id);
        }}
        onEdgeClick={(_e, edge) => {
          setContextMenu(null);
          onSelectNode(null);
          onSelectEdge(edge.id);
        }}
        onPaneClick={() => {
          setContextMenu(null);
          onSelectNode(null);
          onSelectEdge(null);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          const fp = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          setContextMenu({
            kind: 'pane',
            clientX: e.clientX,
            clientY: e.clientY,
            flowPos: { x: Math.round(fp.x / SCALE_X), y: Math.round(fp.y / SCALE_Y) },
          });
        }}
        onNodeContextMenu={(e, rfNode) => {
          e.preventDefault();
          const n = graph.nodes.find((item) => item.key === rfNode.id);
          if (!n) return;
          // Progressive disclosure: show ONLY context menu without flashing Inspector open prematurely
          setContextMenu({ kind: 'node', clientX: e.clientX, clientY: e.clientY, node: n });
        }}
        onEdgeContextMenu={(e, rfEdge) => {
          e.preventDefault();
          const ed = graph.edges.find((item) => item.id === rfEdge.id);
          if (!ed) return;
          setContextMenu({ kind: 'edge', clientX: e.clientX, clientY: e.clientY, edge: ed });
        }}
        nodesConnectable={true}
        nodesDraggable={true}
        elementsSelectable={true}
        deleteKeyCode={null}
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
          style={{ width: 146, height: 96 }}
          nodeColor={(n) => {
            const d = n.data as unknown as WiseFlowNodeData | undefined;
            if (d?.node?.is_orphan) return isDark ? '#64748b' : '#94a3b8';
            if (d?.hasWarning) return isDark ? '#fcd34d' : '#d97706';
            return isDark ? '#7265ff' : '#5b4ef5';
          }}
        />
      </ReactFlow>

      {/* Progressive Disclosure: Unified Top-Left Floating Canvas Pill (never collides with Controls/MiniMap/Inspector) */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: 12,
          zIndex: 15,
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
          maxWidth: 'calc(100% - 24px)',
        }}
      >
        {!searchOpen ? (
          <button
            type="button"
            className="studio-btn is-sm"
            style={{ background: 'var(--surface)', boxShadow: 'var(--shadow-card)', height: 30 }}
            onClick={() => {
              setSearchOpen(true);
              window.setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
            title="노드 검색 (Ctrl+K)"
          >
            <Search size={12} />
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
              Ctrl+K
            </span>
          </button>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 8px',
              height: 30,
              borderRadius: 8,
              background: 'var(--surface)',
              border: '1px solid var(--primary)',
              boxShadow: 'var(--shadow-hover)',
            }}
          >
            <Search size={12} style={{ color: 'var(--primary)' }} />
            <input
              ref={searchInputRef}
              type="text"
              value={nodeQuery}
              onChange={(e) => setNodeQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matchedKeys.length > 0) jumpToKey(matchedKeys[0]);
                else if (e.key === 'Escape') {
                  setNodeQuery('');
                  setSearchOpen(false);
                }
              }}
              placeholder="노드·멘트·#ID"
              style={{
                width: 138,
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
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setNodeQuery('');
                setSearchOpen(false);
              }}
              style={{ border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', display: 'flex' }}
            >
              <X size={12} />
            </button>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            padding: '2px 4px',
            height: 30,
            borderRadius: 8,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          <button
            type="button"
            className="studio-btn is-sm"
            style={{ border: 'none', background: 'transparent', height: 24, padding: '0 7px', fontSize: 11.5 }}
            onClick={() => runAutoLayout('dagre-lr')}
            title="좌→우 자동 정렬"
          >
            <LayoutGrid size={12} />
            좌→우
          </button>
          <button
            type="button"
            className="studio-btn is-sm"
            style={{ border: 'none', background: 'transparent', height: 24, padding: '0 7px', fontSize: 11.5 }}
            onClick={() => runAutoLayout('dagre-tb')}
            title="위→아래 자동 정렬"
          >
            위→아래
          </button>
          <div style={{ width: 1, height: 14, background: 'var(--border)' }} />
          <button
            type="button"
            className="studio-btn is-sm"
            style={{ border: 'none', background: 'transparent', height: 24, padding: '0 6px' }}
            onClick={() => fitView({ padding: 0.14, duration: 220 })}
            title="전체 맞춤"
          >
            <Crosshair size={12} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm mono"
            style={{ border: 'none', background: 'transparent', height: 24, padding: '0 6px' }}
            onClick={() => zoomTo(0.95, { duration: 220 })}
            title="100%"
          >
            <Maximize2 size={11} />
          </button>
          {orphanCount > 0 && (
            <>
              <div style={{ width: 1, height: 14, background: 'var(--border)' }} />
              <button
                type="button"
                className="studio-btn is-sm mono"
                style={{
                  border: 'none',
                  background: 'transparent',
                  height: 24,
                  padding: '0 7px',
                  fontSize: 11,
                  color: showOrphans ? 'var(--text)' : 'var(--muted)',
                }}
                onClick={onToggleOrphans}
                title="고아 노드 표시 토글"
              >
                {showOrphans ? <Eye size={12} /> : <EyeOff size={12} />}
                고아 {orphanCount}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Dedicated In-Canvas Right-Click Context Menu */}
      {contextMenu && (
        <CanvasContextMenu
          target={contextMenu}
          canUndo={canUndo}
          canRedo={canRedo}
          undoLabel={undoLabel}
          redoLabel={redoLabel}
          hasClipboard={hasClipboard}
          missingHolidayOnNode={contextMenu.kind === 'node' && missingHolidaySet.has(contextMenu.node.key)}
          onClose={() => setContextMenu(null)}
          onAddNodeAt={onAddNodeAt}
          onAddConnectedNode={onAddConnectedNode}
          onInspectNode={(k) => {
            onSelectEdge(null);
            onSelectNode(k);
          }}
          onDuplicateNode={onDuplicateNode}
          onCopyNode={onCopyNode}
          onPasteAt={onPasteAt}
          onDeleteNode={onDeleteNode}
          onInspectEdge={(id) => {
            onSelectNode(null);
            onSelectEdge(id);
          }}
          onToggleEdgeEnabled={onToggleEdgeEnabled}
          onDeleteEdge={onDeleteEdge}
          onUndo={onUndo}
          onRedo={onRedo}
          onAutoLayout={runAutoLayout}
          onFitView={() => fitView({ padding: 0.14, duration: 220 })}
        />
      )}
    </div>
  );
};

export const ScenarioCanvas: React.FC<ScenarioCanvasInnerProps> = (props) => (
  <ReactFlowProvider>
    <ScenarioCanvasInner {...props} />
  </ReactFlowProvider>
);
