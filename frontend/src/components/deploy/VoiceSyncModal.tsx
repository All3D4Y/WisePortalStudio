import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, RefreshCw, Server, UploadCloud, Volume2, X } from 'lucide-react';
import { api } from '../../api/client';
import { DeployConfigDto, VoicePreflightResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface VoiceSyncModalProps {
  open: boolean;
  onClose: () => void;
  onSynced?: () => void;
}

export const VoiceSyncModal: React.FC<VoiceSyncModalProps> = ({ open, onClose, onSynced }) => {
  const toast = useToast();
  const [config, setConfig] = useState<DeployConfigDto | null>(null);
  const [selectedServers, setSelectedServers] = useState<number[]>([2]);
  const [preflight, setPreflight] = useState<VoicePreflightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [memo, setMemo] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const reqIdRef = useRef(0);

  const loadPf = useCallback(
    async (servers: number[]) => {
      const reqId = ++reqIdRef.current;
      setLoading(true);
      try {
        const res = await api.preflightVoiceSync(servers);
        if (reqId !== reqIdRef.current) return;
        setPreflight(res);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        setPreflight(null);
        toast.push('err', err instanceof Error ? err.message : '음성 반영 사전 점검 실패');
      } finally {
        if (reqId === reqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!open) return;
    setSelectedServers([2]);
    setPreflight(null);
    setConfirmText('');
    setMemo('');
    let cancelled = false;
    api
      .deployConfig()
      .then((c) => {
        if (cancelled) return;
        setConfig(c);
        loadPf([2]);
      })
      .catch((err) => {
        if (cancelled) return;
        toast.push('err', err instanceof Error ? err.message : '배포 설정 조회 실패');
      });
    return () => {
      cancelled = true;
    };
  }, [open, loadPf, toast]);

  if (!open) return null;

  const toggleServer = (code: number) => {
    if (submitting) return;
    setConfirmText('');
    const next = selectedServers.includes(code)
      ? selectedServers.filter((c) => c !== code)
      : [...selectedServers, code];
    const safe = next.length > 0 ? next : [code];
    setSelectedServers(safe);
    loadPf(safe);
  };

  const requiredConfirm = preflight?.required_confirm_text || '반영한다';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preflight?.can_execute || confirmText.trim() !== requiredConfirm) return;
    setSubmitting(true);
    try {
      const res = await api.executeVoiceSync({
        server_codes: selectedServers,
        memo: memo.trim(),
        confirm_text: confirmText.trim(),
      });
      const hasIssue = res.status !== 'OK' || Boolean(res.oracle_error);
      if (hasIssue) {
        const detailMsg = res.oracle_error
          ? `Oracle 오류: ${res.oracle_error}`
          : `상태: ${res.status}`;
        toast.push(
          'warn',
          `음성 서버 반영 부분 완료 (.vce ${res.uploaded_vce_count}건 · ${detailMsg})`
        );
        onSynced?.();
        loadPf(selectedServers);
        return;
      }
      toast.push(
        'ok',
        `음성 서버 반영 완료 (.vce ${res.uploaded_vce_count}건 · Oracle ${res.oracle_synced ? '반영' : '미반영'})`
      );
      onSynced?.();
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '음성 서버 반영 실패');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !submitting && onClose()}>
      <form
        className="modal-card"
        style={{ maxWidth: 680, maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Volume2 size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>로컬 음성 변경사항 서버 반영</span>
          </div>
          <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={() => !submitting && onClose()}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {(config?.servers || []).map((srv) => {
              const checked = selectedServers.includes(srv.device_code);
              return (
                <button
                  key={srv.device_code}
                  type="button"
                  onClick={() => toggleServer(srv.device_code)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 3,
                    padding: '9px 10px',
                    borderRadius: 9,
                    border: checked ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                    background: checked ? 'var(--chip-bg)' : 'var(--surface-alt)',
                    cursor: 'pointer',
                    opacity: srv.can_deploy ? 1 : 0.72,
                  }}
                >
                  <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 12 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Server size={12} /> {srv.device_desc}
                    </span>
                    <span className={`pill ${srv.is_test ? 'pill-info' : 'pill-chip'}`} style={{ fontSize: 10 }}>
                      {srv.is_test ? 'TEST' : '운영'}
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    {srv.device_ip}
                  </div>
                </button>
              );
            })}
          </div>

          {loading ? (
            <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <RefreshCw size={13} className="animate-spin" /> 대기 목록 확인 중...
            </div>
          ) : preflight ? (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="pill pill-info mono">신규 폴더 {preflight.folder_count}건</span>
                <span className="pill pill-chip mono">음성 항목 {preflight.item_count}건</span>
                <span className="pill pill-ok mono">.vce 바이너리 업로드 {preflight.binary_upload_count}건</span>
                <span className={`pill ${preflight.oracle_writes_active ? 'pill-ok' : 'pill-muted'}`}>
                  Oracle 메타: {preflight.oracle_writes_active ? '반영' : '미반영'}
                </span>
              </div>

              {preflight.items.length > 0 && (
                <div className="studio-table-wrap" style={{ maxHeight: 220, overflowY: 'auto' }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>구분</th>
                        <th>파일 경로</th>
                        <th>멘트 설명</th>
                        <th>오디오</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preflight.items.map((it) => (
                        <tr key={it.id}>
                          <td>
                            <span className={`pill ${it.is_deleted ? 'pill-err' : it.is_local_only ? 'pill-ok' : 'pill-info'}`} style={{ fontSize: 10 }}>
                              {it.is_deleted ? '삭제' : it.is_local_only ? '신규' : '수정'}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>{it.file_path}</td>
                          <td style={{ fontSize: 11.5 }}>{it.script_text || '-'}</td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {it.has_audio_binary ? `${(it.audio_bytes / 1024).toFixed(1)}KB` : '메타만'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {preflight.block_reasons.length > 0 && (
                <div style={{ padding: '9px 11px', borderRadius: 8, background: 'var(--warn-bg)', color: 'var(--warn-fg)', fontSize: 11.5 }}>
                  <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 3 }}>
                    <Lock size={12} /> 서버 안전 잠금으로 반영이 차단되어 있습니다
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
                    placeholder="예: 신규 TTS 안내 멘트 3건 반영"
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

        <div className="modal-footer">
          <button type="button" className="studio-btn" disabled={submitting} onClick={() => !submitting && onClose()}>
            닫기
          </button>
          <button
            type="submit"
            className="studio-btn is-primary"
            disabled={!preflight?.can_execute || confirmText.trim() !== requiredConfirm || submitting}
          >
            <UploadCloud size={14} />
            {submitting ? '반영 중...' : '서버 반영 실행'}
          </button>
        </div>
      </form>
    </div>
  );
};
