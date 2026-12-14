import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Connection,
  Edge,
  FinalConnectionState,
  MarkerType,
  MiniMap,
  Node,
  NodeChange,
  OnConnectStartParams,
  OnSelectionChangeParams,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
  useViewport,
  Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Edit3,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Maximize,
  MoveHorizontal,
  MoveVertical,
  Plus,
  Redo2,
  Save,
  Search,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { EditorGraphState, findGroupForNode } from '../../editor/commandHistory';
import { SimTraceResult } from '../../editor/flowSimulator';
import {
  ActiveSnapGuides,
  ALIGN_ACTION_LABELS,
  AlignAction,
  computeAlignedVisualPositions,
  computeSnapPosition,
  EdgeCandidateGeom,
  findHoveredEdgeForNode,
  RectNode,
} from '../../editor/snapGuides';
import { ScenarioEdgeDto, ScenarioGroupMeta, ScenarioNodeDto, ScenarioPresetDto } from '../../types/studio';
import { applyFlowLayout } from '../../utils/layout';
import { CanvasContextMenu, ContextMenuTarget } from './CanvasContextMenu';
import { EdgeInlineEditor, InlineEdgeTarget } from './EdgeInlineEditor';
import { MasterVariableItem } from './VariableInput';
import { WiseGroupFrame, WiseGroupFrameData } from './WiseGroupFrame';
import { WiseGroupFlowNodeData, WiseGroupNodeCard } from './WiseGroupNodeCard';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';
import { WISE_EDGE_TYPES } from './WiseSmoothStepEdge';

const SnapGuideOverlay: React.FC<{ guides: ActiveSnapGuides }> = ({ guides }) => {
  const { x: vx, y: vy, zoom } = useViewport();
  if (!guides.vertical && !guides.horizontal) return null;

  return (
    <svg
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 14,
        overflow: 'visible',
      }}
    >
      {guides.vertical && (
        <line
          x1={guides.vertical.x * zoom + vx}
          y1={guides.vertical.y1 * zoom + vy}
          x2={guides.vertical.x * zoom + vx}
          y2={guides.vertical.y2 * zoom + vy}
          stroke="var(--primary)"
          strokeWidth={1.3}
          strokeDasharray="4 4"
          strokeOpacity={0.85}
        />
      )}
      {guides.horizontal && (
        <line
          x1={guides.horizontal.x1 * zoom + vx}
          y1={guides.horizontal.y * zoom + vy}
          x2={guides.horizontal.x2 * zoom + vx}
          y2={guides.horizontal.y * zoom + vy}
          stroke="var(--primary)"
          strokeWidth={1.3}
          strokeDasharray="4 4"
          strokeOpacity={0.85}
        />
      )}
    </svg>
  );
};

interface EdgeSpliceHoverState {
  edgeId: string;
  draggedNodeKey: string;
  sourceKey: string;
  targetKey: string;
  edgeLabel: string;
  anchorX: number;
  anchorY: number;
  phase: 'charging' | 'armed';
}

const EdgeSpliceOverlay: React.FC<{ hover: EdgeSpliceHoverState | null }> = ({ hover }) => {
  const { x: vx, y: vy, zoom } = useViewport();
  if (!hover) return null;

  const sx = hover.anchorX * zoom + vx;
  const sy = hover.anchorY * zoom + vy;

  if (hover.phase === 'charging') {
    return (
      <div
        style={{
          position: 'absolute',
          left: sx,
          top: sy - 26,
          transform: 'translate(-50%, -50%)',
          pointerEvents: 'none',
          zIndex: 45,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 9px 4px 6px',
          borderRadius: 999,
          background: 'var(--surface)',
          border: '1.5px solid var(--primary)',
          boxShadow: 'var(--shadow-hover)',
          fontSize: 11,
          fontWeight: 700,
          color: 'var(--text)',
          whiteSpace: 'nowrap',
        }}
      >
        <svg width={18} height={18} viewBox="0 0 24 24" style={{ transform: 'rotate(-90deg)', flexShrink: 0 }}>
          <circle cx={12} cy={12} r={10} fill="none" stroke="var(--border)" strokeWidth={3} />
          <circle
            key={`${hover.edgeId}-charge`}
            cx={12}
            cy={12}
            r={10}
            fill="none"
            stroke="var(--ok-fg)"
            strokeWidth={3}
            strokeLinecap="round"
            className="wise-splice-ring-fill"
          />
        </svg>
        <span>사이에 삽입 준비...</span>
      </div>
    );
  }

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 46, overflow: 'visible' }}>
      {/* Expanding emerald ripple ring right on the edge split point */}
      <div
        className="wise-splice-ripple"
        style={{
          position: 'absolute',
          left: sx,
          top: sy,
          width: 44,
          height: 44,
          borderRadius: 999,
          border: '2.5px solid var(--ok-fg)',
          background: 'color-mix(in srgb, var(--ok-fg) 16%, transparent)',
        }}
      />
      {/* Bouncy armed insert-between badge */}
      <div
        className="wise-splice-armed-pill"
        style={{
          position: 'absolute',
          left: sx,
          top: sy - 30,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 11px',
          borderRadius: 999,
          background: 'var(--ok-fg)',
          color: '#ffffff',
          border: '2px solid var(--surface)',
          boxShadow: 'var(--shadow-modal)',
          fontSize: 11.5,
          fontWeight: 800,
          whiteSpace: 'nowrap',
        }}
      >
        <span className="mono" style={{ opacity: 0.9, fontSize: 10.5 }}>
          #{hover.sourceKey}
        </span>
        <span style={{ opacity: 0.85 }}>→</span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            padding: '1px 7px',
            borderRadius: 999,
            background: 'rgba(255,255,255,0.22)',
          }}
        >
          <Plus size={12} strokeWidth={3} />
          놓아서 사이에 삽입
        </span>
        <span style={{ opacity: 0.85 }}>→</span>
        <span className="mono" style={{ opacity: 0.9, fontSize: 10.5 }}>
          #{hover.targetKey}
        </span>
      </div>
    </div>
  );
};

const NODE_TYPES = {
  wiseNode: WiseNodeCard,
  wiseGroupNode: WiseGroupNodeCard,
  wiseGroupFrame: WiseGroupFrame,
};

const SCALE_X = 1.45;
const SCALE_Y = 1.25;
const DEFAULT_CARD_W = 262;
const DEFAULT_CARD_H = 112;
const FRAME_PAD_X = 22;
const FRAME_PAD_TOP = 46;
const FRAME_PAD_BOTTOM = 20;

interface ScenarioCanvasInnerProps {
  scenarioIdKey: string;
  canEdit?: boolean;
  isEditMode: boolean;
  isDirty: boolean;
  savingDraft: boolean;
  canUndo: boolean;
  canRedo: boolean;
  inspectorOpen: boolean;
  inspectorWidth?: number;
  graph: EditorGraphState;
  presets: ScenarioPresetDto[];
  dnisList?: string[];
  variableItems?: MasterVariableItem[];
  siteName?: string;
  cardWarningsByNode?: Record<string, string[]>;
  simTrace?: SimTraceResult | null;
  simActiveNodeKey?: string | null;
  showOrphans: boolean;
  onToggleOrphans: () => void;
  selectedNodeKey: string | null;
  selectedGroupId: string | null;
  selectedGroupMemberKey?: string | null;
  selectedEdgeId: string | null;
  focusNodeKey: string | null;
  activeAudioPath?: string | null;
  hasClipboard: boolean;
  onEnterEditMode: () => void;
  onRequestSave: () => void;
  onRequestExitEditMode: () => void;
  onSelectNode: (nodeKey: string | null) => void;
  onSelectGroup: (groupId: string | null, memberKey?: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario: (fileName: string) => void;
  // Interactive editing callbacks (backed by CommandHistory)
  onConnectEndpoints: (sourceId: string, targetId: string) => void;
  onAddConnectedNodeAt: (sourceId: string, tablekind: number, rawPos: { x: number; y: number }) => void;
  onInsertNodeOnEdge: (edge: ScenarioEdgeDto, tablekind: number) => void;
  onSpliceNodeOnEdge: (
    edgeId: string,
    nodeKey: string,
    fromPos: { x: number; y: number },
    toPos: { x: number; y: number }
  ) => boolean | void;
  onToggleLockNodes: (nodeKeys: string[], lock: boolean) => void;
  onReconnectEdge: (edgeId: string, newSourceId: string, newTargetId: string) => void;
  onUpdateEdge: (edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) => void;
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
  onToggleGroupCollapse: (groupId: string) => void;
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

/**
 * Compute all edge IDs that lie on any directed path between any ordered pair (a ->* b)
 * of the selected nodes! Handles non-adjacent nodes (e.g. START -> CALLEND) and DAGs/cycles cleanly.
 */
function computeFlowPathEdges(selectedKeys: string[], edges: ScenarioEdgeDto[]): Set<string> {
  if (selectedKeys.length < 2) return new Set();

  const fwdAdj = new Map<string, string[]>();
  const revAdj = new Map<string, string[]>();
  const activeEdges: ScenarioEdgeDto[] = [];

  for (const e of edges) {
    if (!e.enabled) continue;
    activeEdges.push(e);
    const fl = fwdAdj.get(e.source) || [];
    fl.push(e.target);
    fwdAdj.set(e.source, fl);
    const rl = revAdj.get(e.target) || [];
    rl.push(e.source);
    revAdj.set(e.target, rl);
  }

  const bfs = (start: string, adj: Map<string, string[]>): Set<string> => {
    const visited = new Set<string>([start]);
    const q: string[] = [start];
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const nxt of adj.get(cur) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          q.push(nxt);
        }
      }
    }
    return visited;
  };

  const fwdReach = new Map<string, Set<string>>();
  const revReach = new Map<string, Set<string>>();
  for (const k of selectedKeys) {
    fwdReach.set(k, bfs(k, fwdAdj));
    revReach.set(k, bfs(k, revAdj));
  }

  const flowIds = new Set<string>();
  for (const e of activeEdges) {
    let onPath = false;
    for (let i = 0; i < selectedKeys.length && !onPath; i++) {
      const a = selectedKeys[i];
      if (!fwdReach.get(a)!.has(e.source)) continue;
      for (let j = 0; j < selectedKeys.length; j++) {
        if (i === j) continue;
        const b = selectedKeys[j];
        if (revReach.get(b)!.has(e.target)) {
          onPath = true;
          break;
        }
      }
    }
    if (onPath) flowIds.add(e.id);
  }
  return flowIds;
}

