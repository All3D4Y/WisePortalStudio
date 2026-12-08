import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Edge,
  MarkerType,
  Node,
  NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Code2,
  GitCompare,
  Layers,
  Maximize,
  Save,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { EditorGraphState } from '../../editor/commandHistory';
import {
  computeSemanticGraphDiff,
  DiffStatus,
  SemanticChangeEntry,
  SemanticGraphDiff,
} from '../../editor/graphDiff';
import { PreviewCompileResponse, ScenarioEdgeDto } from '../../types/studio';
import { applyFlowLayout } from '../../utils/layout';
import { WiseFlowNodeData, WiseNodeCard } from './WiseNodeCard';

// =====================================================================
// Diff-Decorated Node Card (Highlights ONLY semantic additions/edits/deletions)
// =====================================================================

interface DiffNodeData extends WiseFlowNodeData {
  diffStatus: DiffStatus;
  isInspected: boolean;
}

const DIFF_META: Record<Exclude<DiffStatus, 'unchanged'>, { label: string; color: string; bg: string }> = {
  added: { label: '+ 추가', color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)' },
  removed: { label: '- 삭제', color: '#f43f5e', bg: 'rgba(244, 63, 94, 0.14)' },
  modified: { label: '~ 수정', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
};

const DiffWiseNodeCard: React.FC<NodeProps> = (props) => {
  const d = props.data as unknown as DiffNodeData;
  const st = d.diffStatus;
  const meta = st !== 'unchanged' ? DIFF_META[st] : null;

  return (
    <div
      style={{
        position: 'relative',
        borderRadius: 14,
        opacity: st === 'unchanged' ? 0.42 : 1,
        outline: meta
          ? d.isInspected
            ? `3.5px solid ${meta.color}`
            : `2.5px solid ${meta.color}`
          : undefined,
        boxShadow:
          meta && d.isInspected
            ? `0 0 0 6px ${meta.bg}, 0 12px 26px rgba(15, 23, 42, 0.22)`
            : meta
            ? `0 0 0 4px ${meta.bg}`
            : undefined,
        transition: 'opacity 140ms ease, box-shadow 140ms ease',
      }}
    >
      {meta && (
        <div
          style={{
            position: 'absolute',
            top: -11,
            right: 8,
            zIndex: 10,
            padding: '2px 7px',
            borderRadius: 999,
            background: meta.color,
            color: '#ffffff',
            fontSize: 10,
            fontWeight: 800,
            letterSpacing: 0.2,
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.22)',
            pointerEvents: 'none',
          }}
        >
          {meta.label}
        </div>
      )}
      <WiseNodeCard {...props} />
    </div>
  );
};

const DIFF_NODE_TYPES = { diffNode: DiffWiseNodeCard };

// =====================================================================
// Single Read-Only Diff Canvas Pane (Before OR After)
// =====================================================================

interface DiffCanvasPaneProps {
  paneTitle: string;
  paneBadge: string;
  paneTone: 'before' | 'after';
  graph: Pick<EditorGraphState, 'nodes' | 'edges'>;
  diff: SemanticGraphDiff;
  selectedChange: SemanticChangeEntry | null;
  focusKey: string | null;
  onPickNode: (key: string) => void;
  onPickEdge: (edgeId: string) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
}

