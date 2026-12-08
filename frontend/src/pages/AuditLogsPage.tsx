import React, { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Search, X } from 'lucide-react';
import { api, getAccessToken } from '../api/client';
import { useToast } from '../components/Toast';
import { AuditLogDto } from '../types/studio';

export const AuditLogsPage: React.FC = () => {
  const toast = useToast();
  const [items, setItems] = useState<AuditLogDto[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [action, setAction] = useState('');
  const [loading, setLoading] = useState(false);
  const [diffRow, setDiffRow] = useState<AuditLogDto | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.auditLogs({ keyword, action, limit: 200 });
      setItems(res.items);
      setActions(res.actions);
      setTotal(res.total);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '감사로그 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [action, keyword, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    try {
      const token = getAccessToken();
      const qs = new URLSearchParams();
      if (keyword) qs.set('keyword', keyword);
      if (action) qs.set('action', action);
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
          <span className="pill pill-chip mono">{total}건</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button type="button" className="studio-btn is-sm" onClick={exportCsv}>
            <Download size={13} />
            CSV
          </button>
          <button type="button" className="studio-btn is-icon" onClick={load} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-toolbar">
        <select className="studio-select mono" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">전체 액션</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            load();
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

      <div className="studio-scroll">
        <div className="studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 64 }}>ID</th>
                <th style={{ width: 170 }}>시각</th>
                <th style={{ width: 110 }}>작업자</th>
                <th style={{ width: 165 }}>액션</th>
                <th style={{ width: 130 }}>대상</th>
                <th style={{ width: 72 }}>상태</th>
                <th>요약</th>
                <th style={{ width: 110 }}>IP</th>
                <th style={{ width: 72 }}>Diff</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.id}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {new Date(r.created_at).toLocaleString('ko-KR')}
                  </td>
                  <td className="mono">
                    {r.username}
                    {r.role && <span style={{ color: 'var(--muted)', marginLeft: 4 }}>({r.role})</span>}
                  </td>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {r.action}
                  </td>
                  <td className="mono">{r.target_id || '-'}</td>
                  <td>
                    <span className={`pill mono ${r.status === 'OK' ? 'pill-ok' : 'pill-err'}`}>{r.status}</span>
                  </td>
                  <td>{r.summary}</td>
                  <td className="mono">{r.client_ip || '-'}</td>
                  <td>
                    {r.diff_json ? (
                      <button type="button" className="studio-btn is-sm" onClick={() => setDiffRow(r)}>
                        보기
                      </button>
                    ) : (
                      '-'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {diffRow && (
        <div className="modal-backdrop" onClick={() => setDiffRow(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="mono" style={{ fontWeight: 700 }}>
                #{diffRow.id} · {diffRow.action}
              </span>
              <button type="button" className="studio-btn is-icon" onClick={() => setDiffRow(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <pre className="code-console">{diffRow.diff_json}</pre>
            </div>
            <div className="modal-footer">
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
