import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  UploadCloud,
  Volume2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  BackupSnapshotItem,
  DeployConfigDto,
  DeployHistoryDto,
  ScenarioPreflightResponse,
} from '../../types/studio';
import { SegmentedTabs } from '../SegmentedTabs';
import { useToast } from '../Toast';

interface ScenarioDeployModalProps {
  open: boolean;
  siteCode: number;
  scenarioCode: number;
  scenarioName: string;
  onClose: () => void;
  onDeployed?: () => void;
}

type ModalTab = 'deploy' | 'history';

export const ScenarioDeployModal: React.FC<ScenarioDeployModalProps> = ({
  open,
  siteCode,
  scenarioCode,
  scenarioName,
  onClose,
  onDeployed,
}) => {
  const toast = useToast();
  const [tab, setTab] = useState<ModalTab>('deploy');
  const [config, setConfig] = useState<DeployConfigDto | null>(null);
  const [selectedServers, setSelectedServers] = useState<number[]>([2]);
  const [preflight, setPreflight] = useState<ScenarioPreflightResponse | null>(null);
  const [loadingPf, setLoadingPf] = useState(false);
  const [includeVoices, setIncludeVoices] = useState(true);
  const [memo, setMemo] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<{
    status: string;
    backup_name: string;
    server_codes: number[];
    readback_verified: boolean;
    oracle_synced: boolean;
    oracle_error: string | null;
  } | null>(null);

  // History / Rollback tab state
  const [history, setHistory] = useState<DeployHistoryDto[]>([]);
  const [oracleBackups, setOracleBackups] = useState<BackupSnapshotItem[]>([]);
  const [loadingHist, setLoadingHist] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<{
    label: string;
    deployHistoryId?: number;
    backupName?: string;
  } | null>(null);
  const [rollbackConfirm, setRollbackConfirm] = useState('');
  const [rollbackMemo, setRollbackMemo] = useState('');

  const targetId = `${siteCode}-${scenarioCode}`;
  const preflightReqIdRef = useRef(0);
  const historyReqIdRef = useRef(0);

  const runPreflight = useCallback(
    async (servers: number[]) => {
      if (servers.length === 0) return;
      const reqId = ++preflightReqIdRef.current;
      setLoadingPf(true);
      try {
        const res = await api.preflightScenarioDeploy({
          site_code: siteCode,
          scenario_code: scenarioCode,
          server_codes: servers,
        });
        if (reqId !== preflightReqIdRef.current) return;
        setPreflight(res);
      } catch (err) {
        if (reqId !== preflightReqIdRef.current) return;
        setPreflight(null);
        toast.push('err', err instanceof Error ? err.message : '배포 사전 점검 실패');
      } finally {
        if (reqId === preflightReqIdRef.current) {
          setLoadingPf(false);
        }
      }
    },
    [siteCode, scenarioCode, toast]
  );

  const loadHistory = useCallback(async () => {
    const reqId = ++historyReqIdRef.current;
    setLoadingHist(true);
    try {
      const [hRes, bRes] = await Promise.all([
        api.deployHistory({ target_id: targetId, limit: 40 }),
        api.scenarioBackups(siteCode, scenarioCode).catch(() => ({ items: [] as BackupSnapshotItem[] })),
      ]);
      if (reqId !== historyReqIdRef.current) return;
      setHistory(hRes.items);
      setOracleBackups(bRes.items || []);
    } catch (err) {
      if (reqId !== historyReqIdRef.current) return;
      toast.push('err', err instanceof Error ? err.message : '배포·백업 이력 조회 실패');
    } finally {
      if (reqId === historyReqIdRef.current) {
        setLoadingHist(false);
      }
    }
  }, [siteCode, scenarioCode, targetId, toast]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setTab('deploy');
    setSelectedServers([2]);
    setPreflight(null);
    setHistory([]);
    setOracleBackups([]);
    setConfirmText('');
    setMemo('');
    setLastResult(null);
    setRollbackTarget(null);
    setRollbackConfirm('');
    setRollbackMemo('');
    api
      .deployConfig()
      .then((cfg) => {
        if (!active) return;
        setConfig(cfg);
        runPreflight([2]);
      })
      .catch((err) => {
        if (!active) return;
        toast.push('err', err instanceof Error ? err.message : '배포 설정 조회 실패');
      });
    loadHistory();
    return () => {
      active = false;
    };
  }, [open, runPreflight, loadHistory, toast]);

  if (!open) return null;

  const toggleServer = (code: number) => {
    setLastResult(null);
    setConfirmText('');
    const next = selectedServers.includes(code)
      ? selectedServers.filter((c) => c !== code)
      : [...selectedServers, code];
    const safe = next.length > 0 ? next : [code];
    setSelectedServers(safe);
    runPreflight(safe);
  };

  const hasProdSelected = selectedServers.some((c) => c === 0 || c === 1);
  const requiredConfirm = preflight?.required_confirm_text || (hasProdSelected ? `운영배포 ${targetId}` : '배포한다');
  const requiredRollbackConfirm = hasProdSelected ? `운영복원 ${targetId}` : '복원한다';
  const canRollbackOnSelected = Boolean(
    config &&
      !config.wise_read_only &&
      config.ds_deploy_active &&
      selectedServers.length > 0 &&
      selectedServers.every((code) => config.servers.find((s) => s.device_code === code)?.can_deploy)
  );

  const handleExecuteDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preflight?.can_execute) return;
    if (confirmText.trim() !== requiredConfirm) {
      toast.push('warn', `'${requiredConfirm}' 을(를) 정확히 입력하세요.`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.executeScenarioDeploy({
        site_code: siteCode,
        scenario_code: scenarioCode,
        server_codes: selectedServers,
        memo: memo.trim(),
        confirm_text: confirmText.trim(),
        include_linked_voices: includeVoices,
      });
      setLastResult(res);
      setConfirmText('');
      toast.push(
        res.status === 'OK' ? 'ok' : 'warn',
        res.status === 'OK'
          ? `${targetId} 서버 배포 및 SHA-256 검증 완료`
          : `${targetId} 부분 완료 (상세 결과 확인)`
      );
      onDeployed?.();
      if (res.status === 'OK') {
        onClose();
        return;
      }
      await Promise.all([runPreflight(selectedServers), loadHistory()]);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '서버 배포 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteRollback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rollbackTarget) return;
    if (rollbackConfirm.trim() !== requiredRollbackConfirm) {
      toast.push('warn', `'${requiredRollbackConfirm}' 을(를) 정확히 입력하세요.`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.rollbackScenarioDeploy({
        site_code: siteCode,
        scenario_code: scenarioCode,
        server_codes: selectedServers,
        deploy_history_id: rollbackTarget.deployHistoryId,
        backup_name: rollbackTarget.backupName,
        memo: rollbackMemo.trim(),
        confirm_text: rollbackConfirm.trim(),
      });
      toast.push('ok', `백업 복원 완료 (${res.restored_from}) · SHA-256 ${res.readback_verified ? '일치' : '확인필요'}`);
      setRollbackTarget(null);
      setRollbackConfirm('');
      setRollbackMemo('');
      onDeployed?.();
      if (res.status === 'OK') {
        onClose();
        return;
      }
      await Promise.all([runPreflight(selectedServers), loadHistory()]);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '백업 복원 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const modeBadge = () => {
    const mode = config?.deploy_mode || preflight?.deploy_mode || 'READ_ONLY';
    if (mode === 'PROD_ENABLED') return { cls: 'pill-ok', label: '운영 배포 허용' };
    if (mode === 'TEST_ONLY') return { cls: 'pill-info', label: 'IVR#TEST 전용' };
    return { cls: 'pill-muted', label: 'READ-ONLY 잠금' };
  };
  const mb = modeBadge();

  return (
    <div className="modal-backdrop" onClick={() => !submitting && onClose()}>
      <div
        className="modal-card"
        style={{ maxWidth: 740, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <UploadCloud size={17} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>시나리오 서버 배포</span>
            <span className="pill pill-chip mono">{targetId}.xml</span>
            <span className={`pill ${mb.cls}`} style={{ fontSize: 10.5 }}>
              {mb.label}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SegmentedTabs
              value={tab}
              onChange={setTab}
              items={[
                { value: 'deploy', label: '서버 배포' },
                { value: 'history', label: `이력 · 롤백 (${history.length + oracleBackups.length})` },
              ]}
            />
            <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={() => !submitting && onClose()}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Target IVR Server Selector (shared across Deploy & Rollback) */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
                대상 IVR 서버 선택 ({scenarioName || targetId})
              </span>
              <button
                type="button"
                className="studio-btn is-sm"
                onClick={() => runPreflight(selectedServers)}
                disabled={loadingPf}
              >
                <RefreshCw size={12} className={loadingPf ? 'animate-spin' : ''} />
                사전 점검
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              {(config?.servers || []).map((srv) => {
                const checked = selectedServers.includes(srv.device_code);
                const pfSrv = preflight?.servers.find((s) => s.device_code === srv.device_code);
                return (
                  <button
                    key={srv.device_code}
                    type="button"
                    onClick={() => toggleServer(srv.device_code)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 4,
                      padding: '10px 11px',
                      borderRadius: 10,
                      border: checked ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                      background: checked ? 'var(--chip-bg)' : 'var(--surface-alt)',
                      cursor: 'pointer',
                      textAlign: 'left',
                      opacity: srv.can_deploy ? 1 : 0.72,
                    }}
                  >
                    <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 800, fontSize: 12.5 }}>
                        <Server size={13} />
                        {srv.device_desc}
                      </span>
                      <span className={`pill ${srv.is_test ? 'pill-info' : 'pill-chip'}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                        {srv.is_test ? 'TEST' : '운영'}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {srv.device_ip}
                    </div>
                    <div style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                      {!srv.can_deploy ? (
                        <span style={{ color: 'var(--warn-fg)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Lock size={10} />
                          {!srv.env_allowed ? '환경 잠금' : 'ADMIN 전용'}
                        </span>
                      ) : pfSrv ? (
                        <span style={{ color: pfSrv.differs_from_live ? 'var(--primary)' : 'var(--ok-fg)', fontWeight: 700 }}>
                          {!pfSrv.live_exists ? '신규 업로드' : pfSrv.differs_from_live ? '서버와 변경점 있음' : '서버와 동일'}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>선택 가능</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {tab === 'deploy' ? (
            <form onSubmit={handleExecuteDeploy} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Pre-flight Compile & Snapshot Summary */}
              {preflight && (
                <div
                  style={{
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                    padding: '11px 13px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                      <CheckCircle2 size={14} style={{ color: 'var(--ok-fg)' }} />
                      XML · VXML 2.0 컴파일 검증 통과
                    </span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                      노드 {preflight.node_count} · XML {(preflight.xml_bytes_len / 1024).toFixed(1)}KB · VXML{' '}
                      {(preflight.vxml_bytes_len / 1024).toFixed(1)}KB
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 }}>
                    <span className="pill pill-info mono" style={{ fontSize: 11 }}>
                      자동 스냅샷: {preflight.backup_name_preview}
                    </span>
                    <span className={`pill ${preflight.oracle_writes_active ? 'pill-ok' : 'pill-muted'}`} style={{ fontSize: 11 }}>
                      Oracle 메타: {preflight.oracle_writes_active ? '자동 반영' : '미반영 (DS 전용)'}
                    </span>
                  </div>

                  {preflight.linked_local_voices.length > 0 && (
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={includeVoices}
                        onChange={(e) => setIncludeVoices(e.target.checked)}
                      />
                      <Volume2 size={14} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                      <div style={{ fontSize: 11.5 }}>
                        <strong>참조 중인 로컬 신규·수정 음성 {preflight.linked_local_voices.length}건 함께 업로드</strong>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 1 }}>
                          {preflight.linked_local_voices.map((v) => v.file_path).join(', ')}
                        </div>
                      </div>
                    </label>
                  )}

                  {preflight.block_reasons.length > 0 && (
                    <div
                      style={{
                        padding: '9px 11px',
                        borderRadius: 8,
                        background: 'var(--warn-bg)',
                        color: 'var(--warn-fg)',
                        fontSize: 11.5,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <div style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Lock size={13} /> 현재 서버 안전 잠금으로 배포 실행이 차단되어 있습니다
                      </div>
                      {preflight.block_reasons.map((r, i) => (
                        <div key={i}>• {r}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Deploy Result Banner */}
              {lastResult && (
                <div
                  style={{
                    borderRadius: 10,
                    padding: '11px 13px',
                    background: lastResult.status === 'OK' ? 'var(--ok-bg)' : 'var(--warn-bg)',
                    color: lastResult.status === 'OK' ? 'var(--ok-fg)' : 'var(--warn-fg)',
                    fontSize: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <ShieldCheck size={15} />
                    배포 결과: {lastResult.status === 'OK' ? '성공 (SHA-256 Read-Back 일치)' : '부분 완료'}
                  </div>
                  <div className="mono" style={{ fontSize: 11 }}>
                    대상 서버: {lastResult.server_codes.map((c) => (c === 2 ? 'IVR#TEST' : `IVR#${c + 1}`)).join(', ')} ·
                    자동 백업: {lastResult.backup_name || '없음(신규)'} · Oracle:{' '}
                    {lastResult.oracle_synced ? '반영 완료' : lastResult.oracle_error || '미반영'}
                  </div>
                </div>
              )}

              {/* Memo + Typed Confirmation */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>배포 사유 · 백업 메모</label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%', marginTop: 4 }}
                    placeholder="예: 설 연휴 안내 멘트 반영"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value)}
                    disabled={!preflight?.can_execute || submitting}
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
                    disabled={!preflight?.can_execute || submitting}
                  />
                </div>
              </div>

              {hasProdSelected && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 11.5,
                    color: 'var(--warn-fg)',
                    background: 'var(--warn-bg)',
                    padding: '8px 10px',
                    borderRadius: 8,
                  }}
                >
                  <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>운영 IVR 서버(IVR#1 / IVR#2)</strong>가 선택되었습니다. 배포 직전 현재 서버 XML이 자동 백업됩니다.
                  </span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="studio-btn" disabled={submitting} onClick={() => !submitting && onClose()}>
                  닫기
                </button>
                <button
                  type="submit"
                  className="studio-btn is-primary"
                  disabled={loadingPf || !preflight?.can_execute || confirmText.trim() !== requiredConfirm || submitting}
                >
                  <UploadCloud size={14} />
                  {submitting ? '업로드 · 검증 중...' : hasProdSelected ? '운영 서버 배포 실행' : '테스트 서버 배포 실행'}
                </button>
              </div>
            </form>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {rollbackTarget && (
                <form
                  onSubmit={handleExecuteRollback}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    border: '1.5px solid var(--warn-fg)',
                    background: 'var(--warn-bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--warn-fg)' }}>
                      백업 복원 확인: <span className="mono">{rollbackTarget.label}</span>
                    </span>
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      onClick={() => setRollbackTarget(null)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text)' }}>
                    선택한 대상 서버({selectedServers.map((c) => (c === 2 ? 'IVR#TEST' : `IVR#${c + 1}`)).join(', ')})의 현재 XML을
                    먼저 자동 백업한 뒤, 이 스냅샷으로 VXML을 재컴파일하여 복원합니다.
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input
                      type="text"
                      className="studio-input"
                      placeholder="복원 사유 메모 (선택)"
                      value={rollbackMemo}
                      onChange={(e) => setRollbackMemo(e.target.value)}
                    />
                    <input
                      type="text"
                      className="studio-input mono"
                      placeholder={`확인 입력: ${requiredRollbackConfirm}`}
                      value={rollbackConfirm}
                      onChange={(e) => setRollbackConfirm(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button type="button" className="studio-btn is-sm" onClick={() => setRollbackTarget(null)}>
                      취소
                    </button>
                    <button
                      type="submit"
                      className="studio-btn is-sm is-primary"
                      disabled={!canRollbackOnSelected || rollbackConfirm.trim() !== requiredRollbackConfirm || submitting}
                    >
                      <RotateCcw size={12} />
                      {submitting ? '복원 중...' : '스냅샷 복원 실행'}
                    </button>
                  </div>
                </form>
              )}

              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <History size={13} /> Studio 배포 · 롤백 이력 ({history.length})
                </div>
                {loadingHist ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: 12 }}>불러오는 중...</div>
                ) : history.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: '10px 12px', borderRadius: 8, background: 'var(--surface-alt)' }}>
                    아직 Studio에서 실행된 배포 이력이 없습니다.
                  </div>
                ) : (
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>일시</th>
                          <th>유형</th>
                          <th>대상 서버</th>
                          <th>백업 스냅샷</th>
                          <th>메모</th>
                          <th style={{ width: 84 }}>복원</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((h) => (
                          <tr key={h.id}>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {h.created_at ? h.created_at.slice(0, 19).replace('T', ' ') : '-'}
                            </td>
                            <td>
                              <span className={`pill ${h.deploy_type === 'ROLLBACK' ? 'pill-warn' : 'pill-ok'}`} style={{ fontSize: 10 }}>
                                {h.deploy_type === 'ROLLBACK' ? '롤백' : '배포'}
                              </span>
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {h.server_codes.map((c) => (c === 2 ? 'TEST' : `#${c + 1}`)).join(', ')}
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {h.backup_name || '-'}
                            </td>
                            <td style={{ fontSize: 11.5 }}>{h.memo || '-'}</td>
                            <td>
                              {h.has_backup_snapshot ? (
                                <button
                                  type="button"
                                  className="studio-btn is-sm"
                                  onClick={() => {
                                    setRollbackTarget({
                                      label: h.backup_name || `이력 #${h.id}`,
                                      deployHistoryId: h.id,
                                    });
                                    setRollbackConfirm('');
                                  }}
                                >
                                  <RotateCcw size={11} />
                                  복원
                                </button>
                              ) : (
                                <span style={{ fontSize: 11, color: 'var(--muted)' }}>-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {oracleBackups.length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                    기존 WISEPORTAL 서버 백업 ({oracleBackups.length})
                  </div>
                  <div className="studio-table-wrap" style={{ maxHeight: 210, overflowY: 'auto' }}>
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>백업 파일명</th>
                          <th>일시</th>
                          <th>작업자</th>
                          <th>설명</th>
                          <th style={{ width: 84 }}>복원</th>
                        </tr>
                      </thead>
                      <tbody>
                        {oracleBackups.slice(0, 30).map((b) => (
                          <tr key={b.backup_code}>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {b.backup_name}
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {b.backup_datetime ? String(b.backup_datetime).slice(0, 19).replace('T', ' ') : '-'}
                            </td>
                            <td className="mono" style={{ fontSize: 11 }}>
                              {b.update_user || '-'}
                            </td>
                            <td style={{ fontSize: 11.5 }}>{b.backup_desc || '-'}</td>
                            <td>
                              <button
                                type="button"
                                className="studio-btn is-sm"
                                onClick={() => {
                                  setRollbackTarget({ label: b.backup_name, backupName: b.backup_name });
                                  setRollbackConfirm('');
                                }}
                              >
                                <RotateCcw size={11} />
                                복원
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
