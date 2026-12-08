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
  OnSelectionChangeParams,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Crosshair, Eye, EyeOff, LayoutGrid, Maximize2, Search, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { EditorGraphState, findGroupForNode } from '../../editor/commandHistory';
import { ScenarioEdgeDto, ScenarioGroupMeta, ScenarioNodeDto, ScenarioPresetDto } from '../../types/studio';
import { applyFlowLayout } from '../../utils/layout';
import { CanvasContextMenu, ContextMenuTarget } from './CanvasContextMenu';
import { WiseGroupFlowNodeData, WiseGroupNodeCard } from './WiseGroupNodeCard';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';

const NODE_TYPES = { wiseNode: WiseNodeCard, wiseGroupNode: WiseGroupNodeCard };
const SCALE_X = 1.45;
const SCALE_Y = 1.25;

interface ScenarioCanvasInnerProps {
  scenarioIdKey: string;
  isEditMode: boolean;
  graph: EditorGraphState;
  presets: ScenarioPresetDto[];
  showOrphans: boolean;
  onToggleOrphans: () => void;
  selectedNodeKey: string | null;
  selectedGroupId: string | null;
  selectedEdgeId: string | null;
  focusNodeKey: string | null;
  activeAudioPath?: string | null;
  hasClipboard: boolean;
  onSelectNode: (nodeKey: string | null) => void;
  onSelectGroup: (groupId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario: (fileName: string) => void;
  // Interactive editing callbacks (backed by CommandHistory)
  onConnectEndpoints: (sourceId: string, targetId: string) => void;
  onMoveNodes: (
    moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>,
    label?: string
  ) => void;
  onAddNodeAt: (tablekind: number, rawPos: { x: number; y: number }) => void;
  onInsertPresetAt: (preset: ScenarioPresetDto, rawPos: { x: number; y: number }) => void;
  onOpenPresetManager: () => void;
  onAddConnectedNode: (
    sourceNode: ScenarioNodeDto,
    tablekind: number,
    edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }
  ) => void;
  onDuplicateNodes: (nodeKeys: string[]) => void;
  onCopyNodes: (nodeKeys: string[]) => void;
  onPasteAt: (rawPos: { x: number; y: number }) => void;
  onDeleteNodes: (nodeKeys: string[]) => void;
  onGroupNodes: (nodeKeys: string[]) => void;
  onSaveSelectionAsPreset: (nodeKeys: string[], defaultName?: string) => void;
  onUngroup: (groupId: string) => void;
  onDuplicateGroup: (groupId: string) => void;
  onCopyGroup: (groupId: string) => void;
  onDeleteGroup: (groupId: string) => void;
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
  isEditMode,
  graph,
  presets,
  showOrphans,
  onToggleOrphans,
  selectedNodeKey,
  selectedGroupId,
  selectedEdgeId,
  focusNodeKey,
  activeAudioPath,
  hasClipboard,
  onSelectNode,
  onSelectGroup,
  onSelectEdge,
  onPlayVoice,
  onJumpScenario,
  onConnectEndpoints,
  onMoveNodes,
  onAddNodeAt,
  onInsertPresetAt,
  onOpenPresetManager,
  onAddConnectedNode,
  onDuplicateNodes,
  onCopyNodes,
  onPasteAt,
  onDeleteNodes,
  onGroupNodes,
  onSaveSelectionAsPreset,
  onUngroup,
  onDuplicateGroup,
  onCopyGroup,
  onDeleteGroup,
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
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  // Disambiguate right-click pan drag vs right-click context menu!
  const rightDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const nodesRef = useRef<Node[]>([]);
  const isDraggingRef = useRef(false);
  const multiSelectedRef = useRef<string[]>([]);

  const visualPosRef = useRef<Record<string, { x: number; y: number }>>({});
  const lastModelCoordsRef = useRef<Record<string, { x: number; y: number }>>({});
  const lastScenarioKeyRef = useRef<string>('');
  const dragStartRef = useRef<
    Record<
      string,
      {
        flowX: number;
        flowY: number;
        members: Array<{ key: string; modelX: number; modelY: number; visX: number; visY: number }>;
      }
    >
  >({});

