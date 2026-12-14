/**
 * Pure Command-Pattern Undo/Redo History Engine for WISE IVR Studio.
 *
 * Supports atomic Undo/Redo across:
 * - Node CRUD, Multi-Node Drag Move, Duplicate, Copy/Paste
 * - Edge CRUD, Branch Editing
 * - Visual Node Groups (Group, Ungroup, Move Group, Duplicate/Copy/Delete Group,
 *   and Composite Ungroup+Mutate when editing internal group connections)
 * - Flow Presets instantiation
 * - Backup Snapshot restoration
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioGroupMeta,
  ScenarioNodeDto,
  ScenarioPresetDto,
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
  groups: ScenarioGroupMeta[];
  lockedNodeKeys: string[];
  warnings: ValidationWarningDto[];
  start_err_defaults: Record<string, string>;
}

export interface EditorCommand {
  readonly label: string;
  execute(state: EditorGraphState): EditorGraphState;
  undo(state: EditorGraphState): EditorGraphState;
}

export interface EditorClipboard {
  nodes: ScenarioNodeDto[];
  edges: ScenarioEdgeDto[];
  groupName?: string;
  sourceFileName?: string;
}

const CLIPBOARD_STORAGE_KEY = 'wise_ivr_editor_clipboard_v1';
const CLIPBOARD_EVENT_NAME = 'wise-editor-clipboard-updated';

function readPersistedClipboard(): EditorClipboard | null {
  try {
    const raw = window.localStorage.getItem(CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EditorClipboard;
    if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedClipboard(clip: EditorClipboard | null): void {
  try {
    if (!clip || clip.nodes.length === 0) {
      window.localStorage.removeItem(CLIPBOARD_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify(clip));
    }
    window.dispatchEvent(new Event(CLIPBOARD_EVENT_NAME));
  } catch {
    // ignore storage quota errors
  }
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function finalizeState(
  base: EditorGraphState,
  nodes: ScenarioNodeDto[],
  edges: ScenarioEdgeDto[],
  extras?: Partial<Pick<EditorGraphState, 'scenario_flow' | 'start_err_defaults' | 'groups' | 'lockedNodeKeys'>>
): EditorGraphState {
  const { nodes: validatedNodes, warnings } = recomputeGraphValidation(nodes, edges, base.start_key);
  const keySet = new Set(validatedNodes.map((n) => n.key));
  const rawGroups = extras?.groups ?? base.groups;
  // Prune deleted keys from groups and drop groups with < 2 valid members
  const cleanGroups = rawGroups
    .map((g) => ({ ...g, nodeKeys: g.nodeKeys.filter((k) => keySet.has(k)) }))
    .filter((g) => g.nodeKeys.length >= 2);
  const rawLocked = extras?.lockedNodeKeys ?? base.lockedNodeKeys ?? [];
  const cleanLocked = Array.from(new Set(rawLocked.filter((k) => keySet.has(k))));

  return {
    ...base,
    ...extras,
    nodes: validatedNodes,
    edges,
    groups: cleanGroups,
    lockedNodeKeys: cleanLocked,
    warnings,
  };
}

/** Find the group containing a given nodeKey, if any. */
export function findGroupForNode(groups: ScenarioGroupMeta[], nodeKey: string): ScenarioGroupMeta | undefined {
  return groups.find((g) => g.nodeKeys.includes(nodeKey));
}

