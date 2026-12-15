import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, Network, RefreshCw, RotateCcw, Trash2, UploadCloud, X } from 'lucide-react';
import { api } from '../../api/client';
import { GenesysPreflightResponse, GenesysSyncExecuteResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface GenesysHolidaySyncModalProps {
  open: boolean;
  year: string;
  onClose: () => void;
  onSynced?: () => void;
}

export const GenesysHolidaySyncModal: React.FC<GenesysHolidaySyncModalProps> = ({
  open,
  year,
  onClose,
  onSynced,
}) => {
  const toast = useToast();
  const [preflight, setPreflight] = useState<GenesysPreflightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [memo, setMemo] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [autoCreateTables, setAutoCreateTables] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [result, setResult] = useState<GenesysSyncExecuteResponse | null>(null);

  const effectiveYear = year && year.toLowerCase() !== 'all' ? year : undefined;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreflight(null);
    setResult(null);
    setConfirmText('');
    setMemo('');
    setAutoCreateTables(true);
    setLoading(true);
    api
      .preflightGenesysHolidaySync(effectiveYear)
      .then((res) => {
        if (!cancelled) setPreflight(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreflight(null);
          toast.push('err', err instanceof Error ? err.message : 'Genesys 휴일 사전 점검 실패');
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

  const requiredConfirm = preflight?.required_confirm_text || 'Genesys반영';

  const runExecute = async (onlyChangeKeys?: string[]) => {
    if (!preflight?.can_execute || confirmText.trim() !== requiredConfirm) return;
    setSubmitting(true);
    try {
      const res = await api.executeGenesysHolidaySync({
        year: effectiveYear,
        memo: memo.trim(),
        confirm_text: confirmText.trim(),
        auto_create_missing_tables: autoCreateTables,
        only_change_keys: onlyChangeKeys,
      });
      setResult(res);
      onSynced?.();
      if (res.failed === 0) {
        toast.push(
          'ok',
          `Genesys CME 반영 완료 (성공 ${res.succeeded} · 스킵 ${res.skipped})`
        );
        onClose();
      } else {
        toast.push(
          'warn',
          `일부 실패: 성공 ${res.succeeded} · 스킵 ${res.skipped} · 실패 ${res.failed}건 (실패 항목만 재시도 가능)`
        );
      }
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Genesys CME 반영 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runExecute();
  };

  const handleDiscardAll = async () => {
    const cnt = result ? result.failed_change_keys.length : preflight?.total_changes ?? 0;
    if (cnt <= 0) return;
    if (
      !window.confirm(
        `Genesys CME에 미반영된 로컬 변경점 ${cnt}건을 모두 삭제할까요?\n(실제 Genesys Config Server 데이터는 변경되지 않습니다.)`
      )
    ) {
      return;
    }
    setDiscarding(true);
    try {
      const res = await api.discardAllGenesysLocalHolidays(effectiveYear);
      toast.push('ok', `Genesys 미반영 변경점 ${res.deleted_count}건 삭제 완료`);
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
        style={{ maxWidth: 740, width: '92vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Network size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>
              Genesys CME 휴일 반영 ({effectiveYear ? `${effectiveYear}년` : '전체 연도'})
            </span>
          </div>
          <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={() => !submitting && onClose()}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {loading ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={13} className="animate-spin" /> Genesys Config Server 비교 중...
            </div>
          ) : result ? (
            /* Partial / Detailed Result View with Selective Retry */
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="pill pill-ok mono">성공 {result.succeeded}건</span>
                <span className="pill pill-muted mono">스킵 {result.skipped}건</span>
                <span className={`pill ${result.failed > 0 ? 'pill-err' : 'pill-muted'} mono`}>
                  실패 {result.failed}건
                </span>
              </div>
              {result.failed > 0 && (
                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 8,
                    background: 'var(--err-bg)',
                    color: 'var(--err-fg)',
                    fontSize: 12,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                  <span>
                    성공한 {result.cleared_count}건은 반영 완료되었고, 실패한 {result.failed}건만 로컬에 유지됩니다.
                    아래 버튼으로 실패한 항목만 재시도할 수 있습니다.
                  </span>
                </div>
              )}
              <div className="studio-table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>상태</th>
                      <th>날짜</th>
                      <th>센터</th>
                      <th>CfgStatTable</th>
                      <th>결과 메시지</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.results.map((r, idx) => (
                      <tr key={`${r.date}-${r.table_name}-${idx}`}>
                        <td>
                          <span
                            className={`pill ${
                              r.status === 'OK' ? 'pill-ok' : r.status === 'SKIPPED' ? 'pill-muted' : 'pill-err'
                            }`}
                            style={{ fontSize: 10 }}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: 11 }}>
                          {r.date.length === 8 ? `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}` : r.date}
                        </td>
                        <td style={{ fontSize: 11.5 }}>{r.center_name}</td>
                        <td className="mono" style={{ fontSize: 11 }}>
                          {r.table_name}
                          {r.created_table && (
                            <span className="pill pill-info" style={{ fontSize: 9.5, marginLeft: 5 }}>
                              신규생성
                            </span>
                          )}
                        </td>
                        <td style={{ fontSize: 11.5, color: r.status === 'FAILED' ? 'var(--err-fg)' : 'var(--muted)' }}>
                          {r.message || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : preflight ? (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="pill pill-ok mono">추가 {preflight.counts.ADD}건</span>
                <span className="pill pill-info mono">수정 {preflight.counts.UPDATE}건</span>
                <span className="pill pill-err mono">삭제 {preflight.counts.REMOVE}건</span>
                {preflight.new_table_count > 0 && (
                  <span className="pill pill-warn mono">신규 StatTable {preflight.new_table_count}개 생성 예정</span>
                )}
              </div>

              {preflight.changes.length > 0 && (
                <div className="studio-table-wrap" style={{ maxHeight: 250, overflowY: 'auto' }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>구분</th>
                        <th>날짜</th>
                        <th>센터</th>
                        <th>CfgStatTable</th>
                        <th>설명</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preflight.changes.slice(0, 120).map((ch) => (
                        <tr key={ch.change_key}>
                          <td>
                            <span
                              className={`pill ${
                                ch.op === 'REMOVE' ? 'pill-err' : ch.op === 'ADD' ? 'pill-ok' : 'pill-info'
                              }`}
                              style={{ fontSize: 10 }}
                            >
                              {ch.op}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {ch.holiday_date.slice(0, 4)}-{ch.holiday_date.slice(4, 6)}-{ch.holiday_date.slice(6, 8)}
                          </td>
                          <td style={{ fontSize: 11.5 }}>{ch.center_name}</td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {ch.stat_table_name}
                            {ch.will_create_table && (
                              <span className="pill pill-warn" style={{ fontSize: 9.5, marginLeft: 5 }}>
                                신규
                              </span>
                            )}
                          </td>
                          <td style={{ fontSize: 11.5 }}>{ch.is_deleted ? '숏컷 해제' : ch.holiday_desc || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {preflight.changes.length > 120 && (
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  상위 120건만 미리보기로 표시됩니다. 외 {(preflight.changes.length - 120).toLocaleString()}건 포함{' '}
                  <strong>전체 {preflight.changes.length.toLocaleString()}건</strong>이 Genesys CME에 반영됩니다.
                </div>
              )}

              {preflight.new_table_count > 0 && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 12,
                    color: 'var(--text)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={autoCreateTables}
                    onChange={(e) => setAutoCreateTables(e.target.checked)}
                    disabled={submitting}
                  />
                  CME에 아직 없는 CfgStatTable 자동 생성 (<span className="mono">CFGSpecialDayTable · CFGEnabled</span>)
                </label>
              )}

              {preflight.block_reasons.length > 0 && (
                <div style={{ padding: '9px 11px', borderRadius: 8, background: 'var(--warn-bg)', color: 'var(--warn-fg)', fontSize: 11.5 }}>
                  <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 3 }}>
                    <Lock size={12} /> Genesys CME 반영이 차단되어 있습니다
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
                    placeholder="예: 2026년 추석 연휴 Genesys 반영"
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
            {((!result && preflight && preflight.total_changes > 0) || (result && result.failed > 0)) && (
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
            {result && result.failed > 0 ? (
              <button
                type="button"
                className="studio-btn is-sync-cta has-pending"
                disabled={submitting || discarding || result.failed_change_keys.length === 0}
                onClick={() => runExecute(result.failed_change_keys)}
              >
                <RotateCcw size={14} />
                {submitting ? '재시도 중...' : `실패 항목만 재시도 (${result.failed_change_keys.length}건)`}
              </button>
            ) : result ? (
              <button type="button" className="studio-btn is-primary" onClick={onClose}>
                <CheckCircle2 size={14} />
                완료
              </button>
            ) : (
              <button
                type="submit"
                className="studio-btn is-sync-cta has-pending"
                disabled={!preflight?.can_execute || confirmText.trim() !== requiredConfirm || submitting || discarding}
              >
                <UploadCloud size={14} />
                {submitting ? 'Genesys 반영 중...' : `Genesys CME 반영 (${preflight?.total_changes ?? 0}건)`}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
