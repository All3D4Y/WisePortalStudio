/**
 * Pure Command-Pattern Undo/Redo History Engine for WISE IVR Studio.
 *
 * Architectural guarantee:
 * Completely isolated from React Flow / AppShell / styling. Every canvas mutation
 * goes through an explicit `EditorCommand` (`execute` / `undo`) so Ctrl+Z, Ctrl+Y,
 * and Ctrl+Shift+Z work deterministically across node CRUD, edge CRUD, drag moves,
 * duplicates, pastes, property updates, auto-layout, and backup restores.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioNodeDto,
  ValidationWarningDto,
} from '../types/studio';
import {
  allocateNextEdgeIndex,
  allocateNextNodeKey,
  buildEdgeLabel,
  buildEdgeTag,
  recomputeGraphValidation,
} from './nodeFactory';

export interface EditorGraphState {
  scenario_flow: string;
  start_key: string | null;
  nodes: ScenarioNodeDto[];
  edges: ScenarioEdgeDto[];
  warnings: ValidationWarningDto[];
  start_err_defaults: Record<string, string>;
}

export interface EditorCommand {
  readonly label: string;
  execute(state: EditorGraphState): EditorGraphState;
  undo(state: EditorGraphState): EditorGraphState;
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function finalizeState(
  base: EditorGraphState,
  nodes: ScenarioNodeDto[],
  edges: ScenarioEdgeDto[],
  extras?: Partial<Pick<EditorGraphState, 'scenario_flow' | 'start_err_defaults'>>
): EditorGraphState {
  const { nodes: validatedNodes, warnings } = recomputeGraphValidation(nodes, edges, base.start_key);
  return {
    ...base,
    ...extras,
    nodes: validatedNodes,
    edges,
    warnings,
  };
}

// =====================================================================
// Concrete Atomic Commands (Command Pattern)
// =====================================================================

export class AddNodeCommand implements EditorCommand {
  readonly label: string;
  private readonly node: ScenarioNodeDto;
  private readonly initialEdge?: ScenarioEdgeDto;

  constructor(node: ScenarioNodeDto, initialEdge?: ScenarioEdgeDto) {
    this.node = deepClone(node);
    this.initialEdge = initialEdge ? deepClone(initialEdge) : undefined;
    this.label = `[${node.key}] ${node.kind_label} 추가`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const nextNodes = [...state.nodes, deepClone(this.node)];
    const nextEdges = this.initialEdge ? [...state.edges, deepClone(this.initialEdge)] : state.edges;
    return finalizeState(state, nextNodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextNodes = state.nodes.filter((n) => n.key !== this.node.key);
    const nextEdges = this.initialEdge
      ? state.edges.filter((e) => e.id !== this.initialEdge!.id)
      : state.edges.filter((e) => e.source !== this.node.key && e.target !== this.node.key);
    return finalizeState(state, nextNodes, nextEdges);
  }
}

export class DeleteNodesCommand implements EditorCommand {
  readonly label: string;
  private readonly keysToDelete: Set<string>;
  private snapshotNodes: Array<{ index: number; node: ScenarioNodeDto }> = [];
  private snapshotEdges: Array<{ index: number; edge: ScenarioEdgeDto }> = [];

  constructor(keys: string[], label?: string) {
    this.keysToDelete = new Set(keys);
    this.label = label || (keys.length === 1 ? `노드 [${keys[0]}] 삭제` : `노드 ${keys.length}개 삭제`);
  }

  execute(state: EditorGraphState): EditorGraphState {
    // Protect START4 (tablekind=0) from deletion
    const allowedKeys = new Set(
      state.nodes
        .filter((n) => this.keysToDelete.has(n.key) && n.tablekind !== 0)
        .map((n) => n.key)
    );
    if (allowedKeys.size === 0) return state;

    this.snapshotNodes = [];
    state.nodes.forEach((n, index) => {
      if (allowedKeys.has(n.key)) this.snapshotNodes.push({ index, node: deepClone(n) });
    });
    this.snapshotEdges = [];
    state.edges.forEach((e, index) => {
      if (allowedKeys.has(e.source) || allowedKeys.has(e.target)) {
        this.snapshotEdges.push({ index, edge: deepClone(e) });
      }
    });

    const nextNodes = state.nodes.filter((n) => !allowedKeys.has(n.key));
    const nextEdges = state.edges.filter((e) => !allowedKeys.has(e.source) && !allowedKeys.has(e.target));
    return finalizeState(state, nextNodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextNodes = [...state.nodes];
    for (const item of this.snapshotNodes) {
      const pos = Math.min(item.index, nextNodes.length);
      nextNodes.splice(pos, 0, deepClone(item.node));
    }
    const nextEdges = [...state.edges];
    for (const item of this.snapshotEdges) {
      const pos = Math.min(item.index, nextEdges.length);
      nextEdges.splice(pos, 0, deepClone(item.edge));
    }
    return finalizeState(state, nextNodes, nextEdges);
  }
}

export class UpdateNodeCommand implements EditorCommand {
  readonly label: string;
  private readonly nodeKey: string;
  private readonly nextNode: ScenarioNodeDto;
  private prevNode: ScenarioNodeDto | null = null;

  constructor(nodeKey: string, nextNode: ScenarioNodeDto, label?: string) {
    this.nodeKey = nodeKey;
    this.nextNode = deepClone(nextNode);
    this.label = label || `[${nodeKey}] ${nextNode.kind_label} 수정`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const found = state.nodes.find((n) => n.key === this.nodeKey);
    if (!found) return state;
    this.prevNode = deepClone(found);
    const nextNodes = state.nodes.map((n) => (n.key === this.nodeKey ? deepClone(this.nextNode) : n));
    return finalizeState(state, nextNodes, state.edges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    if (!this.prevNode) return state;
    const restored = deepClone(this.prevNode);
    const nextNodes = state.nodes.map((n) => (n.key === this.nodeKey ? restored : n));
    return finalizeState(state, nextNodes, state.edges);
  }
}

export class MoveNodesCommand implements EditorCommand {
  readonly label: string;
  private readonly moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>;

  constructor(
    moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>,
    label?: string
  ) {
    this.moves = deepClone(moves);
    this.label = label || (moves.length === 1 ? `노드 [${moves[0].key}] 이동` : `노드 ${moves.length}개 배치 변경`);
  }

  execute(state: EditorGraphState): EditorGraphState {
    const map = new Map(this.moves.map((m) => [m.key, m.to]));
    const nextNodes = state.nodes.map((n) => {
      const to = map.get(n.key);
      return to ? { ...n, x: Math.round(to.x), y: Math.round(to.y) } : n;
    });
    return { ...state, nodes: nextNodes };
  }

  undo(state: EditorGraphState): EditorGraphState {
    const map = new Map(this.moves.map((m) => [m.key, m.from]));
    const nextNodes = state.nodes.map((n) => {
      const from = map.get(n.key);
      return from ? { ...n, x: Math.round(from.x), y: Math.round(from.y) } : n;
    });
    return { ...state, nodes: nextNodes };
  }
}

export class AddEdgeCommand implements EditorCommand {
  readonly label: string;
  private readonly edge: ScenarioEdgeDto;

  constructor(edge: ScenarioEdgeDto) {
    this.edge = deepClone(edge);
    this.label = `연결 추가 (#${edge.source} → #${edge.target})`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const nextEdges = [...state.edges, deepClone(this.edge)];
    return finalizeState(state, state.nodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextEdges = state.edges.filter((e) => e.id !== this.edge.id);
    return finalizeState(state, state.nodes, nextEdges);
  }
}

export class UpdateEdgeCommand implements EditorCommand {
  readonly label: string;
  private readonly edgeId: string;
  private readonly patch: Partial<ScenarioEdgeDto>;
  private prevEdge: ScenarioEdgeDto | null = null;

  constructor(edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) {
    this.edgeId = edgeId;
    this.patch = deepClone(patch);
    this.label = label || '분기 조건 수정';
  }

  execute(state: EditorGraphState): EditorGraphState {
    const found = state.edges.find((e) => e.id === this.edgeId);
    if (!found) return state;
    this.prevEdge = deepClone(found);
    const merged: ScenarioEdgeDto = { ...found, ...deepClone(this.patch) };
    merged.tag = buildEdgeTag(merged.tag_type, merged.tag_index, merged.tag_value);
    merged.label = buildEdgeLabel(merged.tag_type, merged.tag_value, merged.text, merged.condition_expr);
    if (merged.tag_type === 'C') {
      merged.condition = merged.condition_expr
        ? `${merged.text || merged.condition_expr}|||||||${merged.condition_expr}|`
        : '';
    }
    const nextEdges = state.edges.map((e) => (e.id === this.edgeId ? merged : e));
    return finalizeState(state, state.nodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    if (!this.prevEdge) return state;
    const restored = deepClone(this.prevEdge);
    const nextEdges = state.edges.map((e) => (e.id === this.edgeId ? restored : e));
    return finalizeState(state, state.nodes, nextEdges);
  }
}

export class DeleteEdgesCommand implements EditorCommand {
  readonly label: string;
  private readonly ids: Set<string>;
  private snapshot: Array<{ index: number; edge: ScenarioEdgeDto }> = [];

  constructor(edgeIds: string[]) {
    this.ids = new Set(edgeIds);
    this.label = edgeIds.length === 1 ? '연결선 삭제' : `연결선 ${edgeIds.length}개 삭제`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    this.snapshot = [];
    state.edges.forEach((e, index) => {
      if (this.ids.has(e.id)) this.snapshot.push({ index, edge: deepClone(e) });
    });
    if (this.snapshot.length === 0) return state;
    const nextEdges = state.edges.filter((e) => !this.ids.has(e.id));
    return finalizeState(state, state.nodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextEdges = [...state.edges];
    for (const item of this.snapshot) {
      const pos = Math.min(item.index, nextEdges.length);
      nextEdges.splice(pos, 0, deepClone(item.edge));
    }
    return finalizeState(state, state.nodes, nextEdges);
  }
}

export class InsertNodesBatchCommand implements EditorCommand {
  readonly label: string;
  readonly insertedKeys: string[];
  private readonly addedNodes: ScenarioNodeDto[];
  private readonly addedEdges: ScenarioEdgeDto[];

  constructor(nodes: ScenarioNodeDto[], edges: ScenarioEdgeDto[], label: string) {
    this.addedNodes = deepClone(nodes);
    this.addedEdges = deepClone(edges);
    this.insertedKeys = nodes.map((n) => n.key);
    this.label = label;
  }

  execute(state: EditorGraphState): EditorGraphState {
    return finalizeState(
      state,
      [...state.nodes, ...deepClone(this.addedNodes)],
      [...state.edges, ...deepClone(this.addedEdges)]
    );
  }

  undo(state: EditorGraphState): EditorGraphState {
    const rmNodes = new Set(this.insertedKeys);
    const rmEdges = new Set(this.addedEdges.map((e) => e.id));
    return finalizeState(
      state,
      state.nodes.filter((n) => !rmNodes.has(n.key)),
      state.edges.filter((e) => !rmEdges.has(e.id))
    );
  }
}

export class UpdateStartErrCommand implements EditorCommand {
  readonly label = '전역 오류(ERR) 설정 수정';
  private readonly nextErr: Record<string, string>;
  private prevErr: Record<string, string> = {};

  constructor(nextErr: Record<string, string>) {
    this.nextErr = { ...nextErr };
  }

  execute(state: EditorGraphState): EditorGraphState {
    this.prevErr = { ...state.start_err_defaults };
    return { ...state, start_err_defaults: { ...this.nextErr } };
  }

  undo(state: EditorGraphState): EditorGraphState {
    return { ...state, start_err_defaults: { ...this.prevErr } };
  }
}

export class ReplaceGraphSnapshotCommand implements EditorCommand {
  readonly label: string;
  private readonly nextState: EditorGraphState;
  private prevState: EditorGraphState | null = null;

  constructor(nextState: EditorGraphState, label: string) {
    this.nextState = deepClone(nextState);
    this.label = label;
  }

  execute(state: EditorGraphState): EditorGraphState {
    this.prevState = deepClone(state);
    return finalizeState(this.nextState, deepClone(this.nextState.nodes), deepClone(this.nextState.edges), {
      scenario_flow: this.nextState.scenario_flow,
      start_err_defaults: deepClone(this.nextState.start_err_defaults),
    });
  }

  undo(_state: EditorGraphState): EditorGraphState {
    return this.prevState ? deepClone(this.prevState) : _state;
  }
}

// =====================================================================
// Helper: Build cloned nodes & internal edges for Duplicate / Paste
// =====================================================================

export function buildClonedBatch(
  sourceNodes: ScenarioNodeDto[],
  sourceEdges: ScenarioEdgeDto[],
  currentNodes: ScenarioNodeDto[],
  currentEdges: ScenarioEdgeDto[],
  offsetOrAnchor: { mode: 'offset'; dx: number; dy: number } | { mode: 'anchor'; x: number; y: number }
): { nodes: ScenarioNodeDto[]; edges: ScenarioEdgeDto[] } {
  const copyable = sourceNodes.filter((n) => n.tablekind !== 0);
  if (copyable.length === 0) return { nodes: [], edges: [] };

  const minX = Math.min(...copyable.map((n) => n.x));
  const minY = Math.min(...copyable.map((n) => n.y));

  const virtualNodes = [...currentNodes];
  const keyMap = new Map<string, string>();
  const clonedNodes: ScenarioNodeDto[] = [];

  for (const src of copyable) {
    const newKey = allocateNextNodeKey(virtualNodes);
    keyMap.set(src.key, newKey);
    const cloned = deepClone(src);
    cloned.key = newKey;
    cloned.tabletext = cloned.tabletext.replace(/^\[\d+\]/, `[${newKey}]`);
    if (cloned.common) {
      cloned.common.itemkey = newKey;
      cloned.common.itemname = cloned.tabletext;
    }
    if (offsetOrAnchor.mode === 'offset') {
      cloned.x = Math.round(src.x + offsetOrAnchor.dx);
      cloned.y = Math.round(src.y + offsetOrAnchor.dy);
    } else {
      cloned.x = Math.round(offsetOrAnchor.x + (src.x - minX));
      cloned.y = Math.round(offsetOrAnchor.y + (src.y - minY));
    }
    cloned.raw_xml = '';
    clonedNodes.push(cloned);
    virtualNodes.push(cloned);
  }

  let nextIdx = allocateNextEdgeIndex(currentEdges);
  const clonedEdges: ScenarioEdgeDto[] = [];
  for (const e of sourceEdges) {
    const newSrc = keyMap.get(e.source);
    const newDst = keyMap.get(e.target);
    if (newSrc && newDst) {
      const idxStr = String(nextIdx++);
      const ce = deepClone(e);
      ce.id = `e-${newSrc}-${newDst}-${idxStr}-${Math.random().toString(36).slice(2, 6)}`;
      ce.source = newSrc;
      ce.target = newDst;
      ce.tag_index = idxStr;
      ce.tag = buildEdgeTag(ce.tag_type, idxStr, ce.tag_value);
      ce.points = [];
      clonedEdges.push(ce);
    }
  }
  return { nodes: clonedNodes, edges: clonedEdges };
}

// =====================================================================
// React Hook: useScenarioEditor (Undo/Redo Stack + Clipboard + Dirty Tracking)
// =====================================================================

const MAX_HISTORY = 100;

interface HistoryBundle {
  present: EditorGraphState;
  undoStack: EditorCommand[];
  redoStack: EditorCommand[];
  savedIndex: number; // undoStack.length when matching baseline
}

function detailToGraphState(d: ScenarioDetailDto): EditorGraphState {
  return {
    scenario_flow: d.scenario_flow || '0',
    start_key: d.start_key,
    nodes: deepClone(d.nodes),
    edges: deepClone(d.edges),
    warnings: deepClone(d.warnings),
    start_err_defaults: { ...(d.start_err_defaults || {}) },
  };
}

export function useScenarioEditor(detail: ScenarioDetailDto | null) {
  const [bundle, setBundle] = useState<HistoryBundle | null>(() =>
    detail
      ? { present: detailToGraphState(detail), undoStack: [], redoStack: [], savedIndex: 0 }
      : null
  );
  const [clipboard, setClipboard] = useState<{ nodes: ScenarioNodeDto[]; edges: ScenarioEdgeDto[] } | null>(null);
  const baselineRef = useRef<EditorGraphState | null>(null);

  useEffect(() => {
    if (!detail) {
      setBundle(null);
      baselineRef.current = null;
      return;
    }
    const initial = detailToGraphState(detail);
    baselineRef.current = deepClone(initial);
    setBundle({
      present: initial,
      undoStack: [],
      redoStack: [],
      savedIndex: 0,
    });
  }, [detail]);

  const execute = useCallback((cmd: EditorCommand) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const nextPresent = cmd.execute(prev.present);
      if (nextPresent === prev.present) return prev;
      const nextUndo = [...prev.undoStack, cmd];
      let nextSaved = prev.savedIndex;
      if (nextUndo.length > MAX_HISTORY) {
        nextUndo.shift();
        nextSaved -= 1;
      }
      return {
        present: nextPresent,
        undoStack: nextUndo,
        redoStack: [],
        savedIndex: nextSaved,
      };
    });
  }, []);

  const undo = useCallback((): string | null => {
    let undoneLabel: string | null = null;
    setBundle((prev) => {
      if (!prev || prev.undoStack.length === 0) return prev;
      const cmd = prev.undoStack[prev.undoStack.length - 1];
      undoneLabel = cmd.label;
      return {
        present: cmd.undo(prev.present),
        undoStack: prev.undoStack.slice(0, -1),
        redoStack: [...prev.redoStack, cmd],
        savedIndex: prev.savedIndex,
      };
    });
    return undoneLabel;
  }, []);

  const redo = useCallback((): string | null => {
    let redoneLabel: string | null = null;
    setBundle((prev) => {
      if (!prev || prev.redoStack.length === 0) return prev;
      const cmd = prev.redoStack[prev.redoStack.length - 1];
      redoneLabel = cmd.label;
      return {
        present: cmd.execute(prev.present),
        undoStack: [...prev.undoStack, cmd],
        redoStack: prev.redoStack.slice(0, -1),
        savedIndex: prev.savedIndex,
      };
    });
    return redoneLabel;
  }, []);

  const resetToBaseline = useCallback(() => {
    if (!baselineRef.current) return;
    setBundle({
      present: deepClone(baselineRef.current),
      undoStack: [],
      redoStack: [],
      savedIndex: 0,
    });
  }, []);

  const copyNodes = useCallback(
    (keys: string[]): number => {
      if (!bundle || keys.length === 0) return 0;
      const keySet = new Set(keys);
      const picked = bundle.present.nodes.filter((n) => keySet.has(n.key) && n.tablekind !== 0);
      if (picked.length === 0) return 0;
      const pickedSet = new Set(picked.map((n) => n.key));
      const internalEdges = bundle.present.edges.filter((e) => pickedSet.has(e.source) && pickedSet.has(e.target));
      setClipboard({ nodes: deepClone(picked), edges: deepClone(internalEdges) });
      return picked.length;
    },
    [bundle]
  );

  const present = bundle?.present ?? null;
  const undoStack = bundle?.undoStack ?? [];
  const redoStack = bundle?.redoStack ?? [];
  const isDirty = bundle ? bundle.undoStack.length !== bundle.savedIndex : false;

  return {
    graph: present,
    isDirty,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undoCount: undoStack.length,
    redoCount: redoStack.length,
    undoLabel: undoStack.length > 0 ? undoStack[undoStack.length - 1].label : null,
    redoLabel: redoStack.length > 0 ? redoStack[redoStack.length - 1].label : null,
    clipboard,
    execute,
    undo,
    redo,
    resetToBaseline,
    copyNodes,
  };
}