const ScenarioCanvasInner: React.FC<ScenarioCanvasInnerProps> = ({
  scenarioIdKey,
  canEdit = true,
  isEditMode,
  isDirty,
  savingDraft,
  canUndo,
  canRedo,
  inspectorOpen,
  inspectorWidth = 308,
  graph,
  presets,
  dnisList = [],
  variableItems = [],
  siteName,
  cardWarningsByNode,
  simTrace = null,
  simActiveNodeKey = null,
  showOrphans,
  onToggleOrphans,
  selectedNodeKey,
  selectedGroupId,
  selectedGroupMemberKey = null,
  selectedEdgeId,
  focusNodeKey,
  activeAudioPath,
  hasClipboard,
  onEnterEditMode,
  onRequestSave,
  onRequestExitEditMode,
  onSelectNode,
  onSelectGroup,
  onSelectEdge,
  onPlayVoice,
  onJumpScenario,
  onConnectEndpoints,
  onAddConnectedNodeAt,
  onInsertNodeOnEdge,
  onSpliceNodeOnEdge,
  onToggleLockNodes,
  onReconnectEdge,
  onUpdateEdge,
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
  onToggleGroupCollapse,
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
  const { fitView, setCenter, zoomIn, zoomOut, zoomTo, getViewport, setViewport, screenToFlowPosition } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();

  const [searchOpen, setSearchOpen] = useState(false);
  const [nodeQuery, setNodeQuery] = useState('');
  const [handleDir, setHandleDir] = useState<'lr' | 'tb'>('lr');
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const [inlineEdgeTarget, setInlineEdgeTarget] = useState<InlineEdgeTarget | null>(null);
  const [snapGuides, setSnapGuides] = useState<ActiveSnapGuides>({});
  const [edgeSpliceHover, setEdgeSpliceHover] = useState<EdgeSpliceHoverState | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  // Allow folding/unfolding groups visually even in View Mode without mutating model
  const [viewCollapseOverride, setViewCollapseOverride] = useState<Record<string, boolean>>({});

  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rightDownPosRef = useRef<{ x: number; y: number; viewport: Viewport } | null>(null);
  const connectingFromRef = useRef<{
    nodeId: string;
    handleType: 'source' | 'target' | null;
    startX: number;
    startY: number;
  } | null>(null);
  const didConnectRef = useRef(false);
  const isReconnectingRef = useRef(false);
  const altPressedRef = useRef(false);
  const lastSnappedPosRef = useRef<{ id: string; x: number; y: number } | null>(null);
  const spliceHoverRef = useRef<EdgeSpliceHoverState | null>(null);
  const pendingSpliceRef = useRef<{
    edgeId: string;
    draggedNodeKey: string;
    chargeTimer: number | null;
    armTimer: number | null;
  } | null>(null);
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
        groupId?: string;
        members: Array<{ key: string; modelX: number; modelY: number; visX: number; visY: number }>;
      }
    >
  >({});

  // Reset view-only collapse overrides when switching scenarios
  useEffect(() => {
    setViewCollapseOverride({});
  }, [scenarioIdKey]);

  // Close context menu / inline editor when leaving edit mode
  useEffect(() => {
    if (!isEditMode) {
      setContextMenu(null);
      setInlineEdgeTarget(null);
      setSnapGuides({});
    }
  }, [isEditMode]);

  // Track Alt key to temporarily bypass magnetic snap during drag
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altPressedRef.current = true;
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altPressedRef.current = false;
    };
    const onBlur = () => {
      altPressedRef.current = false;
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const handleGroupToggleCollapse = useCallback(
    (groupId: string) => {
      if (isEditMode) {
        onToggleGroupCollapse(groupId);
      } else {
        setViewCollapseOverride((prev) => {
          const grp = graph.groups.find((g) => g.id === groupId);
          const cur = prev[groupId] ?? Boolean(grp?.collapsed);
          return { ...prev, [groupId]: !cur };
        });
      }
    },
    [isEditMode, onToggleGroupCollapse, graph.groups]
  );

  const groupById = useMemo(() => {
    const m = new Map<string, ScenarioGroupMeta>();
    for (const g of graph.groups) {
      const collapsed = isEditMode ? Boolean(g.collapsed) : viewCollapseOverride[g.id] ?? Boolean(g.collapsed);
      m.set(g.id, { ...g, collapsed });
    }
    return m;
  }, [graph.groups, isEditMode, viewCollapseOverride]);

  const nodeToGroupId = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of graph.groups) {
      for (const k of g.nodeKeys) m.set(k, g.id);
    }
    return m;
  }, [graph.groups]);

  // Only COLLAPSED groups hide their member nodes on the canvas; EXPANDED groups show member nodes inside WiseGroupFrame!
  const nodeToCollapsedGroupId = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of groupById.values()) {
      if (!g.collapsed) continue;
      for (const k of g.nodeKeys) m.set(k, g.id);
    }
    return m;
  }, [groupById]);

  const lockedSet = useMemo(() => new Set(graph.lockedNodeKeys || []), [graph.lockedNodeKeys]);

  const edgeMetaById = useMemo(() => {
    const m = new Map<string, ScenarioEdgeDto>();
    for (const e of graph.edges) m.set(e.id, e);
    return m;
  }, [graph.edges]);

  const warningsByNode = useMemo(() => {
    if (cardWarningsByNode) return cardWarningsByNode;
    const map: Record<string, string[]> = {};
    for (const w of graph.warnings) {
      if (w.node_key && w.code !== 'ORPHAN_NODE') {
        map[w.node_key] = [...(map[w.node_key] || []), w.message];
      }
    }
    return map;
  }, [cardWarningsByNode, graph.warnings]);

  const simEdgeSet = useMemo(() => new Set(simTrace?.traversedEdgeIds || []), [simTrace]);
  const simStepMap = useMemo(() => simTrace?.visitedNodeStepMap || {}, [simTrace]);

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

  // Multi-select full directed flow path tracing (works in BOTH View Mode & Edit Mode!)
  const flowHighlightEdgeIds = useMemo(() => {
    if (multiSelectedIds.length < 2) return new Set<string>();
    const expandedKeys: string[] = [];
    for (const id of multiSelectedIds) {
      const grp = groupById.get(id);
      if (grp) expandedKeys.push(...grp.nodeKeys);
      else expandedKeys.push(id);
    }
    const uniq = Array.from(new Set(expandedKeys));
    return computeFlowPathEdges(uniq, graph.edges);
  }, [multiSelectedIds, groupById, graph.edges]);

  // Build React Flow nodes (kept independent of multiSelectedIds so marquee/Ctrl+Click never clobber live positions!)
  const { computedNodes, renderedIdSet } = useMemo(() => {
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
        label: e.label,
      }));
      const laidOut = applyFlowLayout(seedNodes, allEdges, 'dagre-lr', edgeMetaById, lockedSet);
      const nextVis: Record<string, { x: number; y: number }> = {};
      const nextModel: Record<string, { x: number; y: number }> = {};
      for (const ln of laidOut) nextVis[ln.id] = { x: ln.position.x, y: ln.position.y };
      for (const n of graph.nodes) nextModel[n.key] = { x: n.x, y: n.y };
      visualPosRef.current = nextVis;
      lastModelCoordsRef.current = nextModel;
      lastScenarioKeyRef.current = scenarioIdKey;
    } else {
      for (const n of graph.nodes) {
        const prevM = lastModelCoordsRef.current[n.key];
        if (!prevM || !visualPosRef.current[n.key] || prevM.x !== n.x || prevM.y !== n.y) {
          visualPosRef.current[n.key] = { x: n.x * SCALE_X, y: n.y * SCALE_Y };
        }
        lastModelCoordsRef.current[n.key] = { x: n.x, y: n.y };
      }
    }

    const effDir = isFreshScenario ? 'lr' : handleDir;
    const srcPos = effDir === 'lr' ? Position.Right : Position.Bottom;
    const tgtPos = effDir === 'lr' ? Position.Left : Position.Top;
    const multiSet = new Set(multiSelectedRef.current);
    const idSet = new Set<string>();
    const finalNodes: Node[] = [];

    // 1. Expanded Group Bounding Frames (rendered BEHIND member nodes at zIndex: -1)
    for (const g of groupById.values()) {
      if (g.collapsed) continue;
      const members = g.nodeKeys
        .map((k) => graph.nodes.find((n) => n.key === k))
        .filter((n): n is ScenarioNodeDto => Boolean(n));
      if (members.length < 2) continue;
      const allOrphans = members.every((m) => m.is_orphan);
      if (!showOrphans && allOrphans) continue;

      const memberSet = new Set(members.map((m) => m.key));
      const positions = members.map((m) => visualPosRef.current[m.key] || { x: m.x * SCALE_X, y: m.y * SCALE_Y });
      const minX = Math.min(...positions.map((p) => p.x));
      const minY = Math.min(...positions.map((p) => p.y));
      const maxX = Math.max(...positions.map((p) => p.x + DEFAULT_CARD_W));
      const maxY = Math.max(...positions.map((p) => p.y + DEFAULT_CARD_H));

      const fx = Math.round(minX - FRAME_PAD_X);
      const fy = Math.round(minY - FRAME_PAD_TOP);
      const fw = Math.round(maxX - minX + FRAME_PAD_X * 2);
      const fh = Math.round(maxY - minY + FRAME_PAD_TOP + FRAME_PAD_BOTTOM);
      visualPosRef.current[g.id] = { x: fx, y: fy };

      const internalEdgeCount = graph.edges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target)).length;
      const memberWarns = members.flatMap((m) => warningsByNode[m.key] || []);
      const grpLocked = g.nodeKeys.some((k) => lockedSet.has(k));

      idSet.add(g.id);
      finalNodes.push({
        id: g.id,
        type: 'wiseGroupFrame',
        position: { x: fx, y: fy },
        selected: g.id === selectedGroupId || multiSet.has(g.id),
        draggable: isEditMode && !grpLocked,
        zIndex: -1,
        connectable: false,
        data: {
          group: g,
          members,
          internalEdgeCount,
          frameWidth: fw,
          frameHeight: fh,
          isLocked: grpLocked,
          hasWarning: memberWarns.length > 0,
          warningMsg: memberWarns.join('\n'),
          onToggleCollapse: handleGroupToggleCollapse,
        } as WiseGroupFrameData,
      });
    }

    // 2. Visible Regular Nodes (ungrouped + members of EXPANDED groups!)
    const visibleRegularNodes = graph.nodes.filter(
      (n) => !nodeToCollapsedGroupId.has(n.key) && (showOrphans || !n.is_orphan)
    );
    for (const n of visibleRegularNodes) {
      idSet.add(n.key);
      const warns = warningsByNode[n.key] || [];
      const vpos = visualPosRef.current[n.key] || { x: n.x * SCALE_X, y: n.y * SCALE_Y };
      const parentGrpId = nodeToGroupId.get(n.key);
      const parentGrpLocked = parentGrpId
        ? Boolean(groupById.get(parentGrpId)?.nodeKeys.some((k) => lockedSet.has(k)))
        : false;
      const isNodeLocked = lockedSet.has(n.key) || parentGrpLocked;
      finalNodes.push({
        id: n.key,
        type: 'wiseNode',
        position: vpos,
        selected: n.key === selectedNodeKey || multiSet.has(n.key),
        draggable: isEditMode && !isNodeLocked,
        zIndex: 2,
        sourcePosition: srcPos,
        targetPosition: tgtPos,
        data: {
          node: n,
          branchCount: branchCountByNode[n.key] || 0,
          hasWarning: warns.length > 0,
          warningMsg: warns.join('\n'),
          isHighlighted: n.key === focusNodeKey || matchedSet.has(n.key),
          isLocked: lockedSet.has(n.key),
          isSpliceReady: false,
          simStepNumber: simStepMap[n.key],
          isSimActive: Boolean(simTrace && simActiveNodeKey === n.key),
          activeAudioPath,
          onPlayVoice,
          onJumpScenario,
          __origPos: { x: n.x, y: n.y },
        } as WiseFlowNodeData,
      });
    }

    // 3. Collapsed Group Cards (compact single node card with 펼치기 button!)
    for (const g of groupById.values()) {
      if (!g.collapsed) continue;
      const members = g.nodeKeys
        .map((k) => graph.nodes.find((n) => n.key === k))
        .filter((n): n is ScenarioNodeDto => Boolean(n));
      if (members.length < 2) continue;
      const memberSet = new Set(members.map((m) => m.key));
      const allOrphans = members.every((m) => m.is_orphan);
      if (!showOrphans && allOrphans) continue;

      idSet.add(g.id);
      const positions = members.map((m) => visualPosRef.current[m.key] || { x: m.x * SCALE_X, y: m.y * SCALE_Y });
      const avgX = Math.round(positions.reduce((acc, p) => acc + p.x, 0) / positions.length);
      const avgY = Math.round(positions.reduce((acc, p) => acc + p.y, 0) / positions.length);
      visualPosRef.current[g.id] = { x: avgX, y: avgY };

      const internalEdgeCount = graph.edges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target)).length;
      const memberWarns = members.flatMap((m) => warningsByNode[m.key] || []);
      const grpLocked = g.nodeKeys.some((k) => lockedSet.has(k));

      finalNodes.push({
        id: g.id,
        type: 'wiseGroupNode',
        position: { x: avgX, y: avgY },
        selected: g.id === selectedGroupId || multiSet.has(g.id),
        draggable: isEditMode && !grpLocked,
        zIndex: 3,
        sourcePosition: srcPos,
        targetPosition: tgtPos,
        data: {
          group: g,
          members,
          internalEdgeCount,
          isLocked: grpLocked,
          hasWarning: memberWarns.length > 0,
          warningMsg: memberWarns.join('\n'),
          onToggleCollapse: handleGroupToggleCollapse,
        } as WiseGroupFlowNodeData,
      });
    }

    return { computedNodes: finalNodes, renderedIdSet: idSet };
  }, [
    scenarioIdKey,
    graph,
    isEditMode,
    lockedSet,
    nodeToGroupId,
    showOrphans,
    handleDir,
    groupById,
    nodeToCollapsedGroupId,
    edgeMetaById,
    warningsByNode,
    branchCountByNode,
    selectedNodeKey,
    selectedGroupId,
    selectedGroupMemberKey,
    focusNodeKey,
    matchedSet,
    simStepMap,
    simTrace,
    simActiveNodeKey,
    activeAudioPath,
    onPlayVoice,
    onJumpScenario,
    handleGroupToggleCollapse,
  ]);

  // Build React Flow edges separately so multi-select path flow & simulator highlighting update ONLY edges at 60fps!
  const computedEdges = useMemo(() => {
    const hasSim = Boolean(simTrace && simTrace.steps.length > 0);
    const hasFlowTrace = flowHighlightEdgeIds.size > 0;
    const dimOthers = hasSim || hasFlowTrace;
    const rawEdges: Edge[] = [];
    for (const e of graph.edges) {
      const projSrc = nodeToCollapsedGroupId.get(e.source) || e.source;
      const projDst = nodeToCollapsedGroupId.get(e.target) || e.target;
      if (projSrc === projDst && nodeToCollapsedGroupId.has(e.source)) {
        // Purely internal to a COLLAPSED group
        continue;
      }
      if (!renderedIdSet.has(projSrc) || !renderedIdSet.has(projDst)) continue;
      const isSel = e.id === selectedEdgeId;
      const isSpliceArmed = edgeSpliceHover?.edgeId === e.id && edgeSpliceHover.phase === 'armed';
      const isSpliceCharging = edgeSpliceHover?.edgeId === e.id && edgeSpliceHover.phase === 'charging';
      const isSimEdge = hasSim && simEdgeSet.has(e.id);
      const isFlow = flowHighlightEdgeIds.has(e.id);
      const isActive = isSel || isSpliceArmed || isSimEdge || isFlow;
      const stroke = isSpliceArmed
        ? 'var(--ok-fg)'
        : isSpliceCharging
        ? 'var(--primary)'
        : isSimEdge && !isSel
        ? 'var(--ok-fg)'
        : edgeColor(e.tag_type, e.tag_value, isActive);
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
        zIndex: isSpliceArmed ? 110 : isSel ? 100 : isSpliceCharging ? 60 : isSimEdge ? 40 : isFlow ? 20 : 1,
        label: grpHint,
        animated: isActive || isSpliceCharging || (e.tag_type === 'A' && (e.tag_value === 'define' || e.tag_value === 'holiday')),
        style: {
          stroke,
          strokeWidth: isSpliceArmed ? 3.8 : isSel ? 3.2 : isSimEdge ? 3.0 : isFlow || isSpliceCharging ? 2.8 : e.tag_type === 'N' ? 1.5 : 1.9,
          opacity: isActive || isSpliceCharging ? 1 : dimOthers ? 0.18 : e.enabled ? 0.94 : 0.32,
        },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: isSel || isSimEdge || isSpliceArmed ? 17 : 15, height: isSel || isSimEdge || isSpliceArmed ? 17 : 15 },
        labelShowBg: true,
        labelStyle: isSpliceArmed
          ? { fontWeight: 800, fontSize: 11.5, fill: '#ffffff' }
          : isSel
          ? { fontWeight: 800, fontSize: 12, fill: '#ffffff' }
          : isSimEdge
          ? { fontWeight: 800, fontSize: 11, fill: 'var(--ok-fg)' }
          : isFlow
          ? { fontWeight: 700, fontSize: 11, fill: 'var(--primary)' }
          : { fontWeight: 700, fontSize: 10.5, opacity: dimOthers ? 0.25 : 1 },
        labelBgStyle: isSpliceArmed
          ? { fill: 'var(--ok-fg)', fillOpacity: 1, stroke: 'var(--surface)', strokeWidth: 2 }
          : isSel
          ? { fill: 'var(--primary)', fillOpacity: 1, stroke: 'var(--surface)', strokeWidth: 2 }
          : isSimEdge
          ? { fill: 'var(--ok-bg)', fillOpacity: 0.98, stroke: 'var(--ok-fg)', strokeWidth: 1.3 }
          : isFlow
          ? { fill: 'var(--chip-bg)', fillOpacity: 0.98, stroke: 'var(--primary)', strokeWidth: 1 }
          : undefined,
        labelBgPadding: isSel || isSpliceArmed ? ([10, 5] as [number, number]) : ([6, 3] as [number, number]),
        labelBgBorderRadius: isSel || isSpliceArmed ? 8 : 6,
      });
    }
    return rawEdges;
  }, [graph.edges, nodeToCollapsedGroupId, renderedIdSet, selectedEdgeId, flowHighlightEdgeIds, simTrace, simEdgeSet, edgeSpliceHover]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);
  nodesRef.current = nodes;

  // Intercept single regular node drag position changes for silky 60fps magnetic snap & alignment guide lines
  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (isEditMode && changes.length === 1) {
        const ch = changes[0];
        if (ch.type === 'position') {
          if (
            ch.dragging === true &&
            ch.position &&
            !altPressedRef.current &&
            !spliceHoverRef.current &&
            !groupById.has(ch.id) &&
            !nodeToGroupId.has(ch.id) &&
            !lockedSet.has(ch.id)
          ) {
            const curRf = nodesRef.current.find((n) => n.id === ch.id);
            const w = curRf?.measured?.width ?? DEFAULT_CARD_W;
            const h = curRf?.measured?.height ?? DEFAULT_CARD_H;
            const others: RectNode[] = [];
            for (const rn of nodesRef.current) {
              if (rn.id === ch.id || rn.type === 'wiseGroupFrame') continue;
              others.push({
                id: rn.id,
                x: rn.position.x,
                y: rn.position.y,
                w: rn.measured?.width ?? DEFAULT_CARD_W,
                h: rn.measured?.height ?? DEFAULT_CARD_H,
              });
            }
            const snapped = computeSnapPosition(
              { id: ch.id, x: ch.position.x, y: ch.position.y, w, h },
              others,
              7
            );
            ch.position = { x: snapped.x, y: snapped.y };
            lastSnappedPosRef.current = { id: ch.id, x: snapped.x, y: snapped.y };
            setSnapGuides(snapped.guides);
          } else if (ch.dragging === false) {
            // Pin final drag-end position change to the exact last snapped pixel (prevents XYDrag raw-pointer jump!)
            if (lastSnappedPosRef.current?.id === ch.id && ch.position) {
              ch.position = { x: lastSnappedPosRef.current.x, y: lastSnappedPosRef.current.y };
            }
            setSnapGuides({});
          } else if (ch.dragging === true) {
            lastSnappedPosRef.current = null;
          }
        }
      }
      onNodesChange(changes);
    },
    [isEditMode, groupById, nodeToGroupId, lockedSet, onNodesChange]
  );

  // Partial Alignment / Distribution for multi-selected nodes (respects locked nodes as fixed anchors!)
  const handleAlignSelectedNodes = useCallback(
    (nodeKeys: string[], action: AlignAction) => {
      if (!isEditMode || nodeKeys.length < 2) return;
      const items: RectNode[] = [];
      for (const key of nodeKeys) {
        const rf = nodesRef.current.find((n) => n.id === key);
        const model = graph.nodes.find((n) => n.key === key);
        if (!model) continue;
        const pos = rf?.position || visualPosRef.current[key] || { x: model.x * SCALE_X, y: model.y * SCALE_Y };
        items.push({
          id: key,
          x: pos.x,
          y: pos.y,
          w: rf?.measured?.width ?? DEFAULT_CARD_W,
          h: rf?.measured?.height ?? DEFAULT_CARD_H,
        });
      }
      const nextVisMap = computeAlignedVisualPositions(items, action);
      const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      for (const it of items) {
        const ownGid = nodeToGroupId.get(it.id);
        const ownGrp = ownGid ? groupById.get(ownGid) : undefined;
        if (lockedSet.has(it.id) || ownGrp?.nodeKeys.some((mk) => lockedSet.has(mk))) continue; // Never move locked nodes or locked groups!
        const nextVis = nextVisMap[it.id];
        const model = graph.nodes.find((n) => n.key === it.id);
        if (!nextVis || !model) continue;
        const baseVis = visualPosRef.current[it.id] ?? { x: model.x * SCALE_X, y: model.y * SCALE_Y };
        const fromX = Math.round(baseVis.x / SCALE_X);
        const fromY = Math.round(baseVis.y / SCALE_Y);
        const toX = Math.round(nextVis.x / SCALE_X);
        const toY = Math.round(nextVis.y / SCALE_Y);
        visualPosRef.current[it.id] = { x: nextVis.x, y: nextVis.y };
        lastModelCoordsRef.current[it.id] = { x: toX, y: toY };
        if (toX === fromX && toY === fromY) continue;
        moves.push({ key: it.id, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } });
      }
      if (moves.length > 0) {
        onMoveNodes(moves, `부분 줄맞춤 (${ALIGN_ACTION_LABELS[action]})`);
      }
    },
    [isEditMode, graph.nodes, lockedSet, nodeToGroupId, groupById, onMoveNodes]
  );

  useEffect(() => {
    if (isDraggingRef.current) return;
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return computedNodes.map((n) => {
        const old = prevById.get(n.id);
        return old?.measured ? { ...n, measured: old.measured } : n;
      });
    });
  }, [computedNodes, setNodes]);

  useEffect(() => {
    setEdges(computedEdges);
  }, [computedEdges, setEdges]);

  // Refresh React Flow cached handleBounds after newly mounted nodes or handleDir change
  useEffect(() => {
    const ids = nodes.map((n) => n.id);
    if (ids.length === 0) return;
    const raf = window.requestAnimationFrame(() => updateNodeInternals(ids));
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleDir, nodes.length, updateNodeInternals]);

  const focusNodeKeyRef = useRef<string | null>(focusNodeKey);
  focusNodeKeyRef.current = focusNodeKey;

  const centerOnNodeKey = useCallback(
    (key: string): boolean => {
      const renderId = nodeToCollapsedGroupId.get(key) || key;
      const target = nodesRef.current.find((n) => n.id === renderId);
      const pos = target?.position || visualPosRef.current[renderId] || visualPosRef.current[key];
      if (!pos) return false;
      // Offset center rightwards by half the Inspector width so the node lands dead-center in the visible canvas area
      const visOffsetX = inspectorOpen ? inspectorWidth / 2 : 0;
      setCenter(pos.x + 131 + visOffsetX, pos.y + 62, { zoom: 1.0, duration: 240 });
      return true;
    },
    [nodeToCollapsedGroupId, inspectorOpen, inspectorWidth, setCenter]
  );

  useEffect(() => {
    const t = window.setTimeout(() => {
      const pendingFocus = focusNodeKeyRef.current;
      if (pendingFocus && centerOnNodeKey(pendingFocus)) {
        return;
      }
      fitView({ padding: 0.14, duration: 220 });
    }, 120);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenarioIdKey, fitView, centerOnNodeKey]);

  // One-shot focus pan ONLY when focusNodeKey explicitly changes (with deferred retry for cross-tab jumps)
  useEffect(() => {
    if (!focusNodeKey) return;
    const t1 = window.setTimeout(() => {
      centerOnNodeKey(focusNodeKey);
    }, 140);
    const t2 = window.setTimeout(() => {
      centerOnNodeKey(focusNodeKey);
    }, 320);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [focusNodeKey, scenarioIdKey, centerOnNodeKey]);

  const runAutoLayout = useCallback(
    (mode: 'dagre-lr' | 'dagre-tb') => {
      const seedNodes: Node<WiseFlowNodeData>[] = graph.nodes.map((n) => {
        const curRf = nodesRef.current.find((rn) => rn.id === n.key);
        return {
          id: n.key,
          type: 'wiseNode',
          position: visualPosRef.current[n.key] || { x: n.x * SCALE_X, y: n.y * SCALE_Y },
          measured: curRf?.measured,
          data: { node: n, branchCount: 0, hasWarning: false, onPlayVoice, __origPos: { x: n.x, y: n.y } },
        };
      });
      const allEdges: Edge[] = graph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label,
      }));
      const laidOut = applyFlowLayout(seedNodes, allEdges, mode, edgeMetaById, lockedSet);
      const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      for (const ln of laidOut) {
        if (lockedSet.has(ln.id)) continue; // Strictly immutable position!
        const orig = graph.nodes.find((n) => n.key === ln.id);
        if (!orig) continue;
        const toX = Math.round(ln.position.x / SCALE_X);
        const toY = Math.round(ln.position.y / SCALE_Y);
        visualPosRef.current[ln.id] = { x: toX * SCALE_X, y: toY * SCALE_Y };
        moves.push({ key: ln.id, from: { x: orig.x, y: orig.y }, to: { x: toX, y: toY } });
      }
      setHandleDir(mode === 'dagre-lr' ? 'lr' : 'tb');
      if (isEditMode && moves.length > 0) {
        const lockNote = lockedSet.size > 0 ? ` · 잠금 ${lockedSet.size}개 고정` : '';
        onMoveNodes(moves, `${mode === 'dagre-lr' ? '자동 정렬 (좌우)' : '자동 정렬 (위아래)'}${lockNote}`);
      } else {
        // View-only visual rearrange without mutating model
        setNodes((prev) =>
          prev.map((rn) => {
            const grp = groupById.get(rn.id);
            if (grp) {
              const pts = grp.nodeKeys.map((k) => visualPosRef.current[k]).filter(Boolean);
              if (pts.length > 0) {
                if (grp.collapsed) {
                  return {
                    ...rn,
                    position: {
                      x: Math.round(pts.reduce((a, b) => a + b.x, 0) / pts.length),
                      y: Math.round(pts.reduce((a, b) => a + b.y, 0) / pts.length),
                    },
                  };
                }
                const minX = Math.min(...pts.map((p) => p.x));
                const minY = Math.min(...pts.map((p) => p.y));
                const maxX = Math.max(...pts.map((p) => p.x + DEFAULT_CARD_W));
                const maxY = Math.max(...pts.map((p) => p.y + DEFAULT_CARD_H));
                return {
                  ...rn,
                  position: { x: Math.round(minX - FRAME_PAD_X), y: Math.round(minY - FRAME_PAD_TOP) },
                  data: {
                    ...rn.data,
                    frameWidth: Math.round(maxX - minX + FRAME_PAD_X * 2),
                    frameHeight: Math.round(maxY - minY + FRAME_PAD_TOP + FRAME_PAD_BOTTOM),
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
    [graph.nodes, graph.edges, edgeMetaById, lockedSet, isEditMode, groupById, onMoveNodes, onPlayVoice, setNodes, fitView]
  );

  // Sync React Flow multi-selection (Left-drag marquee box or Ctrl+Click) without clobbering React Flow internal nodes
  const handleSelectionChange = useCallback(
    ({ nodes: selNodes }: OnSelectionChangeParams) => {
      // Exclude expanded frame wrapper when its member nodes are also marquee-selected
      const ids = selNodes.map((n) => n.id);
      multiSelectedRef.current = ids;
      setMultiSelectedIds((prev) => {
        if (prev.length === ids.length && prev.every((v, i) => v === ids[i])) return prev;
        return ids;
      });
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

  // Reset handle direction cleanly via effect whenever scenario reloads (never setState inside useMemo)
  useEffect(() => {
    setHandleDir('lr');
  }, [scenarioIdKey]);

  // Global Keyboard Shortcuts (ignored when canvas tab is hidden via keep-alive or when any modal is open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const wrap = canvasWrapRef.current;
      if (!wrap || wrap.getBoundingClientRect().width === 0) return;
      if (document.querySelector('.modal-backdrop')) return;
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
        if (inlineEdgeTarget) {
          setInlineEdgeTarget(null);
          return;
        }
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
        multiSelectedRef.current = [];
        setMultiSelectedIds([]);
        return;
      }

      if (!isEditMode || isEditableInput(e.target)) return;

      if (mod && key === 's') {
        e.preventDefault();
        if (isDirty && !savingDraft) {
          onRequestSave();
        }
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        let selKeys = getSelectedRegularNodeKeys();
        if (selKeys.length === 0 && selectedGroupId) {
          const grp = groupById.get(selectedGroupId);
          if (grp && !grp.nodeKeys.some((k) => lockedSet.has(k))) {
            selKeys = grp.nodeKeys;
          }
        }
        // Keep grouped nodes cohesive & never detach members of a locked group
        const expanded = new Set<string>();
        for (const k of selKeys) {
          const gid = nodeToGroupId.get(k);
          const grp = gid ? groupById.get(gid) : undefined;
          if (grp) {
            if (!grp.nodeKeys.some((mk) => lockedSet.has(mk))) {
              grp.nodeKeys.forEach((mk) => expanded.add(mk));
            }
          } else if (!lockedSet.has(k)) {
            expanded.add(k);
          }
        }
        selKeys = Array.from(expanded);
        if (selKeys.length > 0) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
          for (const k of selKeys) {
            const node = graph.nodes.find((n) => n.key === k);
            if (!node) continue;
            const baseVis = visualPosRef.current[k] ?? { x: node.x * SCALE_X, y: node.y * SCALE_Y };
            const fromX = Math.round(baseVis.x / SCALE_X);
            const fromY = Math.round(baseVis.y / SCALE_Y);
            const toX = fromX + dx;
            const toY = fromY + dy;
            const nextVis = { x: baseVis.x + dx * SCALE_X, y: baseVis.y + dy * SCALE_Y };
            visualPosRef.current[k] = nextVis;
            lastModelCoordsRef.current[k] = { x: toX, y: toY };
            moves.push({ key: k, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } });
          }
          if (moves.length > 0) {
            onMoveNodes(moves, '미세 이동');
          }
        }
        return;
      }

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
        } else if (selectedGroupId && selectedGroupMemberKey && multiSelectedIds.length <= 1) {
          e.preventDefault();
          onDeleteNodes([selectedGroupMemberKey]);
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
    isDirty,
    savingDraft,
    inlineEdgeTarget,
    contextMenu,
    searchOpen,
    selectedNodeKey,
    selectedGroupId,
    selectedGroupMemberKey,
    selectedEdgeId,
    multiSelectedIds,
    hasClipboard,
    lockedSet,
    graph.nodes,
    getSelectedRegularNodeKeys,
    onRequestSave,
    onMoveNodes,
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

  const handleConnectStart = useCallback(
    (evt: MouseEvent | TouchEvent, params: OnConnectStartParams) => {
      if (!isEditMode || !params.nodeId) return;
      didConnectRef.current = false;
      const pt = 'touches' in evt ? evt.touches[0] : evt;
      connectingFromRef.current = {
        nodeId: params.nodeId,
        handleType: params.handleType,
        startX: pt?.clientX ?? 0,
        startY: pt?.clientY ?? 0,
      };
    },
    [isEditMode]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!isEditMode || !conn.source || !conn.target) return;
      didConnectRef.current = true;
      onConnectEndpoints(conn.source, conn.target);
    },
    [isEditMode, onConnectEndpoints]
  );

  // Drop-to-Add (#1): Drag out-handle (>=22px) onto empty canvas -> open compact 10-node picker right at drop coordinates!
  const handleConnectEnd = useCallback(
    (evt: MouseEvent | TouchEvent, connectionState: FinalConnectionState) => {
      const origin = connectingFromRef.current;
      connectingFromRef.current = null;
      const alreadyConnected = didConnectRef.current || Boolean(connectionState?.isValid);
      didConnectRef.current = false;

      if (!isEditMode || isReconnectingRef.current || alreadyConnected) return;
      if (!origin || origin.handleType !== 'source') return;

      const targetEl = evt.target as HTMLElement | null;
      if (!targetEl || !targetEl.closest('.react-flow__renderer')) return;
      if (targetEl.closest('.react-flow__node') || targetEl.closest('.react-flow__handle')) return;

      const point = 'changedTouches' in evt ? evt.changedTouches[0] : evt;
      if (!point) return;
      const clientX = point.clientX;
      const clientY = point.clientY;
      // Ignore tiny accidental clicks on the handle dot
      if (Math.hypot(clientX - origin.startX, clientY - origin.startY) < 22) return;

      const fp = screenToFlowPosition({ x: clientX, y: clientY });
      const rawPos = {
        x: Math.round((fp.x - 16) / SCALE_X),
        y: Math.round((fp.y - 44) / SCALE_Y),
      };

      const grp = groupById.get(origin.nodeId);
      const srcNode = graph.nodes.find((n) => n.key === origin.nodeId);
      const sourceLabel = grp ? grp.name : srcNode ? `#${srcNode.key} ${srcNode.kind_label}` : `#${origin.nodeId}`;

      setInlineEdgeTarget(null);
      setContextMenu({
        kind: 'drop-connect',
        clientX,
        clientY,
        sourceId: origin.nodeId,
        sourceLabel,
        flowPos: rawPos,
      });
    },
    [isEditMode, screenToFlowPosition, groupById, graph.nodes]
  );

  // Edge Endpoint Reconnect (#2): Drag existing arrowhead/source anchor to another node while preserving branch metadata
  const handleReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (!isEditMode || !newConnection.source || !newConnection.target) return;
      onReconnectEdge(oldEdge.id, newConnection.source, newConnection.target);
    },
    [isEditMode, onReconnectEdge]
  );

  // Cohesive Multi-Node & Group (both Collapsed Card AND Expanded Frame + Members!) drag tracking
  const startDragTracking = useCallback(
    (list: Node[]) => {
      if (!isEditMode || list.length === 0) return;
      isDraggingRef.current = true;
      lastSnappedPosRef.current = null;
      const next: typeof dragStartRef.current = {};

      for (const dn of list) {
        if (!Number.isFinite(dn.position.x) || !Number.isFinite(dn.position.y)) continue;
        // If dragging either a Group (Frame or Card) OR a member belonging to a Group -> drag the ENTIRE Group together!
        const ownGrp = groupById.get(dn.id) || (nodeToGroupId.get(dn.id) ? groupById.get(nodeToGroupId.get(dn.id)!) : undefined);
        if (ownGrp) {
          const members = ownGrp.nodeKeys
            .map((k) => graph.nodes.find((n) => n.key === k))
            .filter((n): n is ScenarioNodeDto => Boolean(n))
            .map((m) => {
              const vp = visualPosRef.current[m.key] || { x: m.x * SCALE_X, y: m.y * SCALE_Y };
              return { key: m.key, modelX: m.x, modelY: m.y, visX: vp.x, visY: vp.y };
            });
          next[dn.id] = { flowX: dn.position.x, flowY: dn.position.y, groupId: ownGrp.id, members };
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
    [isEditMode, groupById, nodeToGroupId, graph.nodes]
  );

  // ---- Drag-Node-Over-Edge Dwell-to-Splice Helpers (120ms debounce -> 400ms charge -> 520ms armed!) ----
  const setDraggedNodeSpliceGlow = useCallback(
    (nodeKey: string | null, armed: boolean) => {
      setNodes((prev) => {
        let changed = false;
        const next = prev.map((rn) => {
          const curVal = Boolean((rn.data as Record<string, unknown>)?.isSpliceReady);
          const nextVal = Boolean(armed && nodeKey && rn.id === nodeKey);
          if (curVal === nextVal) return rn;
          changed = true;
          return { ...rn, data: { ...rn.data, isSpliceReady: nextVal } };
        });
        return changed ? next : prev;
      });
    },
    [setNodes]
  );

  const clearSpliceHover = useCallback(() => {
    const pend = pendingSpliceRef.current;
    if (pend) {
      if (pend.chargeTimer !== null) window.clearTimeout(pend.chargeTimer);
      if (pend.armTimer !== null) window.clearTimeout(pend.armTimer);
      pendingSpliceRef.current = null;
    }
    if (spliceHoverRef.current !== null) {
      spliceHoverRef.current = null;
      setEdgeSpliceHover(null);
      setDraggedNodeSpliceGlow(null, false);
    }
  }, [setDraggedNodeSpliceGlow]);

  useEffect(() => {
    return () => clearSpliceHover();
  }, [clearSpliceHover]);

  const sampleRenderedEdgePath = useCallback((edgeId: string): Array<{ x: number; y: number }> | null => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return null;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(edgeId) : edgeId.replace(/"/g, '\\"');
    const pathEl = wrap.querySelector(`[data-id="${escaped}"] .react-flow__edge-path`) as SVGPathElement | null;
    if (!pathEl || typeof pathEl.getTotalLength !== 'function') return null;
    const totalLen = pathEl.getTotalLength();
    if (!Number.isFinite(totalLen) || totalLen < 4) return null;
    const steps = 18;
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const pt = pathEl.getPointAtLength((totalLen * i) / steps);
      pts.push({ x: pt.x, y: pt.y });
    }
    return pts;
  }, []);

  // Live visual sync during drag:
  // 1) Cohesive expanded-group gliding
  // 2) Single standalone node hover-over-edge dwell-to-splice detection!
  const handleNodeDrag = useCallback(
    (_evt: unknown, primaryNode: Node, allDragged?: Node[]) => {
      if (!isEditMode) return;
      const start = dragStartRef.current[primaryNode.id];

      // Case A: Expanded group gliding
      if (start && start.groupId) {
        clearSpliceHover();
        const grp = groupById.get(start.groupId);
        if (!grp || grp.collapsed) return;

        const dx = primaryNode.position.x - start.flowX;
        const dy = primaryNode.position.y - start.flowY;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;

        const memberStartByKey = new Map(start.members.map((m) => [m.key, m]));
        const frameOrig = visualPosRef.current[grp.id];

        setNodes((prev) =>
          prev.map((rn) => {
            if (rn.id === primaryNode.id) return rn;
            if (rn.id === grp.id && frameOrig) {
              return { ...rn, position: { x: frameOrig.x + dx, y: frameOrig.y + dy } };
            }
            const ms = memberStartByKey.get(rn.id);
            if (ms) {
              return { ...rn, position: { x: ms.visX + dx, y: ms.visY + dy } };
            }
            return rn;
          })
        );
        return;
      }

      // Case B: Single standalone insertable node hovering over a visible active edge -> dwell-to-splice!
      if (allDragged && allDragged.length > 1) {
        clearSpliceHover();
        return;
      }
      if (groupById.has(primaryNode.id) || nodeToGroupId.has(primaryNode.id) || lockedSet.has(primaryNode.id)) {
        clearSpliceHover();
        return;
      }
      const draggedDto = graph.nodes.find((n) => n.key === primaryNode.id);
      if (!draggedDto || [0, 5, 6, 40].includes(draggedDto.tablekind)) {
        clearSpliceHover();
        return;
      }

      const rfById = new Map(nodesRef.current.map((n) => [n.id, n]));
      const candidates: EdgeCandidateGeom[] = [];
      for (const e of graph.edges) {
        if (!e.enabled) continue;
        if (e.source === primaryNode.id || e.target === primaryNode.id) continue;
        const projSrc = nodeToCollapsedGroupId.get(e.source) || e.source;
        const projDst = nodeToCollapsedGroupId.get(e.target) || e.target;
        if (projSrc === projDst && nodeToCollapsedGroupId.has(e.source)) continue;
        const srcRf = rfById.get(projSrc);
        const dstRf = rfById.get(projDst);
        if (!srcRf || !dstRf) continue;
        const sw = srcRf.measured?.width ?? DEFAULT_CARD_W;
        const sh = srcRf.measured?.height ?? DEFAULT_CARD_H;
        const dw = dstRf.measured?.width ?? DEFAULT_CARD_W;
        const dh = dstRf.measured?.height ?? DEFAULT_CARD_H;
        const sx = handleDir === 'lr' ? srcRf.position.x + sw : srcRf.position.x + sw / 2;
        const sy = handleDir === 'lr' ? srcRf.position.y + sh / 2 : srcRf.position.y + sh;
        const tx = handleDir === 'lr' ? dstRf.position.x : dstRf.position.x + dw / 2;
        const ty = handleDir === 'lr' ? dstRf.position.y + dh / 2 : dstRf.position.y;
        candidates.push({
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.label,
          sx,
          sy,
          tx,
          ty,
        });
      }

      const draggedRect: RectNode = {
        id: primaryNode.id,
        x: primaryNode.position.x,
        y: primaryNode.position.y,
        w: primaryNode.measured?.width ?? DEFAULT_CARD_W,
        h: primaryNode.measured?.height ?? DEFAULT_CARD_H,
      };
      const hit = findHoveredEdgeForNode(draggedRect, candidates, handleDir, sampleRenderedEdgePath);
      if (!hit) {
        clearSpliceHover();
        return;
      }

      const curPend = pendingSpliceRef.current;
      if (curPend && curPend.edgeId === hit.edgeId && curPend.draggedNodeKey === primaryNode.id) {
        // Same edge still hovered -> smoothly track anchor coordinates without resetting dwell timer
        if (spliceHoverRef.current && spliceHoverRef.current.edgeId === hit.edgeId) {
          const updated: EdgeSpliceHoverState = {
            ...spliceHoverRef.current,
            anchorX: hit.anchorX,
            anchorY: hit.anchorY,
          };
          spliceHoverRef.current = updated;
          setEdgeSpliceHover(updated);
        }
        return;
      }

      // Entered a new edge -> start 120ms silent debounce -> 400ms charge ring -> 520ms armed animation!
      clearSpliceHover();
      const baseHover: Omit<EdgeSpliceHoverState, 'phase'> = {
        edgeId: hit.edgeId,
        draggedNodeKey: primaryNode.id,
        sourceKey: hit.sourceKey,
        targetKey: hit.targetKey,
        edgeLabel: hit.edgeLabel,
        anchorX: hit.anchorX,
        anchorY: hit.anchorY,
      };
      const chargeTimer = window.setTimeout(() => {
        if (!isDraggingRef.current || pendingSpliceRef.current?.edgeId !== hit.edgeId) return;
        setSnapGuides({});
        const next: EdgeSpliceHoverState = { ...baseHover, phase: 'charging' };
        spliceHoverRef.current = next;
        setEdgeSpliceHover(next);
      }, 120);

      const armTimer = window.setTimeout(() => {
        if (!isDraggingRef.current || pendingSpliceRef.current?.edgeId !== hit.edgeId) return;
        setSnapGuides({});
        const prev = spliceHoverRef.current;
        const next: EdgeSpliceHoverState = {
          ...(prev || baseHover),
          phase: 'armed',
        };
        spliceHoverRef.current = next;
        setEdgeSpliceHover(next);
        setDraggedNodeSpliceGlow(primaryNode.id, true);
      }, 520);

      pendingSpliceRef.current = {
        edgeId: hit.edgeId,
        draggedNodeKey: primaryNode.id,
        chargeTimer,
        armTimer,
      };
    },
    [
      isEditMode,
      groupById,
      nodeToGroupId,
      nodeToCollapsedGroupId,
      lockedSet,
      graph.nodes,
      graph.edges,
      handleDir,
      sampleRenderedEdgePath,
      clearSpliceHover,
      setDraggedNodeSpliceGlow,
      setNodes,
    ]
  );

  const finishDragTracking = useCallback(
    (list: Node[]) => {
      isDraggingRef.current = false;
      setSnapGuides({});
      const snappedDrop = lastSnappedPosRef.current;
      lastSnappedPosRef.current = null;
      const armedSplice = spliceHoverRef.current?.phase === 'armed' ? { ...spliceHoverRef.current } : null;
      clearSpliceHover();

      if (!isEditMode || list.length === 0) {
        dragStartRef.current = {};
        return;
      }

      // If dropped while dwell-to-splice animation is ARMED -> atomically splice node into the edge!
      if (armedSplice && list.length === 1 && list[0].id === armedSplice.draggedNodeKey) {
        const dn = list[0];
        const start = dragStartRef.current[dn.id];
        const mem = start?.members?.[0];
        dragStartRef.current = {};
        if (mem && Number.isFinite(dn.position.x) && Number.isFinite(dn.position.y)) {
          const fromX = Math.round(mem.visX / SCALE_X);
          const fromY = Math.round(mem.visY / SCALE_Y);
          const toX = Math.round(dn.position.x / SCALE_X);
          const toY = Math.round(dn.position.y / SCALE_Y);
          const executedNow = onSpliceNodeOnEdge(
            armedSplice.edgeId,
            mem.key,
            { x: fromX, y: fromY },
            { x: toX, y: toY }
          );
          if (executedNow === false) {
            // Deferred to group-break confirmation modal: restore visual node position cleanly until confirmed
            setNodes((prev) =>
              prev.map((rn) => (rn.id === mem.key ? { ...rn, position: { x: mem.visX, y: mem.visY } } : rn))
            );
          } else {
            visualPosRef.current[mem.key] = { x: dn.position.x, y: dn.position.y };
            lastModelCoordsRef.current[mem.key] = { x: toX, y: toY };
          }
          return;
        }
      }
      const moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }> = [];
      const pinnedVisualUpdates = new Map<string, { x: number; y: number }>();
      const seenKeys = new Set<string>();
      let movedGroupName: string | undefined;

      for (const dn of list) {
        const effectiveX = snappedDrop && snappedDrop.id === dn.id ? snappedDrop.x : dn.position.x;
        const effectiveY = snappedDrop && snappedDrop.id === dn.id ? snappedDrop.y : dn.position.y;
        if (!Number.isFinite(effectiveX) || !Number.isFinite(effectiveY)) continue;
        const start = dragStartRef.current[dn.id];
        if (!start) continue;
        const dxFlow = effectiveX - start.flowX;
        const dyFlow = effectiveY - start.flowY;
        if (!Number.isFinite(dxFlow) || !Number.isFinite(dyFlow) || Math.hypot(dxFlow, dyFlow) < 1) continue;

        if (start.groupId) {
          const grp = groupById.get(start.groupId);
          if (grp?.nodeKeys.some((k) => lockedSet.has(k))) continue;
          if (grp) movedGroupName = grp.name;
          for (const mem of start.members) {
            if (seenKeys.has(mem.key) || lockedSet.has(mem.key)) continue;
            seenKeys.add(mem.key);
            const fromX = Math.round(mem.visX / SCALE_X);
            const fromY = Math.round(mem.visY / SCALE_Y);
            const nextVisX = mem.visX + dxFlow;
            const nextVisY = mem.visY + dyFlow;
            const toX = Math.round(nextVisX / SCALE_X);
            const toY = Math.round(nextVisY / SCALE_Y);
            visualPosRef.current[mem.key] = { x: nextVisX, y: nextVisY };
            lastModelCoordsRef.current[mem.key] = { x: toX, y: toY };
            if (toX !== fromX || toY !== fromY) {
              moves.push({ key: mem.key, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } });
            }
          }
        } else {
          const mem = start.members[0];
          if (!mem || seenKeys.has(mem.key) || lockedSet.has(mem.key)) continue;
          seenKeys.add(mem.key);
          const fromX = Math.round(mem.visX / SCALE_X);
          const fromY = Math.round(mem.visY / SCALE_Y);
          const toX = Math.round(effectiveX / SCALE_X);
          const toY = Math.round(effectiveY / SCALE_Y);
          // Preserve the EXACT snapped visual pixel (zero XYDrag raw-pointer jump & zero SCALE_X/Y rounding drift!)
          visualPosRef.current[mem.key] = { x: effectiveX, y: effectiveY };
          lastModelCoordsRef.current[mem.key] = { x: toX, y: toY };
          pinnedVisualUpdates.set(mem.key, { x: effectiveX, y: effectiveY });
          if (toX !== fromX || toY !== fromY) {
            moves.push({ key: mem.key, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } });
          }
        }
      }
      dragStartRef.current = {};
      if (pinnedVisualUpdates.size > 0) {
        setNodes((prev) =>
          prev.map((rn) => {
            const p = pinnedVisualUpdates.get(rn.id);
            return p ? { ...rn, position: p } : rn;
          })
        );
      }
      if (moves.length > 0) {
        const lbl = list.length === 1 && movedGroupName ? `그룹 이동 (${movedGroupName})` : undefined;
        onMoveNodes(moves, lbl);
      }
    },
    [isEditMode, groupById, lockedSet, clearSpliceHover, onSpliceNodeOnEdge, onMoveNodes, setNodes]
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

  const RIGHT_PAN_THRESHOLD_PX = 14;

  const openPaneMenuAt = useCallback(
    (clientX: number, clientY: number) => {
      if (!isEditMode) return;
      const selRegular = multiSelectedIds.filter((id) => !groupById.has(id));
      if (selRegular.length >= 2) {
        setContextMenu({ kind: 'selection', clientX, clientY, nodeKeys: selRegular });
        return;
      }
      const fp = screenToFlowPosition({ x: clientX, y: clientY });
      setContextMenu({
        kind: 'pane',
        clientX,
        clientY,
        flowPos: { x: Math.round(fp.x / SCALE_X), y: Math.round(fp.y / SCALE_Y) },
      });
    },
    [isEditMode, multiSelectedIds, groupById, screenToFlowPosition]
  );

  // Generous 14px click-pressure tolerance (#5): tiny hand jitter snaps viewport back and opens menu!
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

  const jumpToKey = (k: string) => {
    onSelectEdge(null);
    const grp = findGroupForNode(graph.groups, k);
    if (grp) {
      onSelectNode(null);
      onSelectGroup(grp.id, k);
    } else {
      onSelectGroup(null);
      onSelectNode(k);
    }
    const renderId = nodeToCollapsedGroupId.get(k) || k;
    const target = nodesRef.current.find((n) => n.id === renderId);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 62, { zoom: 1.0, duration: 240 });
    }
  };

  // Shift top-right controls left dynamically as the resizable Inspector drawer opens/resizes
  const rightOverlayInset = inspectorOpen ? inspectorWidth + 12 : 12;

  return (
    <div
      ref={canvasWrapRef}
      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}
      onMouseDownCapture={(e) => {
        if (e.button === 2) {
          rightDownPosRef.current = { x: e.clientX, y: e.clientY, viewport: getViewport() };
        }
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
        // Fallback for 1..14px click-pressure jitter where React Flow's d3-zoom skips onPaneContextMenu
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
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onSelectionChange={handleSelectionChange}
        onConnectStart={handleConnectStart}
        onConnect={handleConnect}
        onConnectEnd={handleConnectEnd}
        edgesReconnectable={isEditMode}
        reconnectRadius={12}
        onReconnectStart={() => {
          isReconnectingRef.current = true;
        }}
        onReconnect={handleReconnect}
        onReconnectEnd={() => {
          window.setTimeout(() => {
            isReconnectingRef.current = false;
          }, 0);
        }}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onSelectionDragStart={handleSelectionDragStart}
        onSelectionDragStop={handleSelectionDragStop}
        onNodeClick={(evt, rfNode) => {
          setContextMenu(null);
          setInlineEdgeTarget(null);
          if (evt.ctrlKey || evt.metaKey) return;
          multiSelectedRef.current = [];
          setMultiSelectedIds([]);
          onSelectEdge(null);
          if (groupById.has(rfNode.id)) {
            onSelectNode(null);
            onSelectGroup(rfNode.id, null);
          } else {
            const parentGrpId = nodeToGroupId.get(rfNode.id);
            if (parentGrpId) {
              // Member inside an expanded group -> open GroupInspector directly on that member!
              onSelectNode(null);
              onSelectGroup(parentGrpId, rfNode.id);
            } else {
              onSelectGroup(null);
              onSelectNode(rfNode.id);
            }
          }
        }}
        onEdgeClick={(_e, edge) => {
          setContextMenu(null);
          setInlineEdgeTarget(null);
          onSelectNode(null);
          onSelectGroup(null);
          onSelectEdge(edge.id);
        }}
        onEdgeDoubleClick={(evt, rfEdge) => {
          if (!isEditMode) return;
          evt.preventDefault();
          evt.stopPropagation();
          const ed = graph.edges.find((item) => item.id === rfEdge.id);
          if (!ed) return;
          const srcNode = graph.nodes.find((n) => n.key === ed.source) || null;
          setContextMenu(null);
          onSelectNode(null);
          onSelectGroup(null);
          onSelectEdge(ed.id);
          setInlineEdgeTarget({
            edge: ed,
            sourceNode: srcNode,
            clientX: evt.clientX,
            clientY: evt.clientY,
          });
        }}
        onPaneClick={() => {
          setContextMenu(null);
          setInlineEdgeTarget(null);
          onSelectNode(null);
          onSelectGroup(null);
          onSelectEdge(null);
          multiSelectedRef.current = [];
          setMultiSelectedIds([]);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          openPaneMenuAt(e.clientX, e.clientY);
        }}
        onNodeContextMenu={(e, rfNode) => {
          e.preventDefault();
          if (wasRightPanDrag(e.clientX, e.clientY)) return;
          if (!isEditMode) return;
          const selRegular = multiSelectedIds.filter((id) => !groupById.has(id));
          if (selRegular.length >= 2 && selRegular.includes(rfNode.id)) {
            setContextMenu({ kind: 'selection', clientX: e.clientX, clientY: e.clientY, nodeKeys: selRegular });
            return;
          }
          const directGrp = groupById.get(rfNode.id);
          if (directGrp) {
            setContextMenu({ kind: 'group', clientX: e.clientX, clientY: e.clientY, group: directGrp });
            return;
          }
          const parentGrpId = nodeToGroupId.get(rfNode.id);
          if (parentGrpId) {
            const pg = groupById.get(parentGrpId);
            if (pg) {
              setContextMenu({ kind: 'group', clientX: e.clientX, clientY: e.clientY, group: pg });
              return;
            }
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
        // Right-drag = Pan (both modes); Left-drag = Marquee multi-select (flow-trace in View Mode, group/move in Edit Mode); Ctrl+Click = Multi-select
        panOnDrag={[2]}
        selectionOnDrag={true}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Control', 'Meta']}
        nodesConnectable={isEditMode}
        nodesDraggable={isEditMode}
        elementsSelectable={true}
        connectionRadius={45}
        connectionLineStyle={{ stroke: 'var(--primary)', strokeWidth: 2.6 }}
        deleteKeyCode={null}
        fitView={!focusNodeKey}
        minZoom={0.12}
        maxZoom={2.2}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} color="var(--border)" />
        <SnapGuideOverlay guides={snapGuides} />
        <EdgeSpliceOverlay hover={edgeSpliceHover} />
        <MiniMap
          pannable
          zoomable
          bgColor={isDark ? '#141726' : '#ffffff'}
          maskColor={isDark ? 'rgba(9, 12, 22, 0.72)' : 'rgba(243, 244, 250, 0.72)'}
          style={{ width: 146, height: 96 }}
          nodeColor={(n) => {
            if (n.type === 'wiseGroupFrame') return isDark ? 'rgba(167,139,250,0.28)' : 'rgba(124,58,237,0.16)';
            if (n.type === 'wiseGroupNode') return isDark ? '#a78bfa' : '#7c3aed';
            const d = n.data as unknown as WiseFlowNodeData | undefined;
            if (d?.node?.is_orphan) return isDark ? '#64748b' : '#94a3b8';
            if (d?.hasWarning) return isDark ? '#fcd34d' : '#d97706';
            return isDark ? '#7265ff' : '#5b4ef5';
          }}
        />
      </ReactFlow>

      {/* Unified Inside-Canvas Top Overlay Strip (3-column grid: Left Alignment/Search, Center Prominent Edit OR Edit-Mode Undo/Redo, Right Save/Exit) */}
      <div
        style={{
          position: 'absolute',
          top: 10,
          left: 10,
          right: rightOverlayInset,
          zIndex: 16,
          pointerEvents: 'none',
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
          alignItems: 'center',
          gap: 8,
          transition: 'right 160ms ease',
        }}
      >
        {/* Top-Left (#6): Alignment on the LEFT, Search on the RIGHT, no duplicate viewport controls! */}
        <div style={{ justifySelf: 'start', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, pointerEvents: 'auto', minWidth: 0 }}>
          {/* Alignment + Orphan Visibility */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              padding: '2px 5px',
              height: 28,
              borderRadius: 8,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: 'var(--muted)',
                padding: '0 3px',
                userSelect: 'none',
              }}
            >
              정렬
            </span>
            <button
              type="button"
              className="studio-btn is-sm is-icon wise-icon-tooltip"
              data-tip="좌우 정렬"
              aria-label="좌우 정렬"
              style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
              onClick={() => runAutoLayout('dagre-lr')}
            >
              <MoveHorizontal size={13} />
            </button>
            <button
              type="button"
              className="studio-btn is-sm is-icon wise-icon-tooltip"
              data-tip="위아래 정렬"
              aria-label="위아래 정렬"
              style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
              onClick={() => runAutoLayout('dagre-tb')}
            >
              <MoveVertical size={13} />
            </button>
            {lockedSet.size > 0 && (
              <>
                <div style={{ width: 1, height: 13, background: 'var(--border)', margin: '0 2px' }} />
                <span
                  className="mono"
                  title={`위치 잠금된 노드 ${lockedSet.size}개 (자동정렬 시 기준점으로 고정)`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '0 4px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: 'var(--primary)',
                    userSelect: 'none',
                  }}
                >
                  <Lock size={10.5} />
                  {lockedSet.size}
                </span>
              </>
            )}
            {orphanCount > 0 && (
              <>
                <div style={{ width: 1, height: 13, background: 'var(--border)', margin: '0 2px' }} />
                <button
                  type="button"
                  className="studio-btn is-sm mono"
                  style={{
                    border: 'none',
                    background: 'transparent',
                    height: 22,
                    padding: '0 5px',
                    fontSize: 10.5,
                    color: showOrphans ? 'var(--text)' : 'var(--muted)',
                  }}
                  onClick={onToggleOrphans}
                  title="고아 노드 표시 토글"
                >
                  {showOrphans ? <Eye size={11} /> : <EyeOff size={11} />}
                  고아 {orphanCount}
                </button>
              </>
            )}
          </div>

          {/* Search positioned to the RIGHT of Alignment */}
          {!searchOpen ? (
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ background: 'var(--surface)', boxShadow: 'var(--shadow-card)', height: 28, padding: '0 8px' }}
              onClick={() => {
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 20);
              }}
              title="노드 검색 (Ctrl+K)"
            >
              <Search size={12} />
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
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
                height: 28,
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
                  width: 126,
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

          {multiSelectedIds.length >= 2 && (
            <span className="pill pill-chip mono" style={{ height: 24, fontSize: 10.5, boxShadow: 'var(--shadow-card)' }}>
              {multiSelectedIds.length}개 선택
              {flowHighlightEdgeIds.size > 0 ? ` · 흐름 ${flowHighlightEdgeIds.size}선` : ''}
            </span>
          )}
        </div>

        {/* Top-Center Inside Editor: Prominent Enlarged Edit Button (View Mode, EDITOR/ADMIN only) OR Icon-Only Undo / Redo (Edit Mode) */}
        <div style={{ justifySelf: 'center', pointerEvents: 'auto' }}>
          {!isEditMode ? (
            canEdit ? (
              <button
                type="button"
                className="studio-btn is-primary"
                style={{
                  height: 38,
                  padding: '0 22px',
                  fontSize: 13.5,
                  fontWeight: 700,
                  borderRadius: 11,
                  gap: 7,
                  boxShadow: 'var(--shadow-hover)',
                }}
                onClick={onEnterEditMode}
              >
                <Edit3 size={15} />
                수정
              </button>
            ) : null
          ) : (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: '2px 4px',
                height: 28,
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
                style={{ border: 'none', background: 'transparent', width: 24, height: 22 }}
                disabled={!canUndo}
                onClick={onUndo}
              >
                <Undo2 size={14} />
              </button>
              <div style={{ width: 1, height: 13, background: 'var(--border)' }} />
              <button
                type="button"
                className="studio-btn is-sm is-icon wise-icon-tooltip"
                data-tip="다시실행"
                aria-label="다시실행"
                style={{ border: 'none', background: 'transparent', width: 24, height: 22 }}
                disabled={!canRedo}
                onClick={onRedo}
              >
                <Redo2 size={14} />
              </button>
            </div>
          )}
        </div>

        {/* Top-Right Inside Editor: Save / Exit to View Mode (Edit Mode Only) */}
        <div style={{ justifySelf: 'end', display: 'flex', alignItems: 'center', gap: 5, pointerEvents: isEditMode ? 'auto' : 'none' }}>
          {isEditMode && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: 2,
                borderRadius: 9,
                background: 'var(--surface)',
                border: '1px solid color-mix(in srgb, var(--primary) 35%, var(--border))',
                boxShadow: 'var(--shadow-hover)',
              }}
            >
              <button
                type="button"
                className="studio-btn is-sm is-primary"
                style={{ height: 26, padding: '0 9px', fontSize: 11.5, fontWeight: 700 }}
                disabled={savingDraft || !isDirty}
                onClick={onRequestSave}
              >
                <Save size={11} />
                {savingDraft ? '저장...' : '저장'}
                {isDirty && (
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: '#fde047',
                      display: 'inline-block',
                    }}
                  />
                )}
              </button>
              <button
                type="button"
                className="studio-btn is-sm"
                style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
                onClick={onRequestExitEditMode}
                title="편집 종료 후 조회 모드로 돌아가기"
              >
                <LogOut size={11} />
                조회로
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Unified Bottom-Left Viewport Controls (#6): Zoom In / Zoom Out / 100% / Fit View — ZERO duplication */}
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
          height: 32,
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
          style={{ border: 'none', background: 'transparent', width: 26, height: 24 }}
          onClick={() => zoomIn({ duration: 180 })}
        >
          <ZoomIn size={13} />
        </button>
        <button
          type="button"
          className="studio-btn is-sm is-icon wise-icon-tooltip is-top"
          data-tip="축소"
          aria-label="축소"
          style={{ border: 'none', background: 'transparent', width: 26, height: 24 }}
          onClick={() => zoomOut({ duration: 180 })}
        >
          <ZoomOut size={13} />
        </button>
        <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />
        <button
          type="button"
          className="studio-btn is-sm mono wise-icon-tooltip is-top"
          data-tip="원본 크기 (100%)"
          aria-label="원본 크기"
          style={{ border: 'none', background: 'transparent', height: 24, padding: '0 6px', fontSize: 11, fontWeight: 700 }}
          onClick={() => zoomTo(1, { duration: 200 })}
        >
          100%
        </button>
        <button
          type="button"
          className="studio-btn is-sm is-icon wise-icon-tooltip is-top"
          data-tip="전체 맞춤"
          aria-label="전체 맞춤"
          style={{ border: 'none', background: 'transparent', width: 26, height: 24 }}
          onClick={() => fitView({ padding: 0.14, duration: 220 })}
        >
          <Maximize size={12} />
        </button>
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
          onAddConnectedNodeAt={onAddConnectedNodeAt}
          onInsertNodeOnEdge={onInsertNodeOnEdge}
          onAlignSelectedNodes={handleAlignSelectedNodes}
          lockedNodeKeys={lockedSet}
          onToggleLockNodes={onToggleLockNodes}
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
            onSelectGroup(gid, null);
          }}
          onToggleGroupCollapse={handleGroupToggleCollapse}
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

      {/* Double-Click Inline Edge Label Editor (#6) */}
      {isEditMode && inlineEdgeTarget && (
        <EdgeInlineEditor
          target={inlineEdgeTarget}
          dnisList={dnisList}
          variables={variableItems}
          siteName={siteName}
          onCommit={onUpdateEdge}
          onClose={() => setInlineEdgeTarget(null)}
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
