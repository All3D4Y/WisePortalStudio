import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Background,
  BackgroundVariant,
  Connection,
  Edge,
  MarkerType,
  Node,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
  Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Maximize,
  MoveHorizontal,
  MoveVertical,
  Redo2,
  Save,
  Sparkles,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  AddEdgeCommand,
  AddNodeCommand,
  buildClonedBatch,
  DeleteEdgesCommand,
  DeleteNodesCommand,
  InsertNodesBatchCommand,
  MoveNodesCommand,
  UpdateEdgeCommand,
  UpdateNodeCommand,
  useScenarioEditor,
} from '../../editor/commandHistory';
import { allocateNextNodeKey, createDefaultNode, createSmartEdge } from '../../editor/nodeFactory';
import {
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioNodeDto,
  ScenarioPresetDto,
} from '../../types/studio';
import { applyFlowLayout } from '../../utils/layout';
import { CanvasContextMenu, ContextMenuTarget } from './CanvasContextMenu';
import { EdgeInspector } from './EdgeInspector';
import { EditorMasterPickers, NodeInspector } from './NodeInspector';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';
import { WISE_EDGE_TYPES } from './WiseSmoothStepEdge';

const NODE_TYPES = { wiseNode: WiseNodeCard };
const SCALE_X = 1.45;
const SCALE_Y = 1.25;
const PRESET_CATEGORIES = ['운영시간', '메뉴', '라우팅', '콜백', '사용자 정의'];

interface PresetVisualEditorModalProps {
  preset: ScenarioPresetDto | null; // null = create brand-new custom preset
  siteCode: number;
  masters: EditorMasterPickers;
  dnisList: string[];
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onSaved: (saved: ScenarioPresetDto) => void;
  onClose: () => void;
}

function buildSyntheticDetail(preset: ScenarioPresetDto | null): ScenarioDetailDto {
  return {
    site_code: 0,
    scenario_code: preset?.id || 0,
    file_name: preset ? `preset-${preset.id}` : 'preset-new',
    encoding: 'utf-8',
    scenario_flow: '0',
    start_key: null,
    from_cache: true,
    xml_size: 0,
    vxml_size: 0,
    vxml_error: null,
    stats: {
      node_count: preset?.nodes?.length || 0,
      edge_count: preset?.edges?.length || 0,
      orphan_count: 0,
      warning_count: 0,
      unique_voice_count: 0,
      linked_scenarios: [],
      tablekind_counts: {},
    },
    nodes: preset ? JSON.parse(JSON.stringify(preset.nodes)) : [],
    edges: preset ? JSON.parse(JSON.stringify(preset.edges)) : [],
    warnings: [],
    start_err_defaults: {},
    compiled_forms: {},
    golden: null,
    raw_xml: '',
    compiled_vxml: '',
    reference_vxml: null,
    groups: [],
  };
}

function edgeColor(tagType: string, tagValue: string, isSelected: boolean): string {
  if (isSelected) return 'var(--primary)';
  if (tagType === 'D' && tagValue.toUpperCase() === 'OVER') return 'var(--err-fg)';
  if (tagType === 'D') return 'var(--primary)';
  if (tagType === 'A' || tagType === 'T') return 'var(--warn-fg)';
  if (tagType === 'S' || tagType === 'C') return 'var(--oxe)';
  return 'var(--muted)';
}

