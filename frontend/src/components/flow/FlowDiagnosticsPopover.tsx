import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, Info, ShieldCheck, X } from 'lucide-react';
import { FlowDiagnosticItem, FlowDiagnosticsResult } from '../../editor/flowDiagnostics';

interface FlowDiagnosticsPopoverProps {
  diagnostics: FlowDiagnosticsResult;
  showOrphans: boolean;
  onToggleOrphans: () => void;
  onJumpToItem: (item: FlowDiagnosticItem) => void;
}

/**
 * Calm, non-blocking real-time flow diagnostics badge & floating popover.
 * - Completely hidden when 0 active-flow issues exist.
 * - NEVER blocks editing, dragging, or saving.
 * - Explicitly notes that intentionally disconnected (standby/orphan) nodes are excluded.
 */
export const FlowDiagnosticsPopover: React.FC<FlowDiagnosticsPopoverProps> = ({
  diagnostics,
  showOrphans,
  onToggleOrphans,
  onJumpToItem,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const total = diagnostics.items.length;
  if (total === 0) return null;

  const hasError = diagnostics.errorCount > 0;
  const hasWarn = diagnostics.warnCount > 0;
  const pillClass = hasError ? 'pill-err' : hasWarn ? 'pill-warn' : 'pill-muted';

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className={`pill ${pillClass} mono`}
        style={{
          cursor: 'pointer',
          height: 28,
          padding: '0 8px',
          gap: 5,
          fontSize: 11,
          fontWeight: 700,
        }}
        onClick={() => setOpen((v) => !v)}
        title="활성 흐름 실시간 점검 (작업·저장을 방해하지 않습니다)"
      >
        {hasError ? <AlertCircle size={12} /> : hasWarn ? <AlertTriangle size={12} /> : <Info size={12} />}
        점검 {total}
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: 344,
            maxHeight: 410,
            display: 'flex',
            flexDirection: 'column',
            borderRadius: 12,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-modal)',
            zIndex: 65,
            overflow: 'hidden',
          }}
        >
          {/* Header */}
          <div
            style={{
              padding: '9px 12px',
              background: 'var(--surface-alt)',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <ShieldCheck size={14} style={{ color: 'var(--primary)', flexShrink: 0 }} />
              <span style={{ fontSize: 12.5, fontWeight: 800 }}>활성 흐름 점검</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                {diagnostics.errorCount > 0 ? `오류 ${diagnostics.errorCount}` : ''}
                {diagnostics.errorCount > 0 && (diagnostics.warnCount > 0 || diagnostics.cautionCount > 0) ? ' · ' : ''}
                {diagnostics.warnCount > 0 ? `경고 ${diagnostics.warnCount}` : ''}
                {diagnostics.warnCount > 0 && diagnostics.cautionCount > 0 ? ' · ' : ''}
                {diagnostics.cautionCount > 0 ? `참고 ${diagnostics.cautionCount}` : ''}
              </span>
            </div>
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              style={{ width: 22, height: 22, border: 'none' }}
              onClick={() => setOpen(false)}
            >
              <X size={13} />
            </button>
          </div>

          {/* Diagnostic items */}
          <div style={{ flex: 1, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {diagnostics.items.map((item) => {
              const sevColor =
                item.severity === 'error'
                  ? 'var(--err-fg)'
                  : item.severity === 'warn'
                  ? 'var(--warn-fg)'
                  : 'var(--muted)';
              const sevTag =
                item.severity === 'error' ? '오류' : item.severity === 'warn' ? '경고' : '참고';
              const sevBg =
                item.severity === 'error'
                  ? 'var(--err-bg)'
                  : item.severity === 'warn'
                  ? 'var(--warn-bg)'
                  : 'var(--surface-alt)';

              return (
                <button
                  key={item.id}
                  type="button"
                  className="ctx-menu-item"
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '7px 9px',
                    border: '1px solid var(--table-grid-line)',
                    borderRadius: 9,
                    background: 'var(--surface)',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    onJumpToItem(item);
                    setOpen(false);
                  }}
                >
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: sevBg,
                      color: sevColor,
                      flexShrink: 0,
                      marginTop: 1,
                    }}
                  >
                    {sevTag}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', lineHeight: 1.35 }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.38, marginTop: 2 }}>
                      {item.detail}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Calm reassuring footer for intentionally disconnected standby nodes */}
          <div
            style={{
              padding: '7px 11px',
              borderTop: '1px solid var(--border)',
              background: 'var(--surface-alt)',
              fontSize: 10.5,
              color: 'var(--muted)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span>
              {diagnostics.standbyCount > 0
                ? `미연결 대기 노드 ${diagnostics.standbyCount}개는 점검에서 제외됨`
                : '편집·저장을 차단하지 않는 참고용 점검입니다.'}
            </span>
            {diagnostics.standbyCount > 0 && (
              <button
                type="button"
                onClick={onToggleOrphans}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--primary)',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  flexShrink: 0,
                  padding: 0,
                }}
              >
                {showOrphans ? '대기 숨김' : '대기 표시'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
