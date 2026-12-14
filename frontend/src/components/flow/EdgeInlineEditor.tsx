import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { DAY_BRANCH_OPTIONS, DTMF_KEY_OPTIONS } from '../../editor/nodeFactory';
import { ScenarioEdgeDto, ScenarioNodeDto } from '../../types/studio';
import { MasterVariableItem, VariableInput } from './VariableInput';

export interface InlineEdgeTarget {
  edge: ScenarioEdgeDto;
  sourceNode: ScenarioNodeDto | null;
  clientX: number;
  clientY: number;
}

interface EdgeInlineEditorProps {
  target: InlineEdgeTarget;
  dnisList: string[];
  variables?: MasterVariableItem[];
  siteName?: string;
  onCommit: (edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) => void;
  onClose: () => void;
}

const TIME_PRESETS = [
  { label: '09:00~18:00', s: '0900', e: '1800' },
  { label: '09:00~12:00', s: '0900', e: '1200' },
  { label: '12:00~13:00', s: '1200', e: '1300' },
  { label: '13:00~18:00', s: '1300', e: '1800' },
];

export const EdgeInlineEditor: React.FC<EdgeInlineEditorProps> = ({
  target,
  dnisList,
  variables = [],
  siteName,
  onCommit,
  onClose,
}) => {
  const { edge, sourceNode, clientX, clientY } = target;
  const popRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ left: clientX, top: clientY });

  const [startHHMM, setStartHHMM] = useState(edge.tag_value.length === 8 ? edge.tag_value.slice(0, 4) : '0900');
  const [endHHMM, setEndHHMM] = useState(edge.tag_value.length === 8 ? edge.tag_value.slice(4, 8) : '1800');
  const [dnisVal, setDnisVal] = useState(edge.tag_value);
  const [condExpr, setCondExpr] = useState(edge.condition_expr);
  const [textLabel, setTextLabel] = useState(edge.text);

  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPos({
      left: Math.max(pad, Math.min(clientX - rect.width / 2, vw - rect.width - pad)),
      top: Math.max(pad, Math.min(clientY - 18, vh - rect.height - pad)),
    });
  }, [clientX, clientY]);

  useEffect(() => {
    window.setTimeout(() => {
      firstInputRef.current?.focus();
      firstInputRef.current?.select();
    }, 10);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('[data-var-picker-portal="true"]')) return;
      if (popRef.current && !popRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const tt = edge.tag_type;

  const commitTime = (s: string, e: string) => {
    const s4 = s.replace(/\D/g, '').padStart(4, '0').slice(0, 4);
    const e4 = e.replace(/\D/g, '').padStart(4, '0').slice(0, 4);
    onCommit(
      edge.id,
      {
        tag_type: 'T',
        tag_value: `${s4}${e4}`,
        text: `Time : ${s4.slice(0, 2)}-${e4.slice(0, 2)}`,
      },
      `시간 분기 수정 (${s4}-${e4})`
    );
    onClose();
  };

  const commitDnis = () => {
    const val = dnisVal.trim();
    onCommit(
      edge.id,
      {
        tag_type: 'S',
        tag_value: val,
        text: val ? `DNIS : ${val}` : '이외',
      },
      `DNIS 분기 → ${val || '이외'}`
    );
    onClose();
  };

  const commitCondition = () => {
    const expr = condExpr.trim();
    const lbl = textLabel.trim();
    onCommit(
      edge.id,
      {
        tag_type: 'C',
        tag_value: expr ? edge.tag_value || '1' : '',
        condition_expr: expr,
        text: expr ? lbl || expr : '조건외(else)',
      },
      '조건 분기 수정'
    );
    onClose();
  };

  const commitNormalLabel = () => {
    const lbl = textLabel.trim() || '다음';
    onCommit(edge.id, { text: lbl }, `연결 라벨 수정 (${lbl})`);
    onClose();
  };

  const typeTitle =
    tt === 'T'
      ? '시간 범위 빠른 수정'
      : tt === 'D'
      ? 'DTMF 키 빠른 선택'
      : tt === 'A'
      ? '요일 · 휴일 빠른 선택'
      : tt === 'S'
      ? 'DNIS 빠른 수정'
      : tt === 'C'
      ? '조건 분기 빠른 수정'
      : '연결 라벨 빠른 수정';

  return (
    <div
      ref={popRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: tt === 'C' ? 316 : 264,
        padding: 10,
        borderRadius: 12,
        background: 'var(--surface)',
        border: '1.5px solid var(--primary)',
        boxShadow: 'var(--shadow-modal)',
        zIndex: 82,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--primary)' }}>{typeTitle}</div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            #{edge.source} {sourceNode ? `(${sourceNode.kind_label})` : ''} → #{edge.target}
          </div>
        </div>
        <button
          type="button"
          className="studio-btn is-sm is-icon"
          style={{ width: 22, height: 22, border: 'none' }}
          onClick={onClose}
          title="닫기 (Esc)"
        >
          <X size={13} />
        </button>
      </div>

      {/* TIME (T) */}
      {tt === 'T' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitTime(startHHMM, endHHMM);
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 7 }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', gap: 6 }}>
            <input
              ref={firstInputRef}
              type="text"
              maxLength={4}
              className="studio-input mono"
              style={{ width: '100%', minWidth: 0, height: 30, textAlign: 'center', fontSize: 12.5 }}
              value={startHHMM}
              onChange={(e) => setStartHHMM(e.target.value)}
              placeholder="0900"
            />
            <span style={{ color: 'var(--muted)', fontWeight: 700 }}>~</span>
            <input
              type="text"
              maxLength={4}
              className="studio-input mono"
              style={{ width: '100%', minWidth: 0, height: 30, textAlign: 'center', fontSize: 12.5 }}
              value={endHHMM}
              onChange={(e) => setEndHHMM(e.target.value)}
              placeholder="1800"
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {TIME_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="studio-btn is-sm mono"
                style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                onClick={() => commitTime(p.s, p.e)}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              className={`studio-btn is-sm ${!edge.tag_value ? 'is-primary' : ''}`}
              style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
              onClick={() => {
                onCommit(edge.id, { tag_type: 'T', tag_value: '', text: 'Time : 이외' }, '시간 분기 → 이외');
                onClose();
              }}
            >
              이외(else)
            </button>
          </div>
          <button type="submit" className="studio-btn is-sm is-primary" style={{ justifyContent: 'center' }}>
            <Check size={12} />
            적용 (Enter)
          </button>
        </form>
      )}

      {/* DTMF (D) */}
      {tt === 'D' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
          {DTMF_KEY_OPTIONS.map((k) => {
            const active = edge.tag_value.toUpperCase() === k.toUpperCase();
            return (
              <button
                key={k || 'else'}
                type="button"
                className={`studio-btn is-sm mono ${active ? 'is-primary' : ''}`}
                style={{ justifyContent: 'center', height: 26, fontSize: 11.5 }}
                onClick={() => {
                  onCommit(
                    edge.id,
                    { tag_type: 'D', tag_value: k, text: k ? `DTMF : ${k}` : '이외' },
                    `DTMF 분기 → ${k || '이외'}`
                  );
                  onClose();
                }}
              >
                {k === '' ? '이외' : k}
              </button>
            );
          })}
        </div>
      )}

      {/* DAY / HOLIDAY (A) */}
      {tt === 'A' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
          {DAY_BRANCH_OPTIONS.map((opt) => {
            const active = edge.tag_value.toLowerCase() === opt.value;
            return (
              <button
                key={opt.value || 'else'}
                type="button"
                className={`studio-btn is-sm ${active ? 'is-primary' : ''}`}
                style={{ justifyContent: 'flex-start', height: 27, fontSize: 11.5 }}
                onClick={() => {
                  onCommit(
                    edge.id,
                    {
                      tag_type: 'A',
                      tag_value: opt.value,
                      text: opt.value ? `Day : ${opt.value}` : 'Day : 이외',
                    },
                    `요일 분기 → ${opt.label}`
                  );
                  onClose();
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {/* DNIS (S) */}
      {tt === 'S' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitDnis();
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 7 }}
        >
          <input
            ref={firstInputRef}
            type="text"
            list="wise-inline-dnis-list"
            className="studio-input mono"
            style={{ height: 30, fontSize: 12 }}
            value={dnisVal}
            onChange={(e) => setDnisVal(e.target.value)}
            placeholder="DNIS 번호 (비우면 이외)"
          />
          <datalist id="wise-inline-dnis-list">
            {dnisList.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => {
                onCommit(edge.id, { tag_type: 'S', tag_value: '', text: '이외' }, 'DNIS → 이외');
                onClose();
              }}
            >
              이외(else)
            </button>
            <button type="submit" className="studio-btn is-sm is-primary" style={{ flex: 1, justifyContent: 'center' }}>
              <Check size={12} />
              적용
            </button>
          </div>
        </form>
      )}

      {/* CONDITION (C) */}
      {tt === 'C' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitCondition();
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          <VariableInput
            inputRef={firstInputRef}
            mode="expression"
            variables={variables}
            siteName={siteName}
            value={condExpr}
            onChange={setCondExpr}
            inputStyle={{ height: 30, fontSize: 12 }}
            placeholder="조건식 (예: RET_CD == '0000')"
          />
          <input
            type="text"
            className="studio-input"
            style={{ height: 28, fontSize: 12 }}
            value={textLabel}
            onChange={(e) => setTextLabel(e.target.value)}
            placeholder="표시 라벨 (선택)"
          />
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={() => {
                onCommit(
                  edge.id,
                  { tag_type: 'C', tag_value: '', condition_expr: '', text: '조건외(else)' },
                  '조건 분기 → 이외'
                );
                onClose();
              }}
            >
              이외(else)
            </button>
            <button type="submit" className="studio-btn is-sm is-primary" style={{ flex: 1, justifyContent: 'center' }}>
              <Check size={12} />
              적용
            </button>
          </div>
        </form>
      )}

      {/* NORMAL / OTHER (N) */}
      {tt !== 'T' && tt !== 'D' && tt !== 'A' && tt !== 'S' && tt !== 'C' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitNormalLabel();
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 7 }}
        >
          <input
            ref={firstInputRef}
            type="text"
            className="studio-input"
            style={{ height: 30, fontSize: 12 }}
            value={textLabel}
            onChange={(e) => setTextLabel(e.target.value)}
            placeholder="표시 라벨 (예: 다음)"
          />
          <button type="submit" className="studio-btn is-sm is-primary" style={{ justifyContent: 'center' }}>
            <Check size={12} />
            적용 (Enter)
          </button>
        </form>
      )}
    </div>
  );
};