/** Return true if both endpoints of an edge belong to the SAME group. */
export function findSharedGroupForEdge(
  groups: ScenarioGroupMeta[],
  sourceKey: string,
  targetKey: string
): ScenarioGroupMeta | undefined {
  const gs = findGroupForNode(groups, sourceKey);
  if (!gs) return undefined;
  return gs.nodeKeys.includes(targetKey) ? gs : undefined;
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
  private snapshotGroups: ScenarioGroupMeta[] = [];
  private snapshotLockedKeys: string[] = [];

  constructor(keys: string[], label?: string) {
    this.keysToDelete = new Set(keys);
    this.label = label || (keys.length === 1 ? `노드 [${keys[0]}] 삭제` : `노드 ${keys.length}개 삭제`);
  }

  execute(state: EditorGraphState): EditorGraphState {
    const allowedKeys = new Set(
      state.nodes
        .filter((n) => this.keysToDelete.has(n.key) && n.tablekind !== 0)
        .map((n) => n.key)
    );
    if (allowedKeys.size === 0) return state;

    this.snapshotGroups = deepClone(state.groups);
    this.snapshotLockedKeys = state.lockedNodeKeys.filter((k) => allowedKeys.has(k));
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
    const restoredLocked = Array.from(new Set([...state.lockedNodeKeys, ...this.snapshotLockedKeys]));
    return finalizeState(state, nextNodes, nextEdges, {
      groups: deepClone(this.snapshotGroups),
      lockedNodeKeys: restoredLocked,
    });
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
    this.label = label || (moves.length === 1 ? `노드 [${moves[0].key}] 이동` : `노드 ${moves.length}개 이동`);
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
      const expr = (merged.condition_expr || '').trim();
      const lbl = (merged.text || expr).trim();
      if (!expr) {
        merged.condition = '';
      } else {
        const prevParts = (found.condition || '').split('|');
        if (prevParts.length >= 8 && prevParts[7].trim() === expr) {
          const patched = [...prevParts];
          patched[0] = lbl;
          merged.condition = patched.join('|');
        } else {
          const m = expr.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(==|!=|>=|<=|>|<)\s*(?:'([^']*)'|(-?\d+(?:\.\d+)?))$/);
          if (m) {
            const varName = m[1];
            const op = m[2];
            const val = m[3] !== undefined ? m[3] : m[4] || '';
            const p2 = prevParts.length >= 8 ? prevParts[2] : '';
            const p3 = prevParts.length >= 8 ? prevParts[3] : '0';
            const p4 = prevParts.length >= 8 ? prevParts[4] : '0';
            const tail = prevParts.length > 8 ? prevParts.slice(8).join('|') : '';
            merged.condition = `${lbl}|${varName}|${p2}|${p3}|${p4}|${op}|${val}|${expr}|${tail}`;
          } else if (prevParts.length >= 8) {
            const patched = [...prevParts];
            patched[0] = lbl;
            patched[7] = expr;
            merged.condition = patched.join('|');
          } else {
            merged.condition = `${lbl}|||||||${expr}|`;
          }
        }
      }
    } else if (merged.condition) {
      merged.condition = '';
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

/**
 * Atomic split of an existing edge (A -> B) by inserting a new node N midway:
 *   - Replaces A -> B with A -> N (preserving A -> B's branch condition/label/enabled)
 *   - Adds N -> B as a fresh smart continuation edge
 * 100% Undoable back to the exact original edge at its original index.
 */
export class InsertNodeOnEdgeCommand implements EditorCommand {
  readonly label: string;
  private readonly originalEdgeId: string;
  private readonly insertedNode: ScenarioNodeDto;
  private readonly incomingEdge: ScenarioEdgeDto;
  private readonly outgoingEdge: ScenarioEdgeDto;
  private snapshotOriginal: { index: number; edge: ScenarioEdgeDto } | null = null;

  constructor(
    originalEdgeId: string,
    insertedNode: ScenarioNodeDto,
    incomingEdge: ScenarioEdgeDto,
    outgoingEdge: ScenarioEdgeDto
  ) {
    this.originalEdgeId = originalEdgeId;
    this.insertedNode = deepClone(insertedNode);
    this.incomingEdge = deepClone(incomingEdge);
    this.outgoingEdge = deepClone(outgoingEdge);
    this.label = `선 중간에 [${insertedNode.key}] ${insertedNode.kind_label} 삽입`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const idx = state.edges.findIndex((e) => e.id === this.originalEdgeId);
    if (idx < 0) return state;
    this.snapshotOriginal = { index: idx, edge: deepClone(state.edges[idx]) };
    const nextNodes = [...state.nodes, deepClone(this.insertedNode)];
    const nextEdges = [...state.edges];
    nextEdges.splice(idx, 1, deepClone(this.incomingEdge), deepClone(this.outgoingEdge));
    return finalizeState(state, nextNodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextNodes = state.nodes.filter((n) => n.key !== this.insertedNode.key);
    const nextEdges = state.edges.filter(
      (e) => e.id !== this.incomingEdge.id && e.id !== this.outgoingEdge.id && e.source !== this.insertedNode.key && e.target !== this.insertedNode.key
    );
    if (this.snapshotOriginal) {
      const pos = Math.min(this.snapshotOriginal.index, nextEdges.length);
      nextEdges.splice(pos, 0, deepClone(this.snapshotOriginal.edge));
    }
    return finalizeState(state, nextNodes, nextEdges);
  }
}

/**
 * Atomic drag-and-drop splice of an EXISTING node N onto an edge (A -> B):
 *   - Moves N to its dropped coordinates
 *   - Replaces A -> B with A -> N (preserving original branch condition/label) + N -> B
 * 100% Undoable back to N's previous position and the exact original edge A -> B.
 */
export class SpliceExistingNodeOnEdgeCommand implements EditorCommand {
  readonly label: string;
  private readonly originalEdgeId: string;
  private readonly nodeKey: string;
  private readonly fromPos: { x: number; y: number };
  private readonly toPos: { x: number; y: number };
  private readonly incomingEdge: ScenarioEdgeDto;
  private readonly outgoingEdge: ScenarioEdgeDto | null;
  private snapshotOriginal: { index: number; edge: ScenarioEdgeDto } | null = null;

  constructor(
    originalEdgeId: string,
    nodeKey: string,
    nodeLabel: string,
    fromPos: { x: number; y: number },
    toPos: { x: number; y: number },
    incomingEdge: ScenarioEdgeDto,
    outgoingEdge: ScenarioEdgeDto | null
  ) {
    this.originalEdgeId = originalEdgeId;
    this.nodeKey = nodeKey;
    this.fromPos = { ...fromPos };
    this.toPos = { ...toPos };
    this.incomingEdge = deepClone(incomingEdge);
    this.outgoingEdge = outgoingEdge ? deepClone(outgoingEdge) : null;
    this.label = `연결선 사이에 [${nodeKey}] ${nodeLabel} 삽입`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const idx = state.edges.findIndex((e) => e.id === this.originalEdgeId);
    if (idx < 0) return state;
    this.snapshotOriginal = { index: idx, edge: deepClone(state.edges[idx]) };
    const nextNodes = state.nodes.map((n) =>
      n.key === this.nodeKey ? { ...n, x: Math.round(this.toPos.x), y: Math.round(this.toPos.y) } : n
    );
    const nextEdges = [...state.edges];
    const replacement = this.outgoingEdge
      ? [deepClone(this.incomingEdge), deepClone(this.outgoingEdge)]
      : [deepClone(this.incomingEdge)];
    nextEdges.splice(idx, 1, ...replacement);
    return finalizeState(state, nextNodes, nextEdges);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const nextNodes = state.nodes.map((n) =>
      n.key === this.nodeKey ? { ...n, x: Math.round(this.fromPos.x), y: Math.round(this.fromPos.y) } : n
    );
    const rmIds = new Set<string>([this.incomingEdge.id]);
    if (this.outgoingEdge) rmIds.add(this.outgoingEdge.id);
    const nextEdges = state.edges.filter((e) => !rmIds.has(e.id));
    if (this.snapshotOriginal) {
      const pos = Math.min(this.snapshotOriginal.index, nextEdges.length);
      nextEdges.splice(pos, 0, deepClone(this.snapshotOriginal.edge));
    }
    return finalizeState(state, nextNodes, nextEdges);
  }
}

/**
 * Atomic Position Lock / Unlock command for single node, multi-selection, or whole group.
 */
export class ToggleNodeLockCommand implements EditorCommand {
  readonly label: string;
  private readonly keys: string[];
  private readonly lock: boolean;
  private prevLocked: string[] = [];

  constructor(keys: string[], lock: boolean, label?: string) {
    this.keys = Array.from(new Set(keys));
    this.lock = lock;
    this.label =
      label ||
      (this.keys.length === 1
        ? `노드 [#${this.keys[0]}] 위치 ${lock ? '잠금' : '잠금 해제'}`
        : `노드 ${this.keys.length}개 위치 ${lock ? '잠금' : '잠금 해제'}`);
  }

  execute(state: EditorGraphState): EditorGraphState {
    this.prevLocked = [...(state.lockedNodeKeys || [])];
    const set = new Set(this.prevLocked);
    if (this.lock) {
      for (const k of this.keys) set.add(k);
    } else {
      for (const k of this.keys) set.delete(k);
    }
    const nextLocked = Array.from(set);
    if (
      nextLocked.length === this.prevLocked.length &&
      nextLocked.every((k, i) => k === this.prevLocked[i])
    ) {
      return state;
    }
    return { ...state, lockedNodeKeys: nextLocked };
  }

  undo(state: EditorGraphState): EditorGraphState {
    return { ...state, lockedNodeKeys: [...this.prevLocked] };
  }
}

export class InsertNodesBatchCommand implements EditorCommand {
  readonly label: string;
  readonly insertedKeys: string[];
  readonly insertedGroupId?: string;
  private readonly addedNodes: ScenarioNodeDto[];
  private readonly addedEdges: ScenarioEdgeDto[];
  private readonly addedGroup?: ScenarioGroupMeta;

  constructor(
    nodes: ScenarioNodeDto[],
    edges: ScenarioEdgeDto[],
    label: string,
    addedGroup?: ScenarioGroupMeta
  ) {
    this.addedNodes = deepClone(nodes);
    this.addedEdges = deepClone(edges);
    this.addedGroup = addedGroup ? deepClone(addedGroup) : undefined;
    this.insertedKeys = nodes.map((n) => n.key);
    this.insertedGroupId = addedGroup?.id;
    this.label = label;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const nextGroups = this.addedGroup ? [...state.groups, deepClone(this.addedGroup)] : state.groups;
    return finalizeState(
      state,
      [...state.nodes, ...deepClone(this.addedNodes)],
      [...state.edges, ...deepClone(this.addedEdges)],
      { groups: nextGroups }
    );
  }

  undo(state: EditorGraphState): EditorGraphState {
    const rmNodes = new Set(this.insertedKeys);
    const rmEdges = new Set(this.addedEdges.map((e) => e.id));
    const nextGroups = this.addedGroup
      ? state.groups.filter((g) => g.id !== this.addedGroup!.id)
      : state.groups;
    return finalizeState(
      state,
      state.nodes.filter((n) => !rmNodes.has(n.key)),
      state.edges.filter((e) => !rmEdges.has(e.id)),
      { groups: nextGroups }
    );
  }
}

// =====================================================================
// Group Commands (Group / Ungroup / Rename / Composite Ungroup+Mutate)
// =====================================================================

export class GroupNodesCommand implements EditorCommand {
  readonly label: string;
  readonly group: ScenarioGroupMeta;
  private prevGroups: ScenarioGroupMeta[] = [];

  constructor(nodeKeys: string[], name: string, groupId?: string) {
    const id = groupId || `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.group = { id, name: name.trim() || '그룹', nodeKeys: Array.from(new Set(nodeKeys)), collapsed: false };
    this.label = `그룹 묶기 (${this.group.name})`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    this.prevGroups = deepClone(state.groups);
    const validKeys = this.group.nodeKeys.filter((k) => {
      const n = state.nodes.find((item) => item.key === k);
      return Boolean(n && n.tablekind !== 0);
    });
    if (validKeys.length < 2) return state;
    const keySet = new Set(validKeys);
    // Remove these keys from any existing groups before adding the new group
    const remaining = state.groups
      .map((g) => ({ ...g, nodeKeys: g.nodeKeys.filter((k) => !keySet.has(k)) }))
      .filter((g) => g.nodeKeys.length >= 2);
    const nextGroup: ScenarioGroupMeta = { ...this.group, nodeKeys: validKeys };
    return { ...state, groups: [...remaining, nextGroup] };
  }

  undo(state: EditorGraphState): EditorGraphState {
    return { ...state, groups: deepClone(this.prevGroups) };
  }
}

export class UngroupNodesCommand implements EditorCommand {
  readonly label: string;
  private readonly groupId: string;
  private prevGroups: ScenarioGroupMeta[] = [];

  constructor(groupId: string, groupName?: string) {
    this.groupId = groupId;
    this.label = groupName ? `그룹 해제 (${groupName})` : '그룹 해제';
  }

  execute(state: EditorGraphState): EditorGraphState {
    if (!state.groups.some((g) => g.id === this.groupId)) return state;
    this.prevGroups = deepClone(state.groups);
    return { ...state, groups: state.groups.filter((g) => g.id !== this.groupId) };
  }

  undo(state: EditorGraphState): EditorGraphState {
    return { ...state, groups: deepClone(this.prevGroups) };
  }
}

export class UpdateGroupCommand implements EditorCommand {
  readonly label: string;
  private readonly groupId: string;
  private readonly patch: Partial<Pick<ScenarioGroupMeta, 'name' | 'color' | 'collapsed'>>;
  private prevGroup: ScenarioGroupMeta | null = null;

  constructor(groupId: string, patch: Partial<Pick<ScenarioGroupMeta, 'name' | 'color' | 'collapsed'>>, label?: string) {
    this.groupId = groupId;
    this.patch = { ...patch };
    this.label = label || (patch.collapsed !== undefined ? (patch.collapsed ? '그룹 접기' : '그룹 펼치기') : '그룹 설정 수정');
  }

  execute(state: EditorGraphState): EditorGraphState {
    const found = state.groups.find((g) => g.id === this.groupId);
    if (!found) return state;
    this.prevGroup = deepClone(found);
    return {
      ...state,
      groups: state.groups.map((g) => (g.id === this.groupId ? { ...g, ...this.patch } : g)),
    };
  }

  undo(state: EditorGraphState): EditorGraphState {
    if (!this.prevGroup) return state;
    const restored = deepClone(this.prevGroup);
    return {
      ...state,
      groups: state.groups.map((g) => (g.id === this.groupId ? restored : g)),
    };
  }
}

/**
 * Atomic composite command: ungroups `groupId` first, then executes `innerCommand`.
 * Used when modifying connections internal to a group after user confirmation.
 */
export class UngroupAndMutateCommand implements EditorCommand {
  readonly label: string;
  private readonly ungroupCmd: UngroupNodesCommand;
  private readonly innerCmd: EditorCommand;

  constructor(groupId: string, groupName: string, innerCmd: EditorCommand) {
    this.ungroupCmd = new UngroupNodesCommand(groupId, groupName);
    this.innerCmd = innerCmd;
    this.label = `그룹 해제 및 ${innerCmd.label}`;
  }

  execute(state: EditorGraphState): EditorGraphState {
    const s1 = this.ungroupCmd.execute(state);
    return this.innerCmd.execute(s1);
  }

  undo(state: EditorGraphState): EditorGraphState {
    const s1 = this.innerCmd.undo(state);
    return this.ungroupCmd.undo(s1);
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
      groups: deepClone(this.nextState.groups || []),
      lockedNodeKeys: [...(this.nextState.lockedNodeKeys || [])],
    });
  }

  undo(_state: EditorGraphState): EditorGraphState {
    return this.prevState ? deepClone(this.prevState) : _state;
  }
}

// =====================================================================
// Helpers: Clone Batch (Duplicate / Paste / Preset Instantiation)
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
    cloned.tabletext = cloned.tabletext
      ? cloned.tabletext.replace(/^\[[^\]]+\]/, `[${newKey}]`)
      : `[${newKey}]${cloned.kind_label}`;
    cloned.common = {
      ...(cloned.common || {}),
      itemkey: newKey,
      itemkind: String(cloned.tablekind),
      itemname: cloned.tabletext,
    };
    if (offsetOrAnchor.mode === 'offset') {
      cloned.x = Math.round(src.x + offsetOrAnchor.dx);
      cloned.y = Math.round(src.y + offsetOrAnchor.dy);
    } else {
      cloned.x = Math.round(offsetOrAnchor.x + (src.x - minX));
      cloned.y = Math.round(offsetOrAnchor.y + (src.y - minY));
    }
    cloned.raw_xml = '';
    delete cloned.raw_xml_override;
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
      ce.label = buildEdgeLabel(ce.tag_type, ce.tag_value, ce.text, ce.condition_expr);
      ce.points = [];
      clonedEdges.push(ce);
    }
  }
  return { nodes: clonedNodes, edges: clonedEdges };
}

export function instantiatePresetBatch(
  preset: ScenarioPresetDto,
  currentNodes: ScenarioNodeDto[],
  currentEdges: ScenarioEdgeDto[],
  anchorPos: { x: number; y: number }
): { nodes: ScenarioNodeDto[]; edges: ScenarioEdgeDto[] } {
  return buildClonedBatch(preset.nodes, preset.edges, currentNodes, currentEdges, {
    mode: 'anchor',
    x: anchorPos.x,
    y: anchorPos.y,
  });
}

// =====================================================================
// React Hook: useScenarioEditor (Undo/Redo Stack + Clipboard + Dirty Tracking)
// =====================================================================

const MAX_HISTORY = 100;

interface HistoryBundle {
  present: EditorGraphState;
  undoStack: EditorCommand[];
  redoStack: EditorCommand[];
  savedIndex: number;
}

function detailToGraphState(d: ScenarioDetailDto): EditorGraphState {
  return {
    scenario_flow: d.scenario_flow || '0',
    start_key: d.start_key,
    nodes: deepClone(d.nodes),
    edges: deepClone(d.edges),
    groups: deepClone(d.groups || []),
    lockedNodeKeys: [...(d.locked_node_keys || [])],
    warnings: deepClone(d.warnings),
    start_err_defaults: { ...(d.start_err_defaults || {}) },
  };
}

export function useScenarioEditor(detail: ScenarioDetailDto | null, loadToken = 0) {
  const [bundle, setBundle] = useState<HistoryBundle | null>(() =>
    detail
      ? { present: detailToGraphState(detail), undoStack: [], redoStack: [], savedIndex: 0 }
      : null
  );
  const [clipboard, setClipboard] = useState<EditorClipboard | null>(() => readPersistedClipboard());
  const baselineRef = useRef<EditorGraphState | null>(null);

  // Sync cross-scenario & cross-tab clipboard automatically
  useEffect(() => {
    const sync = () => setClipboard(readPersistedClipboard());
    const onStorage = (e: StorageEvent) => {
      if (e.key === CLIPBOARD_STORAGE_KEY) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(CLIPBOARD_EVENT_NAME, sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(CLIPBOARD_EVENT_NAME, sync);
    };
  }, []);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.site_code, detail?.scenario_code, detail?.server_code, loadToken]);

  const markSaved = useCallback(() => {
    setBundle((prev) => {
      if (!prev) return prev;
      baselineRef.current = deepClone(prev.present);
      return { ...prev, savedIndex: prev.undoStack.length };
    });
  }, []);

  const execute = useCallback((cmd: EditorCommand) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const nextPresent = cmd.execute(prev.present);
      if (nextPresent === prev.present) return prev;
      let nextSaved = prev.savedIndex;
      // If the saved state was on the pruned redo branch, mark it unreachable so isDirty stays true
      if (prev.undoStack.length < prev.savedIndex) {
        nextSaved = -1;
      }
      const nextUndo = [...prev.undoStack, cmd];
      if (nextUndo.length > MAX_HISTORY) {
        nextUndo.shift();
        if (nextSaved >= 0) nextSaved -= 1;
      }
      return {
        present: nextPresent,
        undoStack: nextUndo,
        redoStack: [],
        savedIndex: nextSaved,
      };
    });
  }, []);

  const bundleRef = useRef<HistoryBundle | null>(null);
  bundleRef.current = bundle;

  const toggleGroupCollapseViewOnly = useCallback((groupId: string) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const nextGroups = prev.present.groups.map((g) =>
        g.id === groupId ? { ...g, collapsed: !g.collapsed } : g
      );
      return {
        ...prev,
        present: { ...prev.present, groups: nextGroups },
      };
    });
  }, []);

  const undo = useCallback((): string | null => {
    const cur = bundleRef.current;
    if (!cur || cur.undoStack.length === 0) return null;
    const undoneLabel = cur.undoStack[cur.undoStack.length - 1].label;
    setBundle((prev) => {
      if (!prev || prev.undoStack.length === 0) return prev;
      const cmd = prev.undoStack[prev.undoStack.length - 1];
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
    const cur = bundleRef.current;
    if (!cur || cur.redoStack.length === 0) return null;
    const redoneLabel = cur.redoStack[cur.redoStack.length - 1].label;
    setBundle((prev) => {
      if (!prev || prev.redoStack.length === 0) return prev;
      const cmd = prev.redoStack[prev.redoStack.length - 1];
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
    (keys: string[], groupName?: string, sourceFileName?: string): number => {
      if (!bundle || keys.length === 0) return 0;
      const keySet = new Set(keys);
      const picked = bundle.present.nodes.filter((n) => keySet.has(n.key) && n.tablekind !== 0);
      if (picked.length === 0) return 0;
      const pickedSet = new Set(picked.map((n) => n.key));
      const internalEdges = bundle.present.edges.filter((e) => pickedSet.has(e.source) && pickedSet.has(e.target));
      const nextClip: EditorClipboard = {
        nodes: deepClone(picked),
        edges: deepClone(internalEdges),
        groupName,
        sourceFileName,
      };
      setClipboard(nextClip);
      writePersistedClipboard(nextClip);
      return picked.length;
    },
    [bundle]
  );

  const present = bundle?.present ?? null;
  const undoStack = bundle?.undoStack ?? [];
  const redoStack = bundle?.redoStack ?? [];
  const isDirty = bundle ? bundle.undoStack.length !== bundle.savedIndex : false;
  const unsavedEditCount = bundle
    ? bundle.savedIndex < 0
      ? Math.max(1, bundle.undoStack.length)
      : Math.abs(bundle.undoStack.length - bundle.savedIndex)
    : 0;

  return {
    graph: present,
    baseline: baselineRef.current,
    isDirty,
    unsavedEditCount,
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
    markSaved,
    toggleGroupCollapseViewOnly,
    copyNodes,
  };
}
