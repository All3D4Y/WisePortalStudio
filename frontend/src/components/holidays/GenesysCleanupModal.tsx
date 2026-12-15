import React, { useEffect, useState } from 'react';
import { Clock, Eye, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import { GenesysCleanupConfigDto, GenesysCleanupExecuteResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface GenesysCleanupModalProps {
  open: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onCleaned?: () => void;
}

export const GenesysCleanupModal: React.FC<GenesysCleanupModalProps> = ({
  open,
  isAdmin,
  onClose,
  onCleaned,
}) => {
  const toast = useToast();
  const [config, setConfig] = useState<GenesysCleanupConfigDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [retentionDays, setRetentionDays] = useState<string>('365');
  const [savingConfig, setSavingConfig] = useState(false);

  const [preview, setPreview] = useState<GenesysCleanupExecuteResponse | null>(null);
  const [runningPreview, setRunningPreview] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [executing, setExecuting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreview(null);
    setConfirmText('');
    setLoading(true);
    api
      .genesysCleanupConfig()
      .then((res) => {
        if (cancelled) return;
        setConfig(res);
        setAutoEnabled(Boolean(res.enabled));
        setRetentionDays(String(res.retention_days || 365));
      })
      .catch((err) => {
        if (!cancelled) toast.push('err', err instanceof Error ? err.message : '정리 설정 조회 실패');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, toast]);

  if (!open) return null;

  const parsedDays = Math.max(1, Math.min(3650, parseInt(retentionDays, 10) || 365));

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const saved = await api.saveGenesysCleanupConfig({
        enabled: autoEnabled,
        retention_days: parsedDays,
      });
      setConfig(saved);
      setRetentionDays(String(saved.retention_days));
      toast.push(
        'ok',
        saved.enabled
          ? `자동 정리 활성화 (${saved.retention_days}일 경과 시 매일 03:30 정리)`
          : `자동 정리 해제됨 (수동 모드 · 기준 ${saved.retention_days}일)`
      );
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '정리 설정 저장 실패');
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePreview = async () => {
    setRunningPreview(true);
    try {
      const res = await api.executeGenesysCleanup({
        older_than_days: parsedDays,
        dry_run: true,
      });
      setPreview(res);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '정리 대상 미리보기 실패');
    } finally {
      setRunningPreview(false);
    }
  };

  const handleExecuteCleanup = async () => {
    if (confirmText.trim() !== '과거휴일삭제') return;
    setExecuting(true);
    try {
      const res = await api.executeGenesysCleanup({
        older_than_days: parsedDays,
        dry_run: false,
        confirm_text: confirmText.trim(),
      });
      setPreview(res);
      setConfirmText('');
      toast.push(
        res.failed_count === 0 ? 'ok' : 'warn',
        `과거 StatDay 정리 완료 (테이블 해제 ${res.detached_table_count} · 삭제 ${res.deleted_day_count} · 실패 ${res.failed_count})`
      );
      onCleaned?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '과거 휴일 삭제 실패');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !executing && !savingConfig && onClose()}>
      <div
        className="modal-card"
        style={{ maxWidth: 620, width: '92vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Clock size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>과거 CfgStatDay 정리 설정 (수동 / 자동)</span>
          </div>
          <button
            type="button"
            className="studio-btn is-icon"
            disabled={executing || savingConfig}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {loading ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={13} className="animate-spin" /> 설정 불러오는 중...
            </div>
          ) : (
            <>
              {/* Auto / Retention Policy Card */}
              <div
                style={{
                  padding: 13,
                  borderRadius: 10,
                  background: 'var(--surface-alt)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 13 }}>자동 정리 스케줄</div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                      켜면 매일 03:30(KST) 기준 일수 경과 StatDay의 테이블 숏컷을 먼저 해제한 뒤 삭제합니다.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoEnabled}
                    disabled={!isAdmin || savingConfig || config?.noop}
                    onClick={() => setAutoEnabled((v) => !v)}
                    style={{
                      position: 'relative',
                      width: 44,
                      height: 24,
                      borderRadius: 999,
                      border: 'none',
                      padding: 0,
                      flexShrink: 0,
                      cursor: isAdmin ? 'pointer' : 'not-allowed',
                      background: autoEnabled ? 'var(--primary)' : 'var(--border-strong, var(--border))',
                      transition: 'background 160ms ease',
                    }}
                  >
                    <span
                      style={{
                        position: 'absolute',
                        top: 3,
                        left: autoEnabled ? 23 : 3,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: '#ffffff',
                        boxShadow: '0 1px 3px rgba(15,23,42,0.28)',
                        transition: 'left 160ms ease',
                      }}
                    />
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>보관 기준 일수</label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    className="studio-input mono"
                    style={{ width: 96 }}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                    disabled={!isAdmin || savingConfig}
                  />
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>일 지난 과거 StatDay 정리</span>
                  <div style={{ flex: 1 }} />
                  {isAdmin && (
                    <button
                      type="button"
                      className="studio-btn is-sm is-primary"
                      disabled={savingConfig || config?.noop}
                      onClick={handleSaveConfig}
                    >
                      <Save size={12} />
                      {savingConfig ? '저장 중...' : '정책 저장'}
                    </button>
                  )}
                </div>

                {config?.last_run_at && (
                  <div style={{ fontSize: 11, color: 'var(--muted)', borderTop: '1px solid var(--border)', paddingTop: 7 }}>
                    최근 실행: <span className="mono">{config.last_run_at}</span> · {config.last_message || '-'}
                  </div>
                )}
              </div>

              {/* Manual Preview & Cleanup Card */}
              <div
                style={{
                  padding: 13,
                  borderRadius: 10,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 13 }}>수동 정리 미리보기 / 즉시 실행</div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>
                      먼저 미리보기로 삭제 대상과 연결된 StatTable을 확인한 뒤 실행하세요.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    disabled={!isAdmin || runningPreview || config?.noop}
                    onClick={handlePreview}
                  >
                    <Eye size={13} className={runningPreview ? 'animate-spin' : ''} />
                    {runningPreview ? '조회 중...' : `미리보기 (${parsedDays}일 이전)`}
                  </button>
                </div>

                {preview && (
                  <>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span className="pill pill-chip mono">기준일 &lt; {preview.cutoff_date}</span>
                      <span className="pill pill-warn mono">대상 {preview.candidate_count}건</span>
                      {!preview.dry_run && (
                        <>
                          <span className="pill pill-ok mono">삭제 {preview.deleted_day_count}건</span>
                          <span className="pill pill-info mono">테이블 해제 {preview.detached_table_count}개</span>
                        </>
                      )}
                    </div>

                    {preview.candidates.length > 0 ? (
                      <div className="studio-table-wrap" style={{ maxHeight: 190, overflowY: 'auto' }}>
                        <table className="studio-table">
                          <thead>
                            <tr>
                              <th>일자</th>
                              <th>StatDay 이름</th>
                              <th>연결된 StatTable</th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.candidates.map((c) => (
                              <tr key={c.dbid}>
                                <td className="mono" style={{ fontSize: 11 }}>{c.formatted_date}</td>
                                <td className="mono" style={{ fontSize: 11.5 }}>{c.name}</td>
                                <td style={{ fontSize: 11, color: 'var(--muted)' }}>
                                  {c.linked_tables.length > 0 ? c.linked_tables.join(', ') : '(연결 없음)'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 2px' }}>
                        {preview.cutoff_date} 이전의 과거 CfgStatDay가 없습니다.
                      </div>
                    )}

                    {isAdmin && preview.dry_run && preview.candidate_count > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                        <input
                          type="text"
                          className="studio-input mono"
                          style={{ flex: 1 }}
                          placeholder="확인 입력: 과거휴일삭제"
                          value={confirmText}
                          onChange={(e) => setConfirmText(e.target.value)}
                          disabled={executing}
                        />
                        <button
                          type="button"
                          className="studio-btn"
                          style={{
                            background: 'var(--danger-bg)',
                            borderColor: 'var(--danger-border)',
                            color: 'var(--danger-fg)',
                            fontWeight: 700,
                          }}
                          disabled={executing || confirmText.trim() !== '과거휴일삭제'}
                          onClick={handleExecuteCleanup}
                        >
                          <Trash2 size={13} />
                          {executing ? '삭제 중...' : `${preview.candidate_count}건 삭제 실행`}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="studio-btn is-primary" disabled={executing || savingConfig} onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
