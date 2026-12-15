import React, { useEffect, useState } from 'react';
import { Database, Lock, RefreshCw, Trash2, UploadCloud, X } from 'lucide-react';
import { api } from '../../api/client';
import { HolidayPreflightResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface HolidaySyncModalProps {
  open: boolean;
  year: string;
  onClose: () => void;
  onSynced?: () => void;
}

export const HolidaySyncModal: React.FC<HolidaySyncModalProps> = ({ open, year, onClose, onSynced }) => {
  const toast = useToast();
  const [preflight, setPreflight] = useState<HolidayPreflightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [memo, setMemo] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const effectiveYear = year && year.toLowerCase() !== 'all' ? year : undefined;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreflight(null);
    setConfirmText('');
    setMemo('');
    setLoading(true);
    api
      .preflightHolidaySync(effectiveYear)
      .then((res) => {
        if (!cancelled) setPreflight(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreflight(null);
          toast.push('err', err instanceof Error ? err.message : '휴일 사전 점검 실패');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, effectiveYear, toast]);

  if (!open) return null;

  const requiredConfirm = preflight?.required_confirm_text || '휴일반영';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preflight?.can_execute || confirmText.trim() !== requiredConfirm) return;
    setSubmitting(true);
    try {
      const res = await api.executeHolidaySync({
        year: effectiveYear,
        memo: memo.trim(),
        confirm_text: confirmText.trim(),
      });
      toast.push(
        'ok',
        `Oracle MASTER_HOLIDAY 반영 완료 (추가 ${res.oracle_result.inserted} · 수정 ${res.oracle_result.updated} · 삭제 ${res.oracle_result.deleted})`
      );
      onSynced?.();
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '휴일 Oracle 반영 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDiscardAll = async () => {
    if (!preflight || preflight.total_changes <= 0) return;
    if (
      !window.confirm(
        `Oracle에 반영되지 않은 IVR 로컬 변경점 ${preflight.total_changes}건을 모두 삭제할까요?\n(실제 Oracle DB 데이터는 변경되지 않습니다.)`
      )
    ) {
      return;
    }
    setDiscarding(true);
    try {
      const res = await api.discardAllLocalHolidays(effectiveYear);
      toast.push('ok', `IVR 미반영 변경점 ${res.deleted_count}건 삭제 완료`);
      onSynced?.();
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '변경점 삭제 실패');
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !submitting && !discarding && onClose()}>
      <form
        className="modal-card"
        style={{ maxWidth: 660, maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Database size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>
              Oracle 휴일 마스터 반영 ({effectiveYear ? `${effectiveYear}년` : '전체 연도'})
            </span>
          </div>
          <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={() => !submitting && onClose()}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {loading ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={13} className="animate-spin" /> Oracle 비교 중...
            </div>
          ) : preflight ? (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill pill-ok mono">추가 {preflight.counts.INSERT}건</span>
                <span className="pill pill-info mono">수정 {preflight.counts.UPDATE}건</span>
                <span className="pill pill-err mono">삭제 {preflight.counts.DELETE}건</span>
              </div>

              {preflight.changes.length > 0 && (
                <div className="studio-table-wrap" style={{ maxHeight: 240, overflowY: 'auto' }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>구분</th>
                        <th>날짜</th>
                        <th>사이트</th>
                        <th>유형</th>
                        <th>설명</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preflight.changes.slice(0, 120).map((ch, idx) => (
                        <tr key={`${ch.site_code}-${ch.holiday_date}-${idx}`}>
                          <td>
                            <span
                              className={`pill ${ch.op === 'DELETE' ? 'pill-err' : ch.op === 'INSERT' ? 'pill-ok' : 'pill-info'}`}
                              style={{ fontSize: 10 }}
                            >
                              {ch.op}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {ch.holiday_date.slice(0, 4)}-{ch.holiday_date.slice(4, 6)}-{ch.holiday_date.slice(6, 8)}
                          </td>
                          <td style={{ fontSize: 11.5 }}>
                            {ch.site_name} (#{ch.site_code})
                          </td>
                          <td style={{ fontSize: 11 }}>{ch.holiday_type === '1' ? '공휴일(1)' : '지정휴일(2)'}</td>
                          <td style={{ fontSize: 11.5 }}>{ch.is_deleted ? '삭제' : ch.holiday_desc || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {preflight.changes.length > 120 && (
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  상위 120건만 미리보기로 표시됩니다. 외 {(preflight.changes.length - 120).toLocaleString()}건 포함{' '}
                  <strong>전체 {preflight.changes.length.toLocaleString()}건</strong>이 Oracle에 반영됩니다.
                </div>
              )}

              {preflight.block_reasons.length > 0 && (
                <div style={{ padding: '9px 11px', borderRadius: 8, background: 'var(--warn-bg)', color: 'var(--warn-fg)', fontSize: 11.5 }}>
                  <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 3 }}>
                    <Lock size={12} /> Oracle DB 안전 잠금으로 반영이 차단되어 있습니다
                  </div>
                  {preflight.block_reasons.map((r, i) => (
                    <div key={i}>• {r}</div>
                  ))}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>반영 메모 (선택)</label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%', marginTop: 4 }}
                    placeholder="예: 2026년 추석 연휴 일괄 등록"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value)}
                    disabled={!preflight.can_execute || submitting}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                    안전 확인 입력 (<span className="mono" style={{ color: 'var(--text)' }}>{requiredConfirm}</span>)
                  </label>
                  <input
                    type="text"
                    className="studio-input mono"
                    style={{ width: '100%', marginTop: 4 }}
                    placeholder={requiredConfirm}
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    disabled={!preflight.can_execute || submitting}
                  />
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div>
            {preflight && preflight.total_changes > 0 && (
              <button
                type="button"
                className="studio-btn"
                style={{ color: 'var(--err-fg)', borderColor: 'var(--err-border)' }}
                disabled={submitting || discarding}
                onClick={handleDiscardAll}
              >
                <Trash2 size={13} />
                {discarding ? '삭제 중...' : '변경점 전체 삭제'}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="studio-btn" disabled={submitting || discarding} onClick={() => !submitting && !discarding && onClose()}>
              닫기
            </button>
            <button
              type="submit"
              className="studio-btn is-sync-cta has-pending"
              disabled={!preflight?.can_execute || confirmText.trim() !== requiredConfirm || submitting || discarding}
            >
              <UploadCloud size={14} />
              {submitting ? 'Oracle 반영 중...' : `MASTER_HOLIDAY 반영 (${preflight?.total_changes ?? 0}건)`}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