const DiffCanvasPaneInner: React.FC<DiffCanvasPaneProps> = ({
  paneTitle,
  paneBadge,
  paneTone,
  graph,
  diff,
  selectedChange,
  focusKey,
  onPickNode,
  onPickEdge,
  onPlayVoice,
}) => {
  const { fitView, setCenter, zoomIn, zoomOut, zoomTo } = useReactFlow();
  const nodesRef = useRef<Node[]>([]);

  const edgeMetaById = useMemo(() => {
    const m = new Map<string, ScenarioEdgeDto>();
    for (const e of graph.edges) m.set(e.id, e);
    return m;
  }, [graph.edges]);

  const branchCountByNode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of graph.edges) if (e.enabled) map[e.source] = (map[e.source] || 0) + 1;
    return map;
  }, [graph.edges]);

  const { layoutNodes, layoutEdges } = useMemo(() => {
    const seedNodes: Node<DiffNodeData>[] = graph.nodes.map((n) => {
      const st = diff.nodeStatusByKey[n.key] || 'unchanged';
      const isInspected = selectedChange?.kind === 'node' && selectedChange.key === n.key;
      return {
        id: n.key,
        type: 'diffNode',
        position: { x: n.x * 1.45, y: n.y * 1.25 },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        data: {
          node: n,
          branchCount: branchCountByNode[n.key] || 0,
          hasWarning: false,
          onPlayVoice,
          diffStatus: st,
          isInspected,
          __origPos: { x: n.x, y: n.y },
        },
      };
    });

    const rawEdges: Edge[] = graph.edges.map((e) => {
      const st = diff.edgeStatusById[e.id] || 'unchanged';
      const isInspected = selectedChange?.kind === 'edge' && selectedChange.id === e.id;
      const meta = st !== 'unchanged' ? DIFF_META[st] : null;
      const stroke = meta ? meta.color : 'var(--muted)';
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'smoothstep',
        zIndex: isInspected ? 100 : meta ? 30 : 1,
        label: e.label,
        animated: Boolean(meta),
        style: {
          stroke,
          strokeWidth: isInspected ? 3.5 : meta ? 2.8 : 1.4,
          opacity: meta ? 1 : 0.24,
        },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: meta ? 16 : 13, height: meta ? 16 : 13 },
        labelShowBg: true,
        labelStyle: meta
          ? { fontWeight: 800, fontSize: isInspected ? 12 : 11, fill: '#ffffff' }
          : { fontWeight: 600, fontSize: 10, opacity: 0.32 },
        labelBgStyle: meta
          ? { fill: meta.color, fillOpacity: 1, stroke: 'var(--surface)', strokeWidth: isInspected ? 2 : 1 }
          : undefined,
        labelBgPadding: meta ? ([8, 4] as [number, number]) : ([5, 2] as [number, number]),
        labelBgBorderRadius: meta ? 7 : 5,
      };
    });

    const positioned = applyFlowLayout(seedNodes, rawEdges, 'dagre-lr', edgeMetaById);
    return { layoutNodes: positioned, layoutEdges: rawEdges };
  }, [graph.nodes, graph.edges, diff, selectedChange, branchCountByNode, edgeMetaById, onPlayVoice]);

  nodesRef.current = layoutNodes;

  useEffect(() => {
    const t = window.setTimeout(() => fitView({ padding: 0.16, duration: 180 }), 70);
    return () => window.clearTimeout(t);
  }, [fitView, graph.nodes.length, graph.edges.length]);

  useEffect(() => {
    if (!focusKey) return;
    const target = nodesRef.current.find((n) => n.id === focusKey);
    if (target) {
      setCenter(target.position.x + 131, target.position.y + 56, { zoom: 0.9, duration: 240 });
    }
  }, [focusKey, setCenter]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minWidth: 0,
        minHeight: 0,
        borderRadius: 12,
        border: '1px solid var(--border)',
        background: 'var(--app-bg)',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Pane Top Banner */}
      <div
        style={{
          padding: '7px 11px',
          background: 'var(--surface-alt)',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            className={`pill ${paneTone === 'before' ? 'pill-muted' : 'pill-chip'}`}
            style={{ fontSize: 10.5, padding: '2px 8px' }}
          >
            {paneBadge}
          </span>
          <span style={{ fontWeight: 700, fontSize: 12 }}>{paneTitle}</span>
        </div>
        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
          노드 {graph.nodes.length} · 연결 {graph.edges.length}
        </span>
      </div>

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <ReactFlow
          nodes={layoutNodes}
          edges={layoutEdges}
          nodeTypes={DIFF_NODE_TYPES}
          onNodeClick={(_e, n) => onPickNode(n.id)}
          onEdgeClick={(_e, ed) => onPickEdge(ed.id)}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnDrag={true}
          fitView
          minZoom={0.12}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--border)" />
        </ReactFlow>

        {/* Compact Bottom-Left Viewport Bar */}
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            zIndex: 10,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: '2px 4px',
            borderRadius: 8,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
            onClick={() => zoomIn({ duration: 150 })}
            title="확대"
          >
            <ZoomIn size={12} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
            onClick={() => zoomOut({ duration: 150 })}
            title="축소"
          >
            <ZoomOut size={12} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm mono"
            style={{ border: 'none', background: 'transparent', height: 22, padding: '0 5px', fontSize: 10 }}
            onClick={() => zoomTo(1, { duration: 180 })}
            title="100%"
          >
            100%
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
            onClick={() => fitView({ padding: 0.16, duration: 180 })}
            title="전체 맞춤"
          >
            <Maximize size={11} />
          </button>
        </div>
      </div>
    </div>
  );
};