const PresetVisualEditorInner: React.FC<PresetVisualEditorModalProps> = ({
  preset,
  siteCode,
  masters,
  dnisList,
  onPlayVoice,
  onSaved,
  onClose,
}) => {
  const { fitView, zoomIn, zoomOut, zoomTo, getViewport, setViewport, screenToFlowPosition } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();

  const syntheticDetail = useMemo(() => buildSyntheticDetail(preset), [preset]);
  const editor = useScenarioEditor(syntheticDetail, preset?.id ?? -1);
  const graph = editor.graph;

  const [name, setName] = useState(preset?.name || '');
  const [category, setCategory] = useState(preset?.category || '사용자 정의');
  const [description, setDescription] = useState(preset?.description || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [handleDir, setHandleDir] = useState<'lr' | 'tb'>('lr');
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);

  const rightDownPosRef = useRef<{ x: number; y: number; viewport: Viewport } | null>(null);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef<Record<string, { modelX: number; modelY: number; flowX: number; flowY: number }>>({});

  const edgeMetaById = useMemo(() => {
    const m = new Map<string, ScenarioEdgeDto>();
    for (const e of graph?.edges || []) m.set(e.id, e);
    return m;
  }, [graph?.edges]);

  const branchCountByNode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of graph?.edges || []) {
      if (e.enabled) map[e.source] = (map[e.source] || 0) + 1;
    }
    return map;
  }, [graph?.edges]);

  const { computedNodes, computedEdges } = useMemo(() => {
    if (!graph) return { computedNodes: [] as Node[], computedEdges: [] as Edge[] };
    const srcPos = handleDir === 'lr' ? Position.Right : Position.Bottom;
    const tgtPos = handleDir === 'lr' ? Position.Left : Position.Top;

    const rfNodes: Node[] = graph.nodes.map((n) => ({
      id: n.key,
      type: 'wiseNode',
      position: { x: Math.round(n.x * SCALE_X), y: Math.round(n.y * SCALE_Y) },
      selected: n.key === selectedNodeKey,
      sourcePosition: srcPos,
      targetPosition: tgtPos,
      data: {
        node: n,
        branchCount: branchCountByNode[n.key] || 0,
        hasWarning: false,
        onPlayVoice,
        __origPos: { x: n.x, y: n.y },
      } as WiseFlowNodeData,
    }));

    const rfEdges: Edge[] = graph.edges.map((e) => {
      const isSel = e.id === selectedEdgeId;
      const stroke = edgeColor(e.tag_type, e.tag_value, isSel);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'smoothstep',
        selected: isSel,
        zIndex: isSel ? 100 : 1,
        label: e.label,
        animated: isSel,
        style: { stroke, strokeWidth: isSel ? 3 : 1.8, opacity: e.enabled ? 0.94 : 0.35 },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: isSel ? 17 : 15, height: isSel ? 17 : 15 },
        labelShowBg: true,
        labelStyle: isSel ? { fontWeight: 800, fontSize: 12, fill: '#ffffff' } : { fontWeight: 700, fontSize: 10.5 },
        labelBgStyle: isSel
          ? { fill: 'var(--primary)', fillOpacity: 1, stroke: 'var(--surface)', strokeWidth: 2 }
          : undefined,
        labelBgPadding: isSel ? ([10, 5] as [number, number]) : ([6, 3] as [number, number]),
        labelBgBorderRadius: isSel ? 8 : 6,
      };
    });

    return { computedNodes: rfNodes, computedEdges: rfEdges };
  }, [graph, handleDir, selectedNodeKey, selectedEdgeId, branchCountByNode, onPlayVoice]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    if (isDraggingRef.current) return;
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return computedNodes.map((n) => {
        const old = prevById.get(n.id);
        return old?.measured ? { ...n, measured: old.measured } : n;
      });
    });
    setEdges(computedEdges);
  }, [computedNodes, computedEdges, setNodes, setEdges]);

  useEffect(() => {
    const ids = nodes.map((n) => n.id);
    if (ids.length === 0) return;
    const raf = window.requestAnimationFrame(() => updateNodeInternals(ids));
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleDir, nodes.length, updateNodeInternals]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if ((graph?.nodes.length || 0) > 0) fitView({ padding: 0.2, duration: 200 });
    }, 80);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.id]);

  // Actions inside popup
  const handleAddNodeAt = useCallback(
    (tablekind: number, rawPos: { x: number; y: number }) => {
      if (!graph) return;
      const nextKey = allocateNextNodeKey(graph.nodes);
      const node = createDefaultNode(tablekind, nextKey, rawPos);
      editor.execute(new AddNodeCommand(node));
      setSelectedEdgeId(null);
      setSelectedNodeKey(nextKey);
    },
    [graph, editor]
  );

  const handleAddConnectedNode = useCallback(
    (sourceNode: ScenarioNodeDto, tablekind: number, edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }) => {
      if (!graph) return;
      const nextKey = allocateNextNodeKey(graph.nodes);
      const sibCnt = graph.edges.filter((e) => e.source === sourceNode.key).length;
      const newNode = createDefaultNode(tablekind, nextKey, {
        x: sourceNode.x + 220,
        y: sourceNode.y + sibCnt * 95,
      });
      const newEdge = createSmartEdge(sourceNode, newNode, graph.edges, edgeOverride);
      editor.execute(new AddNodeCommand(newNode, newEdge));
      setSelectedEdgeId(null);
      setSelectedNodeKey(nextKey);
    },
    [graph, editor]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!graph || !conn.source || !conn.target || conn.source === conn.target) return;
      const src = graph.nodes.find((n) => n.key === conn.source);
      const dst = graph.nodes.find((n) => n.key === conn.target);
      if (!src || !dst) return;
      const edge = createSmartEdge(src, dst, graph.edges);
      editor.execute(new AddEdgeCommand(edge));
      setSelectedNodeKey(null);
      setSelectedEdgeId(edge.id);
    },
    [graph, editor]
  );

  const handleDuplicateNodes = useCallback(
    (keys: string[]) => {
      if (!graph) return;
      const picked = graph.nodes.filter((n) => keys.includes(n.key));
      if (picked.length === 0) return;
      const pSet = new Set(picked.map((n) => n.key));
      const internal = graph.edges.filter((e) => pSet.has(e.source) && pSet.has(e.target));
      const batch = buildClonedBatch(picked, internal, graph.nodes, graph.edges, { mode: 'offset', dx: 190, dy: 80 });
      if (batch.nodes.length === 0) return;
      editor.execute(new InsertNodesBatchCommand(batch.nodes, batch.edges, '노드 복제'));
      setSelectedEdgeId(null);
      setSelectedNodeKey(batch.nodes[0].key);
    },
    [graph, editor]
  );

  const handleDeleteNodes = useCallback(
    (keys: string[]) => {
      if (keys.length === 0) return;
      editor.execute(new DeleteNodesCommand(keys));
      if (selectedNodeKey && keys.includes(selectedNodeKey)) setSelectedNodeKey(null);
    },
    [editor, selectedNodeKey]
  );

  const handlePasteAt = useCallback(
    (rawPos: { x: number; y: number }) => {
      if (!graph || !editor.clipboard) return;
      const batch = buildClonedBatch(editor.clipboard.nodes, editor.clipboard.edges, graph.nodes, graph.edges, {
        mode: 'anchor',
        x: rawPos.x,
        y: rawPos.y,
      });
      if (batch.nodes.length === 0) return;
      editor.execute(new InsertNodesBatchCommand(batch.nodes, batch.edges, '노드 붙여넣기'));
      setSelectedEdgeId(null);
      setSelectedNodeKey(batch.nodes[0].key);
    },
    [graph, editor]
  );

  const runAutoLayout = (mode: 'dagre-lr' | 'dagre-tb') => {
    if (!graph || graph.nodes.length === 0) return;
    const laidOut = applyFlowLayout(nodes, edges, mode, edgeMetaById);
    const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
    for (const ln of laidOut) {
      const orig = graph.nodes.find((n) => n.key === ln.id);
      if (!orig) continue;
      moves.push({
        key: ln.id,
        from: { x: orig.x, y: orig.y },
        to: { x: Math.round(ln.position.x / SCALE_X), y: Math.round(ln.position.y / SCALE_Y) },
      });
    }
    setHandleDir(mode === 'dagre-lr' ? 'lr' : 'tb');
    if (moves.length > 0) editor.execute(new MoveNodesCommand(moves, '프리셋 자동 정렬'));
    window.requestAnimationFrame(() => fitView({ padding: 0.2, duration: 220 }));
  };

  const handleSave = async () => {
    if (!graph) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('프리셋 이름을 입력하세요.');
      return;
    }
    if (graph.nodes.length === 0) {
      setError('최소 1개 이상의 노드를 추가하세요. (캔버스 빈 공간 우클릭)');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const minX = Math.min(...graph.nodes.map((n) => n.x));
      const minY = Math.min(...graph.nodes.map((n) => n.y));
      const normalizedNodes = graph.nodes.map((n) => ({
        ...JSON.parse(JSON.stringify(n)),
        x: Math.round(n.x - minX),
        y: Math.round(n.y - minY),
        raw_xml: '',
      }));
      const cleanEdges = graph.edges.map((e) => ({ ...JSON.parse(JSON.stringify(e)), points: [] }));

      const saved = preset
        ? await api.updatePreset(preset.id, {
            name: trimmed,
            category,
            description: description.trim(),
            nodes: normalizedNodes,
            edges: cleanEdges,
          })
        : await api.createPreset({
            name: trimmed,
            category,
            description: description.trim(),
            nodes: normalizedNodes,
            edges: cleanEdges,
          });
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : '프리셋 저장 실패');
    } finally {
      setSaving(false);
    }
  };

  const RIGHT_PAN_THRESHOLD_PX = 14;

  const openPaneMenuAt = (clientX: number, clientY: number) => {
    const fp = screenToFlowPosition({ x: clientX, y: clientY });
    setContextMenu({
      kind: 'pane',
      clientX,
      clientY,
      flowPos: { x: Math.round(fp.x / SCALE_X), y: Math.round(fp.y / SCALE_Y) },
    });
  };

  const wasRightPanDrag = (clientX: number, clientY: number): boolean => {
    const down = rightDownPosRef.current;
    rightDownPosRef.current = null;
    if (!down) return false;
    const dist = Math.hypot(clientX - down.x, clientY - down.y);
    if (dist > RIGHT_PAN_THRESHOLD_PX) return true;
    if (dist > 0) {
      setViewport(down.viewport, { duration: 0 });
      window.requestAnimationFrame(() => setViewport(down.viewport, { duration: 0 }));
    }
    return false;
  };

  const selectedNode = graph && selectedNodeKey ? graph.nodes.find((n) => n.key === selectedNodeKey) || null : null;
  const selectedEdge = graph && selectedEdgeId ? graph.edges.find((e) => e.id === selectedEdgeId) || null : null;
  const selectedEdgeSource =
    graph && selectedEdge ? graph.nodes.find((n) => n.key === selectedEdge.source) || null : null;
  const selectedOutgoing =
    graph && selectedNodeKey ? graph.edges.filter((e) => e.source === selectedNodeKey) : [];

  return createPortal(
    <div
      className="modal-backdrop"
      style={{ zIndex: 1050 }}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="modal-card"
        style={{
          width: 'min(95vw, 1180px)',
          maxWidth: '95vw',
          height: 'min(88vh, 760px)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Metadata & Action Bar */}
        <div
          className="modal-header"
          style={{ cursor: 'default', flexWrap: 'wrap', gap: 8, padding: '10px 14px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, flexWrap: 'wrap' }}>
            <span className="pill pill-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={12} />
              {preset ? '프리셋 비주얼 편집' : '새 커스텀 프리셋 만들기'}
            </span>
            <input
              type="text"
              className="studio-input"
              style={{ height: 30, width: 200, fontSize: 12.5, fontWeight: 700 }}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="프리셋 이름 *"
              autoFocus={!preset}
            />
            <select
              className="studio-select"
              style={{ height: 30, width: 112, fontSize: 12 }}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {PRESET_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="studio-input"
              style={{ height: 30, flex: 1, minWidth: 160, fontSize: 12 }}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="설명 (선택)"
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span className="pill pill-muted mono" style={{ fontSize: 11 }}>
              노드 {graph?.nodes.length || 0} · 분기 {graph?.edges.length || 0}
            </span>
            <button type="button" className="studio-btn is-sm is-primary" disabled={saving} onClick={handleSave}>
              <Save size={12} />
              {saving ? '저장 중...' : '프리셋 저장'}
            </button>
            <button type="button" className="studio-btn is-sm is-icon" onClick={onClose} title="닫기">
              <X size={15} />
            </button>
          </div>
        </div>

        {error && (
          <div
            style={{
              padding: '7px 14px',
              background: 'var(--err-bg)',
              color: 'var(--err-fg)',
              fontSize: 12,
              fontWeight: 600,
              borderBottom: '1px solid var(--err-border)',
            }}
          >
            {error}
          </div>
        )}

        {/* Embedded Interactive React Flow Canvas + Docked Inspectors */}
        <div
          style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
          onMouseDownCapture={(e) => {
            if (e.button === 2) rightDownPosRef.current = { x: e.clientX, y: e.clientY, viewport: getViewport() };
          }}
          onMouseUpCapture={(e) => {
            if (e.button === 2 && rightDownPosRef.current) {
              const down = rightDownPosRef.current;
              const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
              if (dist > 0 && dist <= RIGHT_PAN_THRESHOLD_PX) {
                setViewport(down.viewport, { duration: 0 });
                window.requestAnimationFrame(() => setViewport(down.viewport, { duration: 0 }));
              }
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            const down = rightDownPosRef.current;
            if (!down) return;
            const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
            rightDownPosRef.current = null;
            if (dist <= RIGHT_PAN_THRESHOLD_PX) {
              if (dist > 0) {
                setViewport(down.viewport, { duration: 0 });
                window.requestAnimationFrame(() => setViewport(down.viewport, { duration: 0 }));
              }
              const targetEl = e.target as HTMLElement | null;
              if (targetEl?.closest('.react-flow__pane')) {
                openPaneMenuAt(e.clientX, e.clientY);
              }
            }
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={WISE_EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            onNodeDragStart={(_e, primary, all) => {
              isDraggingRef.current = true;
              const list = all && all.length > 0 ? all : [primary];
              const map: typeof dragStartRef.current = {};
              for (const dn of list) {
                const m = graph?.nodes.find((x) => x.key === dn.id);
                if (m) map[dn.id] = { modelX: m.x, modelY: m.y, flowX: dn.position.x, flowY: dn.position.y };
              }
              dragStartRef.current = map;
            }}
            onNodeDragStop={(_e, primary, all) => {
              isDraggingRef.current = false;
              const list = all && all.length > 0 ? all : [primary];
              const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
              for (const dn of list) {
                const st = dragStartRef.current[dn.id];
                if (!st) continue;
                if (Math.hypot(dn.position.x - st.flowX, dn.position.y - st.flowY) < 3) continue;
                moves.push({
                  key: dn.id,
                  from: { x: st.modelX, y: st.modelY },
                  to: { x: Math.round(dn.position.x / SCALE_X), y: Math.round(dn.position.y / SCALE_Y) },
                });
              }
              dragStartRef.current = {};
              if (moves.length > 0) editor.execute(new MoveNodesCommand(moves));
            }}
            onNodeClick={(_e, rfNode) => {
              setContextMenu(null);
              setSelectedEdgeId(null);
              setSelectedNodeKey(rfNode.id);
            }}
            onEdgeClick={(_e, rfEdge) => {
              setContextMenu(null);
              setSelectedNodeKey(null);
              setSelectedEdgeId(rfEdge.id);
            }}
            onPaneClick={() => {
              setContextMenu(null);
              setSelectedNodeKey(null);
              setSelectedEdgeId(null);
            }}
            onPaneContextMenu={(e) => {
              e.preventDefault();
              if (wasRightPanDrag(e.clientX, e.clientY)) return;
              openPaneMenuAt(e.clientX, e.clientY);
            }}
            onNodeContextMenu={(e, rfNode) => {
              e.preventDefault();
              if (wasRightPanDrag(e.clientX, e.clientY)) return;
              const n = graph?.nodes.find((x) => x.key === rfNode.id);
              if (n) setContextMenu({ kind: 'node', clientX: e.clientX, clientY: e.clientY, node: n });
            }}
            onEdgeContextMenu={(e, rfEdge) => {
              e.preventDefault();
              if (wasRightPanDrag(e.clientX, e.clientY)) return;
              const ed = graph?.edges.find((x) => x.id === rfEdge.id);
              if (ed) setContextMenu({ kind: 'edge', clientX: e.clientX, clientY: e.clientY, edge: ed });
            }}
            panOnDrag={[2]}
            selectionOnDrag={true}
            selectionMode={SelectionMode.Partial}
            multiSelectionKeyCode={['Control', 'Meta']}
            nodesConnectable={true}
            nodesDraggable={true}
            connectionRadius={45}
            connectionLineStyle={{ stroke: 'var(--primary)', strokeWidth: 2.6 }}
            deleteKeyCode={null}
            minZoom={0.2}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} color="var(--border)" />
          </ReactFlow>

          {/* Inside-Popup Floating Controls (Left: Alignment, Center: Undo/Redo) */}
          <div
            style={{
              position: 'absolute',
              top: 12,
              left: 12,
              right: selectedNode || selectedEdge ? 382 : 12,
              zIndex: 15,
              pointerEvents: 'none',
              display: 'grid',
              gridTemplateColumns: 'auto 1fr auto',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <div
              style={{
                pointerEvents: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: '2px 5px',
                height: 30,
                borderRadius: 8,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                boxShadow: 'var(--shadow-card)',
              }}
            >
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', padding: '0 4px 0 3px' }}>정렬</span>
              <button
                type="button"
                className="studio-btn is-sm is-icon wise-icon-tooltip"
                data-tip="좌우 정렬"
                aria-label="좌우 정렬"
                style={{ border: 'none', background: 'transparent', width: 24, height: 24 }}
                onClick={() => runAutoLayout('dagre-lr')}
              >
                <MoveHorizontal size={13} />
              </button>
              <button
                type="button"
                className="studio-btn is-sm is-icon wise-icon-tooltip"
                data-tip="위아래 정렬"
                aria-label="위아래 정렬"
                style={{ border: 'none', background: 'transparent', width: 24, height: 24 }}
                onClick={() => runAutoLayout('dagre-tb')}
              >
                <MoveVertical size={13} />
              </button>
            </div>

            <div style={{ justifySelf: 'center', pointerEvents: 'auto' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 5px',
                  height: 30,
                  borderRadius: 9,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  boxShadow: 'var(--shadow-card)',
                }}
              >
                <button
                  type="button"
                  className="studio-btn is-sm is-icon wise-icon-tooltip"
                  data-tip="되돌리기"
                  aria-label="되돌리기"
                  style={{ border: 'none', background: 'transparent', width: 26, height: 24 }}
                  disabled={!editor.canUndo}
                  onClick={() => editor.undo()}
                >
                  <Undo2 size={14} />
                </button>
                <div style={{ width: 1, height: 14, background: 'var(--border)' }} />
                <button
                  type="button"
                  className="studio-btn is-sm is-icon wise-icon-tooltip"
                  data-tip="다시실행"
                  aria-label="다시실행"
                  style={{ border: 'none', background: 'transparent', width: 26, height: 24 }}
                  disabled={!editor.canRedo}
                  onClick={() => editor.redo()}
                >
                  <Redo2 size={14} />
                </button>
              </div>
            </div>
            <div />
          </div>

          {/* Bottom-Left Unified Viewport Controls inside Popup */}
          <div
            style={{
              position: 'absolute',
              bottom: 12,
              left: 12,
              zIndex: 15,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: '3px 5px',
              height: 30,
              borderRadius: 9,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <button
              type="button"
              className="studio-btn is-sm is-icon wise-icon-tooltip is-top"
              data-tip="확대"
              aria-label="확대"
              style={{ border: 'none', background: 'transparent', width: 24, height: 22 }}
              onClick={() => zoomIn({ duration: 180 })}
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              className="studio-btn is-sm is-icon wise-icon-tooltip is-top"
              data-tip="축소"
              aria-label="축소"
              style={{ border: 'none', background: 'transparent', width: 24, height: 22 }}
              onClick={() => zoomOut({ duration: 180 })}
            >
              <ZoomOut size={13} />
            </button>
            <div style={{ width: 1, height: 13, background: 'var(--border)', margin: '0 2px' }} />
            <button
              type="button"
              className="studio-btn is-sm mono wise-icon-tooltip is-top"
              data-tip="원본 크기 (100%)"
              aria-label="원본 크기"
              style={{ border: 'none', background: 'transparent', height: 22, padding: '0 6px', fontSize: 10.5, fontWeight: 700 }}
              onClick={() => zoomTo(1, { duration: 200 })}
            >
              100%
            </button>
            <button
              type="button"
              className="studio-btn is-sm is-icon wise-icon-tooltip is-top"
              data-tip="전체 맞춤"
              aria-label="전체 맞춤"
              style={{ border: 'none', background: 'transparent', width: 24, height: 22 }}
              onClick={() => fitView({ padding: 0.2, duration: 200 })}
            >
              <Maximize size={12} />
            </button>
          </div>

          {/* Empty-canvas guidance for new custom preset */}
          {(graph?.nodes.length || 0) === 0 && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <div
                style={{
                  padding: '12px 18px',
                  borderRadius: 12,
                  background: 'var(--surface)',
                  border: '1px dashed var(--border)',
                  color: 'var(--muted)',
                  fontSize: 12.5,
                  boxShadow: 'var(--shadow-card)',
                }}
              >
                빈 공간을 <strong>우클릭</strong>하여 노드를 추가하고, 핸들을 드래그해 흐름을 연결하세요.
              </div>
            </div>
          )}

          {/* Right Inspector inside Popup */}
          {selectedNode && graph && (
            <NodeInspector
              siteCode={siteCode}
              node={selectedNode}
              outgoingEdges={selectedOutgoing}
              warnings={[]}
              compiledFormVxml={null}
              masters={masters}
              onUpdateNode={(k, nextNode, lbl) => editor.execute(new UpdateNodeCommand(k, nextNode, lbl))}
              onDuplicateNode={(k) => handleDuplicateNodes([k])}
              onDeleteNode={(k) => handleDeleteNodes([k])}
              onSelectEdge={(id) => {
                setSelectedNodeKey(null);
                setSelectedEdgeId(id);
              }}
              onAddQuickHolidayBranch={(n) =>
                handleAddConnectedNode(n, 1, { tag_type: 'A', tag_value: 'holiday', text: 'Day : holiday' })
              }
              onClose={() => setSelectedNodeKey(null)}
              onPlayVoice={onPlayVoice}
              onFocusNode={(k) => setSelectedNodeKey(k)}
              onJumpScenario={() => {}}
            />
          )}

          {selectedEdge && graph && (
            <EdgeInspector
              edge={selectedEdge}
              sourceNode={selectedEdgeSource}
              allNodes={graph.nodes}
              dnisList={dnisList}
              variables={masters.variableItems}
              siteName={masters.siteName}
              onUpdate={(id, patch, lbl) => editor.execute(new UpdateEdgeCommand(id, patch, lbl))}
              onDelete={(id) => {
                editor.execute(new DeleteEdgesCommand([id]));
                setSelectedEdgeId(null);
              }}
              onClose={() => setSelectedEdgeId(null)}
            />
          )}

          {/* Context Menu inside Popup */}
          {contextMenu && (
            <CanvasContextMenu
              target={contextMenu}
              presets={[]}
              hasClipboard={Boolean(editor.clipboard)}
              hidePresetsSubmenu={true}
              onClose={() => setContextMenu(null)}
              onAddNodeAt={handleAddNodeAt}
              onInsertPresetAt={() => {}}
              onOpenPresetManager={() => {}}
              onAddConnectedNode={handleAddConnectedNode}
              onInspectNode={(k) => {
                setSelectedEdgeId(null);
                setSelectedNodeKey(k);
              }}
              onDuplicateNodes={handleDuplicateNodes}
              onCopyNodes={(keys) => editor.copyNodes(keys)}
              onPasteAt={handlePasteAt}
              onDeleteNodes={handleDeleteNodes}
              onGroupNodes={() => {}}
              onSaveSelectionAsPreset={() => {}}
              onInspectGroup={() => {}}
              onToggleGroupCollapse={() => {}}
              onUngroup={() => {}}
              onDuplicateGroup={() => {}}
              onCopyGroup={() => {}}
              onDeleteGroup={() => {}}
              onInspectEdge={(id) => {
                setSelectedNodeKey(null);
                setSelectedEdgeId(id);
              }}
              onToggleEdgeEnabled={(ed) =>
                editor.execute(new UpdateEdgeCommand(ed.id, { enabled: !ed.enabled }, '연결 상태 변경'))
              }
              onDeleteEdge={(id) => {
                editor.execute(new DeleteEdgesCommand([id]));
                if (selectedEdgeId === id) setSelectedEdgeId(null);
              }}
            />
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export const PresetVisualEditorModal: React.FC<PresetVisualEditorModalProps> = (props) => (
  <ReactFlowProvider>
    <PresetVisualEditorInner {...props} />
  </ReactFlowProvider>
);
