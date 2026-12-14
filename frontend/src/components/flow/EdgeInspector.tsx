import React, { useEffect, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, Lock, Trash2, X } from 'lucide-react';
import { DAY_BRANCH_OPTIONS, DTMF_KEY_OPTIONS } from '../../editor/nodeFactory';
import { ScenarioEdgeDto, ScenarioNodeDto } from '../../types/studio';
import { MasterVariableItem, VariableInput } from './VariableInput';

interface EdgeInspectorProps {
  edge: ScenarioEdgeDto;
  sourceNode: ScenarioNodeDto | null;
  allNodes: ScenarioNodeDto[];
  dnisList: string[];
  variables?: MasterVariableItem[];
  siteName?: string;
  readOnly?: boolean;
  width?: number;
  onResizeStart?: (e: React.MouseEvent) => void;
  onResizeReset?: () => void;
  internalGroupName?: string | null;
  onUpdate: (edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) => void;
  onDelete: (edgeId: string) => void;
  onClose: () => void;
}

export const EdgeInspector: React.FC<EdgeInspectorProps> = ({
  edge,
  sourceNode,
  allNodes,
  dnisList,
  variables = [],
  siteName,
  readOnly = false,
  width = 308,
  onResizeStart,
  onResizeReset,
  internalGroupName = null,
  onUpdate,
  onDelete,
  onClose,
}) => {
  const [condExpr, setCondExpr] = useState(edge.condition_expr);
  const [textLabel, setTextLabel] = useState(edge.text);
  const [dnisVal, setDnisVal] = useState(edge.tag_value);
  const [startHHMM, setStartHHMM] = useState(edge.tag_value.length === 8 ? edge.tag_value.slice(0, 4) : '');
  const [endHHMM, setEndHHMM] = useState(edge.tag_value.length === 8 ? edge.tag_value.slice(4, 8) : '');

  useEffect(() => {
    setCondExpr(edge.condition_expr);
    setTextLabel(edge.text);
    setDnisVal(edge.tag_value);
    setStartHHMM(edge.tag_value.length === 8 ? edge.tag_value.slice(0, 4) : '');
    setEndHHMM(edge.tag_value.length === 8 ? edge.tag_value.slice(4, 8) : '');
  }, [edge]);

  const tt = edge.tag_type;

  const commitCondition = (nextExpr: string, nextText: string) => {
    if (readOnly) return;
    const trimmed = nextExpr.trim();
    const nextTagVal = trimmed ? edge.tag_value || '1' : '';
    const resolvedText = trimmed ? nextText.trim() || trimmed : '조건외(else)';
    if (
      trimmed === (edge.condition_expr || '').trim() &&
      resolvedText === (edge.text || '').trim() &&
      nextTagVal === (edge.tag_value || '')
    ) {
      return;
    }
    onUpdate(
      edge.id,
      {
        tag_type: 'C',
        tag_value: nextTagVal,
        condition_expr: trimmed,
        text: resolvedText,
      },
      '조건 분기 수정'
    );
  };

  const commitTime = (s: string, e: string, forceApply = false) => {
    if (readOnly) return;
    if (!s.trim() && !e.trim()) {
      if (!edge.tag_value) return;
      onUpdate(edge.id, { tag_type: 'T', tag_value: '', text: 'Time : 이외' }, '시간 분기 → 이외');
      return;
    }
    const s4 = (s.replace(/\D/g, '') || '0900').padStart(4, '0').slice(0, 4);
    const e4 = (e.replace(/\D/g, '') || '1800').padStart(4, '0').slice(0, 4);
    const nextTagVal = `${s4}${e4}`;
    // Never dirty the graph on untouched blur when tag_value is unchanged (legacy edge.text may have custom format)
    if (!forceApply && nextTagVal === edge.tag_value) return;
    const nextText =
      s4.slice(2) === '00' && e4.slice(2) === '00'
        ? `Time : ${s4.slice(0, 2)}-${e4.slice(0, 2)}`
        : `Time : ${s4.slice(0, 2)}:${s4.slice(2)}-${e4.slice(0, 2)}:${e4.slice(2)}`;
    if (nextTagVal === edge.tag_value && nextText === edge.text) return;
    onUpdate(
      edge.id,
      {
        tag_type: 'T',
        tag_value: nextTagVal,
        text: nextText,
      },
      `시간 분기 수정 (${s4}-${e4})`
    );
  };

  return (
    <aside
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: `min(${width}px, 100%)`,
        zIndex: 26,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--surface)',
        borderLeft: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        overflow: 'visible',
      }}
    >
      {onResizeStart && (
        <div
          className="wise-resize-handle is-left"
          role="separator"
          aria-orientation="vertical"
          aria-label="속성창 너비 조절"
          title="드래그하여 너비 조절 (더블클릭으로 기본 폭 복원)"
          onMouseDown={onResizeStart}
          onDoubleClick={onResizeReset}
        />
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div
        style={{
          padding: '12px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          background: 'var(--surface-alt)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="pill pill-chip">분기 연결</span>
            <span className="mono" style={{ fontWeight: 800, fontSize: 13 }}>
              #{edge.source} → #{edge.target}
            </span>
            {readOnly && (
              <span className="pill pill-muted" style={{ fontSize: 10, padding: '1px 6px' }}>
                <Lock size={9} />
                조회
              </span>
            )}
          </div>
          {sourceNode && (
            <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
              출발: [{sourceNode.key}] {sourceNode.kind_label}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {!readOnly && (
            <>
              <button
                type="button"
                className="studio-btn is-icon"
                title={edge.enabled ? '비활성화' : '활성화'}
                onClick={() => onUpdate(edge.id, { enabled: !edge.enabled }, edge.enabled ? '연결 비활성화' : '연결 활성화')}
              >
                {edge.enabled ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                style={{ color: 'var(--err-fg)' }}
                title="연결선 삭제 (Del)"
                onClick={() => onDelete(edge.id)}
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
          <button type="button" className="studio-btn is-icon" onClick={onClose} title="닫기 (Esc)">
            <X size={15} />
          </button>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {!readOnly && internalGroupName && (
          <div
            className="pill pill-warn"
            style={{ borderRadius: 9, padding: '8px 10px', whiteSpace: 'normal', lineHeight: 1.4, alignItems: 'flex-start' }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              그룹 <strong>{internalGroupName}</strong> 내부 연결입니다. 연결 상태를 수정·삭제하면 그룹이 해제됩니다.
            </span>
          </div>
        )}

        {/* Target node selector */}
        <section>
          <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
            도착 노드
          </label>
          <select
            className="studio-select mono"
            style={{ width: '100%' }}
            disabled={readOnly}
            value={edge.target}
            onChange={(e) => {
              const targetKey = e.target.value;
              const targetNode = allNodes.find((n) => n.key === targetKey);
              onUpdate(
                edge.id,
                { target: targetKey, dst_kind: targetNode?.tablekind ?? edge.dst_kind },
                `연결 대상 변경 (#${edge.source} → #${targetKey})`
              );
            }}
          >
            {allNodes
              .filter((n) => n.tablekind !== 0 && n.tablekind !== 40)
              .map((n) => (
                <option key={n.key} value={n.key}>
                  [{n.key}] {n.kind_label} {n.memo ? `· ${n.memo.slice(0, 18)}` : ''}
                </option>
              ))}
          </select>
        </section>

        {/* Tailored branch editor by tag_type */}
        {tt === 'A' && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 8 }}>
              요일 / 휴일 분기
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6 }}>
              {DAY_BRANCH_OPTIONS.map((opt) => {
                const active = edge.tag_value.toLowerCase() === opt.value;
                return (
                  <button
                    key={opt.value || 'else'}
                    type="button"
                    disabled={readOnly}
                    className={`studio-btn is-sm ${active ? 'is-primary' : ''}`}
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() =>
                      onUpdate(
                        edge.id,
                        {
                          tag_type: 'A',
                          tag_value: opt.value,
                          text: opt.value ? `Day : ${opt.value}` : 'Day : 이외',
                        },
                        `요일 분기 → ${opt.label}`
                      )
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {tt === 'D' && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 8 }}>
              DTMF 키 선택
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
              {DTMF_KEY_OPTIONS.map((k) => {
                const active = edge.tag_value.toUpperCase() === k.toUpperCase();
                return (
                  <button
                    key={k || 'else'}
                    type="button"
                    disabled={readOnly}
                    className={`studio-btn is-sm mono ${active ? 'is-primary' : ''}`}
                    onClick={() =>
                      onUpdate(
                        edge.id,
                        {
                          tag_type: 'D',
                          tag_value: k,
                          text: k ? `DTMF : ${k}` : '이외',
                        },
                        `DTMF 분기 → ${k || '이외'}`
                      )
                    }
                  >
                    {k === '' ? '이외' : k}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {tt === 'T' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>시간 범위 (HHMM)</label>
              <button
                type="button"
                disabled={readOnly}
                className={`studio-btn is-sm ${!edge.tag_value ? 'is-primary' : ''}`}
                onClick={() => onUpdate(edge.id, { tag_type: 'T', tag_value: '', text: 'Time : 이외' }, '시간 분기 → 이외')}
              >
                이외(else)
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', gap: 8 }}>
              <input
                type="text"
                maxLength={4}
                disabled={readOnly}
                className="studio-input mono"
                style={{ width: '100%', minWidth: 0 }}
                value={startHHMM}
                onChange={(e) => setStartHHMM(e.target.value)}
                onBlur={() => commitTime(startHHMM, endHHMM)}
                placeholder="0900"
              />
              <span style={{ color: 'var(--muted)', fontWeight: 700 }}>~</span>
              <input
                type="text"
                maxLength={4}
                disabled={readOnly}
                className="studio-input mono"
                style={{ width: '100%', minWidth: 0 }}
                value={endHHMM}
                onChange={(e) => setEndHHMM(e.target.value)}
                onBlur={() => commitTime(startHHMM, endHHMM)}
                placeholder="1800"
              />
            </div>
            {!readOnly && (
              <button
                type="button"
                className="studio-btn is-sm is-primary"
                onClick={() => commitTime(startHHMM || '0900', endHHMM || '1800', true)}
              >
                시간 범위 적용
              </button>
            )}
          </section>
        )}

        {tt === 'S' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>DNIS 번호</label>
              <button
                type="button"
                disabled={readOnly}
                className={`studio-btn is-sm ${!edge.tag_value ? 'is-primary' : ''}`}
                onClick={() => onUpdate(edge.id, { tag_type: 'S', tag_value: '', text: '이외' }, 'DNIS → 이외')}
              >
                이외(else)
              </button>
            </div>
            <input
              type="text"
              list="wise-dnis-list"
              disabled={readOnly}
              className="studio-input mono"
              value={dnisVal}
              onChange={(e) => setDnisVal(e.target.value)}
              onBlur={() => {
                const nextVal = dnisVal.trim();
                if (nextVal === (edge.tag_value || '').trim()) return;
                onUpdate(
                  edge.id,
                  { tag_type: 'S', tag_value: nextVal, text: nextVal ? `DNIS : ${nextVal}` : '이외' },
                  `DNIS 분기 → ${nextVal || '이외'}`
                );
              }}
              placeholder="예: 60101"
            />
            <datalist id="wise-dnis-list">
              {dnisList.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </section>
        )}

        {tt === 'C' && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>조건식 (VXML cond)</label>
              <button
                type="button"
                disabled={readOnly}
                className={`studio-btn is-sm ${!edge.condition_expr ? 'is-primary' : ''}`}
                onClick={() => {
                  setCondExpr('');
                  setTextLabel('조건외(else)');
                  commitCondition('', '조건외(else)');
                }}
              >
                조건외(else)
              </button>
            </div>
            <VariableInput
              mode="expression"
              disabled={readOnly}
              value={condExpr}
              variables={variables}
              siteName={siteName}
              onChange={setCondExpr}
              onCommit={(next) => {
                if (next.trim() !== edge.condition_expr.trim()) {
                  commitCondition(next, textLabel);
                }
              }}
              placeholder="예: rt_code == '00'"
            />
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
                라벨 (선택)
              </label>
              <input
                type="text"
                disabled={readOnly}
                className="studio-input"
                style={{ width: '100%' }}
                value={textLabel}
                onChange={(e) => setTextLabel(e.target.value)}
                onBlur={() => commitCondition(condExpr, textLabel)}
                placeholder="예: 성공"
              />
            </div>
            {!readOnly && (
              <button
                type="button"
                className="studio-btn is-sm is-primary"
                onClick={() => commitCondition(condExpr, textLabel)}
              >
                조건 적용
              </button>
            )}
          </section>
        )}

        {tt === 'N' && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
              연결 라벨
            </label>
            <input
              type="text"
              disabled={readOnly}
              className="studio-input"
              style={{ width: '100%' }}
              value={textLabel}
              onChange={(e) => setTextLabel(e.target.value)}
              onBlur={() => {
                if (readOnly) return;
                const nextText = textLabel.trim() || '다음';
                if (nextText === (edge.text || '').trim()) return;
                onUpdate(edge.id, { text: nextText }, '연결 라벨 수정');
              }}
            />
          </section>
        )}
      </div>
      </div>
    </aside>
  );
};