const DiffCanvasPane: React.FC<DiffCanvasPaneProps> = (props) => (
  <ReactFlowProvider>
    <DiffCanvasPaneInner {...props} />
  </ReactFlowProvider>
);

// =====================================================================
// Admin-Only Raw Code Diff Sub-View
// =====================================================================

const AdminCodeDiffView: React.FC<{ preview: PreviewCompileResponse }> = ({ preview }) => {
  const [sub, setSub] = useState<'vxml' | 'xml'>('vxml');
  const text =
    sub === 'vxml'
      ? preview.vxml_diff || '원본 컴파일 VXML과 차이 없음'
      : preview.xml_diff || '원본 설계 XML과 차이 없음';
  const lines = text.split('\n');

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          className={`studio-btn is-sm ${sub === 'vxml' ? 'is-primary' : ''}`}
          onClick={() => setSub('vxml')}
        >
          수정 VXML Diff
        </button>
        <button
          type="button"
          className={`studio-btn is-sm ${sub === 'xml' ? 'is-primary' : ''}`}
          onClick={() => setSub('xml')}
        >
          수정 XML Diff
        </button>
      </div>
      <div className="code-console" style={{ flex: 1, margin: 0, padding: '8px 0' }}>
        {lines.map((line, i) => {
          const isAdd = line.startsWith('+') && !line.startsWith('+++');
          const isDel = line.startsWith('-') && !line.startsWith('---');
          const isHunk = line.startsWith('@@');
          return (
            <div
              key={i}
              style={{
                padding: '0 12px',
                background: isAdd
                  ? 'rgba(16, 185, 129, 0.16)'
                  : isDel
                  ? 'rgba(244, 63, 94, 0.16)'
                  : isHunk
                  ? 'rgba(114, 101, 255, 0.18)'
                  : 'transparent',
                color: isAdd ? '#6ee7b7' : isDel ? '#fda4af' : isHunk ? '#c4b5fd' : 'var(--console-fg)',
              }}
            >
              {line || ' '}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// =====================================================================
// Main Visual Before/After Compare Modal (#4 & #8)
// =====================================================================

interface VisualCompareModalProps {
  fileName: string;
  beforeGraph: Pick<EditorGraphState, 'nodes' | 'edges'>;
  afterGraph: Pick<EditorGraphState, 'nodes' | 'edges'>;
  preview: PreviewCompileResponse | null;
  isAdmin: boolean;
  saving: boolean;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onSave: () => void;
  onBackToDecision: () => void;
}

export const VisualCompareModal: React.FC<VisualCompareModalProps> = ({
  fileName,
  beforeGraph,
  afterGraph,
  preview,
  isAdmin,
  saving,
  onPlayVoice,
  onSave,
  onBackToDecision,
}) => {
  const diff = useMemo(() => computeSemanticGraphDiff(beforeGraph, afterGraph), [beforeGraph, afterGraph]);

  const [mode, setMode] = useState<'visual' | 'code'>('visual');
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const first = diff.allChanges[0];
    return first ? (first.kind === 'node' ? `node:${first.key}` : `edge:${first.id}`) : null;
  });
  const [focusNodeKey, setFocusNodeKey] = useState<string | null>(null);

  const selectedChange = useMemo<SemanticChangeEntry | null>(() => {
    if (!selectedId) return null;
    for (const ch of diff.allChanges) {
      const cid = ch.kind === 'node' ? `node:${ch.key}` : `edge:${ch.id}`;
      if (cid === selectedId) return ch;
    }
    return null;
  }, [diff.allChanges, selectedId]);

  const selectEntry = (entry: SemanticChangeEntry) => {
    setSelectedId(entry.kind === 'node' ? `node:${entry.key}` : `edge:${entry.id}`);
    if (entry.kind === 'node') {
      setFocusNodeKey(entry.key);
    } else {
      const e = entry.afterEdge || entry.beforeEdge;
      if (e) setFocusNodeKey(e.source);
    }
  };

  const handlePickNode = (nodeKey: string) => {
    const hit = diff.nodeDiffs.find((d) => d.key === nodeKey);
    if (hit) {
      selectEntry(hit);
    }
  };

  const handlePickEdge = (edgeId: string) => {
    const hit = diff.edgeDiffs.find((d) => d.id === edgeId);
    if (hit) {
      selectEntry(hit);
    }
  };

  const s = diff.summary;
  const edgeChangedTotal = s.addedEdges + s.removedEdges + s.modifiedEdges;

  return (
    <div className="modal-backdrop" onClick={onBackToDecision}>
      <div
        className="modal-card"
        style={{
          width: 'min(96vw, 1480px)',
          maxWidth: '96vw',
          height: 'min(90vh, 860px)',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div
          className="modal-header"
          style={{ cursor: 'default', flexWrap: 'wrap', gap: 8, padding: '10px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
            <GitCompare size={16} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <span style={{ fontWeight: 800 }}>변경 비교</span>
            <span className="pill pill-chip mono">{fileName}</span>

            {diff.hasSemanticChanges ? (
              <>
                {s.addedNodes > 0 && (
                  <span className="pill pill-ok mono" style={{ fontSize: 10.5 }}>
                    노드 추가 +{s.addedNodes}
                  </span>
                )}
                {s.modifiedNodes > 0 && (
                  <span className="pill pill-warn mono" style={{ fontSize: 10.5 }}>
                    노드 수정 ~{s.modifiedNodes}
                  </span>
                )}
                {s.removedNodes > 0 && (
                  <span className="pill pill-err mono" style={{ fontSize: 10.5 }}>
                    노드 삭제 -{s.removedNodes}
                  </span>
                )}
                {edgeChangedTotal > 0 && (
                  <span className="pill pill-chip mono" style={{ fontSize: 10.5 }}>
                    연결 변경 {edgeChangedTotal}
                  </span>
                )}
              </>
            ) : (
              <span className="pill pill-ok" style={{ fontSize: 11 }}>
                위치·배치 변경만 있음 (실제 시나리오 로직 변경 없음)
              </span>
            )}

            {preview && (
              <span className={`pill ${preview.valid ? 'pill-ok' : 'pill-warn'}`} style={{ fontSize: 10.5 }}>
                {preview.valid ? (
                  <>
                    <CheckCircle2 size={11} /> 컴파일 검증 통과
                  </>
                ) : (
                  <>
                    <AlertTriangle size={11} /> {preview.vxml_parse_error || '검증 주의'}
                  </>
                )}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {isAdmin && preview && (
              <div
                style={{
                  display: 'inline-flex',
                  padding: 2,
                  borderRadius: 8,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  gap: 2,
                }}
              >
                <button
                  type="button"
                  className={`studio-btn is-sm ${mode === 'visual' ? 'is-primary' : ''}`}
                  style={{ height: 24, border: 'none', padding: '0 9px' }}
                  onClick={() => setMode('visual')}
                >
                  <Layers size={11} />
                  캔버스 비교
                </button>
                <button
                  type="button"
                  className={`studio-btn is-sm ${mode === 'code' ? 'is-primary' : ''}`}
                  style={{ height: 24, border: 'none', padding: '0 9px' }}
                  onClick={() => setMode('code')}
                >
                  <Code2 size={11} />
                  코드 Diff (Admin)
                </button>
              </div>
            )}
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              onClick={onBackToDecision}
              title="저장 알림창으로 돌아가기"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', padding: 12, gap: 12, overflow: 'hidden' }}>
          {mode === 'code' && isAdmin && preview ? (
            <AdminCodeDiffView preview={preview} />
          ) : (
            <>
              {/* Left + Right Side-by-Side Visual Canvases (Before | After) */}
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 10,
                }}
              >
                <DiffCanvasPane
                  paneTitle="저장 전 (원본)"
                  paneBadge="BEFORE"
                  paneTone="before"
                  graph={beforeGraph}
                  diff={diff}
                  selectedChange={selectedChange}
                  focusKey={focusNodeKey}
                  onPickNode={handlePickNode}
                  onPickEdge={handlePickEdge}
                  onPlayVoice={onPlayVoice}
                />
                <DiffCanvasPane
                  paneTitle="수정 후 (반영 예정)"
                  paneBadge="AFTER"
                  paneTone="after"
                  graph={afterGraph}
                  diff={diff}
                  selectedChange={selectedChange}
                  focusKey={focusNodeKey}
                  onPickNode={handlePickNode}
                  onPickEdge={handlePickEdge}
                  onPlayVoice={onPlayVoice}
                />
              </div>

              {/* Right Change List & Click-to-Inspect Detail Drawer */}
              <aside
                style={{
                  width: 312,
                  flexShrink: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  minHeight: 0,
                }}
              >
                {/* Top Half: List of Semantic Changes */}
                <div
                  style={{
                    flex: '1 1 46%',
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '8px 11px',
                      borderBottom: '1px solid var(--border)',
                      background: 'var(--surface-alt)',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span>실질 변경 항목 ({diff.allChanges.length})</span>
                    <span style={{ fontSize: 10.5, color: 'var(--muted)', fontWeight: 500 }}>클릭하여 상세보기</span>
                  </div>
                  <div style={{ flex: 1, overflowY: 'auto', padding: 7, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {diff.allChanges.length === 0 ? (
                      <div style={{ padding: 18, textAlign: 'center', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>
                        노드·속성·연결 변경 사항이 없습니다.
                        <br />
                        <span style={{ fontSize: 11 }}>(단순 위치 이동·배치 변경은 제외됩니다)</span>
                      </div>
                    ) : (
                      diff.allChanges.map((entry) => {
                        const cid = entry.kind === 'node' ? `node:${entry.key}` : `edge:${entry.id}`;
                        const active = selectedId === cid;
                        const meta = DIFF_META[entry.status];
                        return (
                          <button
                            key={cid}
                            type="button"
                            onClick={() => selectEntry(entry)}
                            style={{
                              width: '100%',
                              padding: '7px 9px',
                              borderRadius: 8,
                              border: active ? `1.5px solid ${meta.color}` : '1px solid var(--border)',
                              background: active ? meta.bg : 'var(--surface-alt)',
                              color: 'var(--text)',
                              textAlign: 'left',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 800,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: meta.color,
                                  color: '#ffffff',
                                }}
                              >
                                {entry.kind === 'node' ? '노드' : '연결'} {meta.label}
                              </span>
                              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                                {entry.changes.length}항목
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: 700,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {entry.title}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Bottom Half: Change Detail Comparison (Before -> After) */}
                <div
                  style={{
                    flex: '1 1 54%',
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '8px 11px',
                      borderBottom: '1px solid var(--border)',
                      background: 'var(--surface-alt)',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    변경점 상세보기
                  </div>
                  <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {!selectedChange ? (
                      <div style={{ padding: 16, textAlign: 'center', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>
                        좌우 캔버스에서 강조된 노드·연결선을 클릭하거나 위 목록에서 항목을 선택하면 Before → After 상세 내역을 확인할 수 있습니다.
                      </div>
                    ) : (
                      <>
                        <div style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--text)' }}>
                          {selectedChange.title}
                        </div>
                        {selectedChange.changes.map((fc, idx) => (
                          <div
                            key={idx}
                            style={{
                              padding: 8,
                              borderRadius: 9,
                              background: 'var(--surface-alt)',
                              border: '1px solid var(--border)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--muted)' }}>{fc.field}</div>
                            <div
                              style={{
                                padding: '5px 8px',
                                borderRadius: 6,
                                background: 'var(--err-bg)',
                                border: '1px solid var(--err-border)',
                                color: 'var(--err-fg)',
                                fontSize: 11.5,
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                              }}
                            >
                              <div style={{ fontSize: 9.5, fontWeight: 800, opacity: 0.78, marginBottom: 2 }}>BEFORE</div>
                              {fc.before}
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'center', color: 'var(--muted)' }}>
                              <ArrowRight size={12} style={{ transform: 'rotate(90deg)' }} />
                            </div>
                            <div
                              style={{
                                padding: '5px 8px',
                                borderRadius: 6,
                                background: 'var(--ok-bg)',
                                border: '1px solid var(--ok-border)',
                                color: 'var(--ok-fg)',
                                fontSize: 11.5,
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                              }}
                            >
                              <div style={{ fontSize: 9.5, fontWeight: 800, opacity: 0.78, marginBottom: 2 }}>AFTER</div>
                              {fc.after}
                            </div>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              </aside>
            </>
          )}
        </div>

        {/* Footer: 취소 -> 저장 알림창으로 복귀, 저장 -> 즉시 저장 */}
        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="studio-btn" disabled={saving} onClick={onBackToDecision}>
            <ArrowLeft size={13} />
            취소 (저장 알림창으로)
          </button>
          <button type="button" className="studio-btn is-primary" disabled={saving} onClick={onSave}>
            <Save size={13} />
            {saving ? '저장 중...' : '저장'}
          </button>
        </div>
      </div>
    </div>
  );
};
