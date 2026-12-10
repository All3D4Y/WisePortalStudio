import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, RefreshCw, Search, X } from 'lucide-react';
import { api, getAccessToken } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { TablePagination } from '../components/TablePagination';
import { useToast } from '../components/Toast';
import { AuditLogDto } from '../types/studio';

type StatusFilter = '' | 'OK' | 'ERROR';

const ACTION_LABELS: Record<string, string> = {
  LOGIN: '로그인',
  AUTH_LOGIN: '로그인',
  AUTH_CHANGE_PASSWORD: '비밀번호 변경',
  PASSWORD_CHANGE: '비밀번호 변경',
  USER_CREATE: '계정 생성',
  USER_UPDATE: '계정 수정',
  SCENARIO_VIEW: '시나리오 조회',
  SCENARIO_PREVIEW_COMPILE: 'VXML 미리보기',
  SCENARIO_LOCAL_CREATE: '시나리오 생성',
  SCENARIO_LOCAL_COPY: '시나리오 복사',
  SCENARIO_LOCAL_SAVE: '시나리오 저장',
  SCENARIO_LOCAL_DRAFT_SAVE: '시나리오 저장',
  SCENARIO_LOCAL_PROPS_UPDATE: '시나리오 속성 수정',
  SCENARIO_LOCAL_DELETE: '시나리오 삭제',
  SCENARIO_GROUP_CREATE: '그룹 생성',
  SCENARIO_LOCAL_GROUP_CREATE: '그룹 생성',
  SCENARIO_LOCAL_GROUP_UPDATE: '그룹 수정',
  SCENARIO_LOCAL_GROUP_DELETE: '그룹 삭제',
  SCENARIO_BATCH_SCAN: '전수 스캔',
  PRESET_CREATE: '프리셋 생성',
  PRESET_UPDATE: '프리셋 수정',
  PRESET_DELETE: '프리셋 삭제',
  TTS_CONFIG_UPDATE: 'TTS 설정',
  TTS_SYNTHESIZE: 'TTS 생성',
  VOICE_FOLDER_CREATE: '음성 폴더 생성',
  VOICE_FOLDER_DELETE: '음성 폴더 삭제',
  VOICE_ITEM_UPDATE: '음성 수정',
  VOICE_ITEM_DELETE: '음성 삭제',
  VOICE_CREATE_FROM_TTS: 'TTS 즉시 적용',
  HOLIDAY_LOCAL_EDIT: '휴일 수정',
  HOLIDAY_LOCAL_DELETE: '휴일 삭제',
  HOLIDAY_LOCAL_BULK: '휴일 일괄 등록',
  SCENARIO_DEPLOY: '시나리오 서버 배포',
  SCENARIO_ROLLBACK: '시나리오 백업 복원',
  VOICE_SERVER_SYNC: '음성 서버 반영',
  HOLIDAY_SERVER_SYNC: '휴일 Oracle 반영',
  SYSTEM_DEPLOY_MODE_CHANGE: '배포 모드 전환',
};

function formatPrettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export const AuditLogsPage: React.FC = () => {
  const toast = useToast();
  const [items, setItems] = useState<AuditLogDto[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [action, setAction] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [diffRow, setDiffRow] = useState<AuditLogDto | null>(null);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.auditLogs({
        keyword: appliedKeyword,
        action,
        status: statusFilter || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      setItems(res.items);
      setActions(res.actions);
      setTotal(res.total);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '감사로그 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [action, appliedKeyword, statusFilter, pageSize, page, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    try {
      const token = getAccessToken();
      const qs = new URLSearchParams();
      if (keyword) qs.set('keyword', keyword);
      if (action) qs.set('action', action);
      if (statusFilter) qs.set('status', statusFilter);
      const res = await fetch(`/api/audit/export.csv?${qs.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'wise_ivr_audit_logs.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'CSV 내보내기 실패');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>감사 로그</span>
          <span className="pill pill-chip mono">{total.toLocaleString()}건</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button type="button" className="studio-btn is-sm" onClick={exportCsv}>
            <Download size={13} />
            CSV
          </button>
          <button type="button" className="studio-btn is-icon" onClick={load} disabled={loading} title="새로고침">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SegmentedTabs
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(v);
              setPage(1);
            }}
            items={[
              { value: '', label: '전체' },
              { value: 'OK', label: '성공' },
              { value: 'ERROR', label: '오류' },
            ]}
          />
          <select
            className="studio-select"
            style={{ maxWidth: 210 }}
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
          >
            <option value="">전체 액션 ({actions.length})</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABELS[a] ? `${ACTION_LABELS[a]} (${a})` : a}
              </option>
            ))}
          </select>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedKeyword(keyword);
          }}
          style={{ display: 'flex', gap: 6, flex: '1 1 220px', maxWidth: 340, justifyContent: 'flex-end' }}
        >
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
            <input
              type="text"
              className="studio-input"
              style={{ width: '100%', paddingLeft: 28 }}
              placeholder="작업자 · 대상 · 요약"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
          <button type="submit" className="studio-btn is-primary" disabled={loading}>
            조회
          </button>
        </form>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 60 }}>ID</th>
                <th style={{ width: 168 }}>시각</th>
                <th style={{ width: 112 }}>작업자</th>
                <th style={{ width: 155 }}>액션</th>
                <th style={{ width: 130 }}>대상</th>
                <th style={{ width: 66 }}>상태</th>
                <th>요약</th>
                <th style={{ width: 108 }}>IP</th>
                <th style={{ width: 68 }}>상세</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                    {loading ? '조회 중...' : '조건에 맞는 감사 로그가 없습니다.'}
                  </td>
                </tr>
              ) : (
                items.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.id}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {new Date(r.created_at).toLocaleString('ko-KR')}
                    </td>
                    <td className="mono">
                      {r.username}
                      {r.role && <span style={{ color: 'var(--muted)', marginLeft: 4 }}>({r.role})</span>}
                    </td>
                    <td title={r.action}>
                      <span className="pill pill-muted" style={{ fontSize: 11 }}>
                        {ACTION_LABELS[r.action] || r.action}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {r.target_id || '-'}
                    </td>
                    <td>
                      <span className={`pill mono ${r.status === 'OK' ? 'pill-ok' : 'pill-err'}`}>{r.status}</span>
                    </td>
                    <td>{r.summary}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {r.client_ip || '-'}
                    </td>
                    <td>
                      {r.diff_json ? (
                        <button type="button" className="studio-btn is-sm" onClick={() => setDiffRow(r)}>
                          Diff
                        </button>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>-</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={total}
          page={page}
          pageSize={pageSize}
          onPageChange={(nextPage) => {
            setPage(nextPage);
            if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
          }}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
            if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
          }}
        />
      </div>

      {diffRow && (
        <div className="modal-backdrop" onClick={() => setDiffRow(null)}>
          <div className="modal-card is-wide" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="mono" style={{ fontWeight: 700 }}>
                #{diffRow.id} · {ACTION_LABELS[diffRow.action] || diffRow.action}
              </span>
              <button type="button" className="studio-btn is-icon" onClick={() => setDiffRow(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{diffRow.summary}</div>
              <pre className="code-console" style={{ margin: 0, maxHeight: 380, overflowY: 'auto' }}>
                {formatPrettyJson(diffRow.diff_json || '')}
              </pre>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="studio-btn"
                onClick={() => {
                  navigator.clipboard?.writeText(formatPrettyJson(diffRow.diff_json || '')).then(() => {
                    setCopiedDiff(true);
                    window.setTimeout(() => setCopiedDiff(false), 1400);
                  });
                }}
              >
                {copiedDiff ? <Check size={13} /> : <Copy size={13} />}
                {copiedDiff ? '복사됨' : '복사'}
              </button>
              <button type="button" className="studio-btn is-primary" onClick={() => setDiffRow(null)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