  // Close context menu when leaving edit mode
  useEffect(() => {
    if (!isEditMode) {
      setContextMenu(null);
      setMultiSelectedIds([]);
      multiSelectedRef.current = [];
    }
  }, [isEditMode]);

  const groupById = useMemo(() => {
    const m = new Map<string, ScenarioGroupMeta>();
    for (const g of graph.groups) m.set(g.id, g);
    return m;
  }, [graph.groups]);

  const nodeToGroupId = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of graph.groups) {
      for (const k of g.nodeKeys) m.set(k, g.id);
    }
    return m;
  }, [graph.groups]);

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
    const isFreshScenario = lastScenarioKeyRef.current !== scenarioIdKey;
    if (isFreshScenario) {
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
      for (const ln of laidOut) nextVis[ln.id] = { x: ln.position.x, y: ln.position.y };
      for (const n of graph.nodes) nextModel[n.key] = { x: n.x, y: n.y };
      visualPosRef.current = nextVis;
      lastModelCoordsRef.current = nextModel;
      lastScenarioKeyRef.current = scenarioIdKey;
      setHandleDir('lr');
    } else {
      for (const n of graph.nodes) {
        const prevM = lastModelCoordsRef.current[n.key];
        if (!prevM || !visualPosRef.current[n.key] || prevM.x !== n.x || prevM.y !== n.y) {
          visualPosRef.current[n.key] = { x: n.x * SCALE_X, y: n.y * SCALE_Y };
        }
        lastModelCoordsRef.current[n.key] = { x: n.x, y: n.y };
      }
    }

    const srcPos = handleDir === 'lr' ? Position.Right : Position.Bottom;
    const tgtPos = handleDir === 'lr' ? Position.Left : Position.Top;
    const multiSet = new Set(multiSelectedRef.current);

    // 1. Ungrouped visible nodes
    const ungroupedNodes = graph.nodes.filter(
      (n) => !nodeToGroupId.has(n.key) && (showOrphans || !n.is_orphan)
    );
    const renderedIdSet = new Set<string>();
    const finalNodes: Node[] = [];

    for (const n of ungroupedNodes) {
      renderedIdSet.add(n.key);
      const warns = warningsByNode[n.key] || [];
      const vpos = visualPosRef.current[n.key] || { x: n.x * SCALE_X, y: n.y * SCALE_Y };
      finalNodes.push({
        id: n.key,
        type: 'wiseNode',
        position: vpos,
        selected: n.key === selectedNodeKey || multiSet.has(n.key),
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
        } as WiseFlowNodeData,
      });
    }

    // 2. Group nodes (each collapsed visually into ONE crisp node card!)
    for (const g of graph.groups) {
      const members = g.nodeKeys
        .map((k) => graph.nodes.find((n) => n.key === k))
        .filter((n): n is ScenarioNodeDto => Boolean(n));
      if (members.length < 2) continue;
      const memberSet = new Set(members.map((m) => m.key));
      const allOrphans = members.every((m) => m.is_orphan);
      if (!showOrphans && allOrphans) continue;

      renderedIdSet.add(g.id);
      const positions = members.map((m) => visualPosRef.current[m.key] || { x: m.x * SCALE_X, y: m.y * SCALE_Y });
      const avgX = Math.round(positions.reduce((acc, p) => acc + p.x, 0) / positions.length);
      const avgY = Math.round(positions.reduce((acc, p) => acc + p.y, 0) / positions.length);
      visualPosRef.current[g.id] = { x: avgX, y: avgY };

      const internalEdgeCount = graph.edges.filter(
        (e) => memberSet.has(e.source) && memberSet.has(e.target)
      ).length;
      const memberWarns = members.flatMap((m) => warningsByNode[m.key] || []);

      finalNodes.push({
        id: g.id,
        type: 'wiseGroupNode',
        position: { x: avgX, y: avgY },
        selected: g.id === selectedGroupId || multiSet.has(g.id),
        sourcePosition: srcPos,
        targetPosition: tgtPos,
        data: {
          group: g,
          members,
          internalEdgeCount,
          hasWarning: memberWarns.length > 0,
          warningMsg: memberWarns.join('\n'),
        } as WiseGroupFlowNodeData,
      });
    }

    // 3. Project edges: hide purely internal group edges; map external <-> group edges onto the Group node!
    const rawEdges: Edge[] = [];
    for (const e of graph.edges) {
      const projSrc = nodeToGroupId.get(e.source) || e.source;
      const projDst = nodeToGroupId.get(e.target) || e.target;
      if (projSrc === projDst && nodeToGroupId.has(e.source)) {
        // Purely internal to a single group — managed inside GroupInspector
        continue;
      }
      if (!renderedIdSet.has(projSrc) || !renderedIdSet.has(projDst)) continue;
      const isSel = e.id === selectedEdgeId;
      const stroke = edgeColor(e.tag_type, e.tag_value, isSel);
      const grpHint =
        projSrc !== e.source
          ? `[#${e.source}] ${e.label}`
          : projDst !== e.target
          ? `${e.label} → [#${e.target}]`
          : e.label;

      rawEdges.push({
        id: e.id,
        source: projSrc,
        target: projDst,
        type: 'smoothstep',
        selected: isSel,
        label: grpHint,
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
      });
    }

    return { computedNodes: finalNodes, computedEdges: rawEdges };
  }, [
    scenarioIdKey,
    graph,
    showOrphans,
    handleDir,
    nodeToGroupId,
    warningsByNode,
    branchCountByNode,
    selectedNodeKey,
    selectedGroupId,
    selectedEdgeId,
    focusNodeKey,
    matchedSet,
    activeAudioPath,
    onPlayVoice,
    onJumpScenario,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);
  nodesRef.current = nodes;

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
    const t = window.setTimeout(() => {
      fitView({ padding: 0.14, duration: 220 });
    }, 90);
    return () => window.clearTimeout(t);
  }, [scenarioIdKey, fitView]);

  // One-shot focus pan ONLY when focusNodeKey explicitly changes (never on node drag/selection!)
  useEffect(() => {
    if (!focusNodeKey) return;
    const renderId = nodeToGroupId.get(focusNodeKey) || focusNodeKey;
    const target = nodesRef.current.find((n) => n.id === renderId);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 240 });
    }
  }, [focusNodeKey, nodeToGroupId, setCenter]);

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
      if (isEditMode && moves.length > 0) {
        onMoveNodes(moves, mode === 'dagre-lr' ? '자동 정렬 (좌→우)' : '자동 정렬 (위→아래)');
      } else {
        // View-only visual rearrange without mutating model
        setNodes((prev) =>
          prev.map((rn) => {
            const grp = groupById.get(rn.id);
            if (grp) {
              const pts = grp.nodeKeys.map((k) => visualPosRef.current[k]).filter(Boolean);
              if (pts.length > 0) {
                return {
                  ...rn,
                  position: {
                    x: Math.round(pts.reduce((a, b) => a + b.x, 0) / pts.length),
                    y: Math.round(pts.reduce((a, b) => a + b.y, 0) / pts.length),
                  },
                };
              }
            }
            const vp = visualPosRef.current[rn.id];
            return vp ? { ...rn, position: vp } : rn;
          })
        );
      }
      window.requestAnimationFrame(() => fitView({ padding: 0.14, duration: 240 }));
    },
    [graph.nodes, graph.edges, isEditMode, groupById, onMoveNodes, onPlayVoice, setNodes, fitView]
  );

  // Sync React Flow multi-selection (Left-drag marquee box or Ctrl+Click) without clobbering React Flow internal nodes
  const handleSelectionChange = useCallback(
    ({ nodes: selNodes }: OnSelectionChangeParams) => {
      const ids = selNodes.map((n) => n.id);
      multiSelectedRef.current = ids;
      setMultiSelectedIds((prev) => {
        if (prev.length === ids.length && prev.every((v, i) => v === ids[i])) return prev;
        return ids;
      });
      // When 2+ nodes are multi-selected, tuck away single-node/edge inspector so it never covers selected nodes
      if (ids.length >= 2) {
        onSelectNode(null);
        onSelectGroup(null);
        onSelectEdge(null);
      }
    },
    [onSelectNode, onSelectGroup, onSelectEdge]
  );

  // Resolve real node keys from selected canvas IDs (expanding any selected groups)
  const getSelectedRegularNodeKeys = useCallback((): string[] => {
    const keys: string[] = [];
    const ids = multiSelectedIds.length > 0 ? multiSelectedIds : selectedNodeKey ? [selectedNodeKey] : [];
    for (const id of ids) {
      const grp = groupById.get(id);
      if (grp) keys.push(...grp.nodeKeys);
      else keys.push(id);
    }
    return Array.from(new Set(keys));
  }, [multiSelectedIds, selectedNodeKey, groupById]);

  // Global Keyboard Shortcuts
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
        if (selectedGroupId) onSelectGroup(null);
        if (selectedEdgeId) onSelectEdge(null);
        setMultiSelectedIds([]);
        return;
      }

      // Edit-only shortcuts (blocked in View Mode or inside inputs)
      if (!isEditMode || isEditableInput(e.target)) return;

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
      if (mod && key === 'c') {
        if (selectedGroupId && multiSelectedIds.length <= 1) {
          e.preventDefault();
          onCopyGroup(selectedGroupId);
        } else {
          const keys = getSelectedRegularNodeKeys();
          if (keys.length > 0) {
            e.preventDefault();
            onCopyNodes(keys);
          }
        }
        return;
      }
      if (mod && key === 'v' && hasClipboard) {
        e.preventDefault();
        const centerFlow = screenToFlowPosition({ x: window.innerWidth * 0.55, y: window.innerHeight * 0.48 });
        onPasteAt({ x: Math.round(centerFlow.x / SCALE_X), y: Math.round(centerFlow.y / SCALE_Y) });
        return;
      }
      if (mod && key === 'd') {
        if (selectedGroupId && multiSelectedIds.length <= 1) {
          e.preventDefault();
          onDuplicateGroup(selectedGroupId);
        } else {
          const keys = getSelectedRegularNodeKeys();
          if (keys.length > 0) {
            e.preventDefault();
            onDuplicateNodes(keys);
          }
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEdgeId) {
          e.preventDefault();
          onDeleteEdge(selectedEdgeId);
        } else if (selectedGroupId && multiSelectedIds.length <= 1) {
          e.preventDefault();
          onDeleteGroup(selectedGroupId);
        } else {
          const keys = getSelectedRegularNodeKeys();
          if (keys.length > 0) {
            e.preventDefault();
            onDeleteNodes(keys);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isEditMode,
    contextMenu,
    searchOpen,
    selectedNodeKey,
    selectedGroupId,
    selectedEdgeId,
    multiSelectedIds,
    hasClipboard,
    getSelectedRegularNodeKeys,
    onSelectNode,
    onSelectGroup,
    onSelectEdge,
    onUndo,
    onRedo,
    onCopyGroup,
    onCopyNodes,
    onPasteAt,
    onDuplicateGroup,
    onDuplicateNodes,
    onDeleteGroup,
    onDeleteNodes,
    onDeleteEdge,
    screenToFlowPosition,
  ]);

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!isEditMode || !conn.source || !conn.target) return;
      onConnectEndpoints(conn.source, conn.target);
    },
    [isEditMode, onConnectEndpoints]
  );

  // Multi-node & Group atomic drag tracking (handles both Node drag AND Selection-Box drag!)
  const startDragTracking = useCallback(
    (list: Node[]) => {
      if (!isEditMode || list.length === 0) return;
      isDraggingRef.current = true;
      const next: typeof dragStartRef.current = {};
      for (const dn of list) {
        if (!Number.isFinite(dn.position.x) || !Number.isFinite(dn.position.y)) continue;
        const grp = groupById.get(dn.id);
        if (grp) {
          const members = grp.nodeKeys
            .map((k) => graph.nodes.find((n) => n.key === k))
            .filter((n): n is ScenarioNodeDto => Boolean(n))
            .map((m) => {
              const vp = visualPosRef.current[m.key] || { x: m.x * SCALE_X, y: m.y * SCALE_Y };
              return { key: m.key, modelX: m.x, modelY: m.y, visX: vp.x, visY: vp.y };
            });
          next[dn.id] = { flowX: dn.position.x, flowY: dn.position.y, members };
        } else {
          const m = graph.nodes.find((n) => n.key === dn.id);
          if (m) {
            next[dn.id] = {
              flowX: dn.position.x,
              flowY: dn.position.y,
              members: [{ key: m.key, modelX: m.x, modelY: m.y, visX: dn.position.x, visY: dn.position.y }],
            };
          }
        }
      }
      dragStartRef.current = next;
    },
    [isEditMode, groupById, graph.nodes]
  );

  const finishDragTracking = useCallback(
    (list: Node[]) => {
      isDraggingRef.current = false;
      if (!isEditMode || list.length === 0) {
        dragStartRef.current = {};
        return;
      }
      const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      const seenKeys = new Set<string>();

      for (const dn of list) {
        if (!Number.isFinite(dn.position.x) || !Number.isFinite(dn.position.y)) continue;
        const start = dragStartRef.current[dn.id];
        if (!start) continue;
        const dxFlow = dn.position.x - start.flowX;
        const dyFlow = dn.position.y - start.flowY;
        if (!Number.isFinite(dxFlow) || !Number.isFinite(dyFlow) || Math.hypot(dxFlow, dyFlow) < 3) continue;
        const isGroup = groupById.has(dn.id);

        if (isGroup) {
          visualPosRef.current[dn.id] = { x: dn.position.x, y: dn.position.y };
          for (const mem of start.members) {
            if (seenKeys.has(mem.key)) continue;
            seenKeys.add(mem.key);
            const nextVisX = mem.visX + dxFlow;
            const nextVisY = mem.visY + dyFlow;
            const toX = Math.round(nextVisX / SCALE_X);
            const toY = Math.round(nextVisY / SCALE_Y);
            visualPosRef.current[mem.key] = { x: toX * SCALE_X, y: toY * SCALE_Y };
            moves.push({ key: mem.key, from: { x: mem.modelX, y: mem.modelY }, to: { x: toX, y: toY } });
          }
        } else {
          const mem = start.members[0];
          if (!mem || seenKeys.has(mem.key)) continue;
          seenKeys.add(mem.key);
          const toX = Math.round(dn.position.x / SCALE_X);
          const toY = Math.round(dn.position.y / SCALE_Y);
          visualPosRef.current[mem.key] = { x: toX * SCALE_X, y: toY * SCALE_Y };
          moves.push({ key: mem.key, from: { x: mem.modelX, y: mem.modelY }, to: { x: toX, y: toY } });
        }
      }
      dragStartRef.current = {};
      if (moves.length > 0) {
        const lbl =
          list.length === 1 && groupById.has(list[0].id)
            ? `그룹 이동 (${groupById.get(list[0].id)!.name})`
            : undefined;
        onMoveNodes(moves, lbl);
      }
    },
    [isEditMode, groupById, onMoveNodes]
  );

  const handleNodeDragStart = useCallback(
    (_evt: unknown, primaryNode: Node, allDragged?: Node[]) => {
      startDragTracking(allDragged && allDragged.length > 0 ? allDragged : [primaryNode]);
    },
    [startDragTracking]
  );

  const handleNodeDragStop = useCallback(
    (_evt: unknown, primaryNode: Node, allDragged?: Node[]) => {
      finishDragTracking(allDragged && allDragged.length > 0 ? allDragged : [primaryNode]);
    },
    [finishDragTracking]
  );

  const handleSelectionDragStart = useCallback(
    (_evt: unknown, draggedNodes: Node[]) => {
      startDragTracking(draggedNodes);
    },
    [startDragTracking]
  );

  const handleSelectionDragStop = useCallback(
    (_evt: unknown, draggedNodes: Node[]) => {
      finishDragTracking(draggedNodes);
    },
    [finishDragTracking]
  );

  const wasRightPanDrag = (clientX: number, clientY: number): boolean => {
    const down = rightDownPosRef.current;
    rightDownPosRef.current = null;
    if (!down) return false;
    return Math.hypot(clientX - down.x, clientY - down.y) > 5;
  };

  const jumpToKey = (k: string) => {
    onSelectEdge(null);
    const grp = findGroupForNode(graph.groups, k);
    if (grp) {
      onSelectNode(null);
      onSelectGroup(grp.id);
    } else {
      onSelectGroup(null);
      onSelectNode(k);
    }
    const renderId = grp ? grp.id : k;
    const target = nodes.find((n) => n.id === renderId);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 240 });
    }
  };

  return (
    <div
      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
      onMouseDownCapture={(e) => {
        if (e.button === 2) {
          rightDownPosRef.current = { x: e.clientX, y: e.clientY };
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onSelectionChange={handleSelectionChange}
        onConnect={handleConnect}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        onSelectionDragStart={handleSelectionDragStart}
        onSelectionDragStop={handleSelectionDragStop}
        onNodeClick={(evt, rfNode) => {
          setContextMenu(null);
          // When Ctrl+Clicking for multi-select, don't flash single Inspector open
          if (evt.ctrlKey || evt.metaKey) return;
          multiSelectedRef.current = [];
          setMultiSelectedIds([]);
          onSelectEdge(null);
          if (groupById.has(rfNode.id)) {
            onSelectNode(null);
            onSelectGroup(rfNode.id);
          } else {
            onSelectGroup(null);
            onSelectNode(rfNode.id);
          }
        }}
        onEdgeClick={(_e, edge) => {
          setContextMenu(null);
          onSelectNode(null);
          onSelectGroup(null);
          onSelectEdge(edge.id);
        }}
        onPaneClick={() => {
          setContextMenu(null);
          onSelectNode(null);
          onSelectGroup(null);
          onSelectEdge(null);
          multiSelectedRef.current = [];
          setMultiSelectedIds([]);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          if (!isEditMode) return;
          // If 2+ regular nodes are currently multi-selected, offer Group/Preset menu!
          const selRegular = multiSelectedIds.filter((id) => !groupById.has(id));
          if (selRegular.length >= 2) {
            setContextMenu({ kind: 'selection', clientX: e.clientX, clientY: e.clientY, nodeKeys: selRegular });
            return;
          }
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
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          if (!isEditMode) return;
          // If right-clicked node is part of an active multi-selection of 2+ regular nodes -> show multi-select menu!
          const selRegular = multiSelectedIds.filter((id) => !groupById.has(id));
          if (selRegular.length >= 2 && selRegular.includes(rfNode.id)) {
            setContextMenu({ kind: 'selection', clientX: e.clientX, clientY: e.clientY, nodeKeys: selRegular });
            return;
          }
          const grp = groupById.get(rfNode.id);
          if (grp) {
            setContextMenu({ kind: 'group', clientX: e.clientX, clientY: e.clientY, group: grp });
            return;
          }
          const n = graph.nodes.find((item) => item.key === rfNode.id);
          if (!n) return;
          setContextMenu({ kind: 'node', clientX: e.clientX, clientY: e.clientY, node: n });
        }}
        onSelectionContextMenu={(e, selectedNodes) => {
          e.preventDefault();
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          if (!isEditMode) return;
          const selRegular = selectedNodes.map((n) => n.id).filter((id) => !groupById.has(id));
          if (selRegular.length >= 2) {
            setContextMenu({ kind: 'selection', clientX: e.clientX, clientY: e.clientY, nodeKeys: selRegular });
          } else if (selectedNodes.length === 1) {
            const first = selectedNodes[0];
            const grp = groupById.get(first.id);
            if (grp) {
              setContextMenu({ kind: 'group', clientX: e.clientX, clientY: e.clientY, group: grp });
            } else {
              const n = graph.nodes.find((item) => item.key === first.id);
              if (n) setContextMenu({ kind: 'node', clientX: e.clientX, clientY: e.clientY, node: n });
            }
          }
        }}
        onEdgeContextMenu={(e, rfEdge) => {
          e.preventDefault();
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          if (!isEditMode) return;
          const ed = graph.edges.find((item) => item.id === rfEdge.id);
          if (!ed) return;
          setContextMenu({ kind: 'edge', clientX: e.clientX, clientY: e.clientY, edge: ed });
        }}
        // Mouse controls per user spec: Right-drag = Pan, Left-drag = Multi-select marquee, Ctrl+Click = Multi-select
        panOnDrag={[2]}
        selectionOnDrag={isEditMode}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Control', 'Meta']}
        nodesConnectable={isEditMode}
        nodesDraggable={isEditMode}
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
            if (n.type === 'wiseGroupNode') return isDark ? '#a78bfa' : '#7c3aed';
            const d = n.data as unknown as WiseFlowNodeData | undefined;
            if (d?.node?.is_orphan) return isDark ? '#64748b' : '#94a3b8';
            if (d?.hasWarning) return isDark ? '#fcd34d' : '#d97706';
            return isDark ? '#7265ff' : '#5b4ef5';
          }}
        />
      </ReactFlow>

      {/* Unified Top-Left Floating Canvas Pill (never collides with Controls/MiniMap/Inspector) */}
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

        {/* Subtle multi-select badge when 2+ nodes selected */}
        {isEditMode && multiSelectedIds.length >= 2 && (
          <span className="pill pill-chip mono" style={{ height: 26, fontSize: 11, boxShadow: 'var(--shadow-card)' }}>
            {multiSelectedIds.length}개 선택됨
          </span>
        )}
      </div>

      {/* Dedicated Edit-Mode Context Menu */}
      {isEditMode && contextMenu && (
        <CanvasContextMenu
          target={contextMenu}
          presets={presets}
          hasClipboard={hasClipboard}
          missingHolidayOnNode={contextMenu.kind === 'node' && missingHolidaySet.has(contextMenu.node.key)}
          onClose={() => setContextMenu(null)}
          onAddNodeAt={onAddNodeAt}
          onInsertPresetAt={onInsertPresetAt}
          onOpenPresetManager={onOpenPresetManager}
          onAddConnectedNode={onAddConnectedNode}
          onInspectNode={(k) => {
            onSelectEdge(null);
            onSelectGroup(null);
            onSelectNode(k);
          }}
          onDuplicateNodes={onDuplicateNodes}
          onCopyNodes={onCopyNodes}
          onPasteAt={onPasteAt}
          onDeleteNodes={onDeleteNodes}
          onGroupNodes={onGroupNodes}
          onSaveSelectionAsPreset={onSaveSelectionAsPreset}
          onInspectGroup={(gid) => {
            onSelectEdge(null);
            onSelectNode(null);
            onSelectGroup(gid);
          }}
          onUngroup={onUngroup}
          onDuplicateGroup={onDuplicateGroup}
          onCopyGroup={onCopyGroup}
          onDeleteGroup={onDeleteGroup}
          onInspectEdge={(id) => {
            onSelectNode(null);
            onSelectGroup(null);
            onSelectEdge(id);
          }}
          onToggleEdgeEnabled={onToggleEdgeEnabled}
          onDeleteEdge={onDeleteEdge}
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
