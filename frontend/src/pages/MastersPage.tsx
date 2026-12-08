import React, { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, Search, X } from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { MasterTableResponse } from '../types/studio';

type MasterKind = 'devices' | 'dnis' | 'uui' | 'variables' | 'packets' | 'service-codes' | 'backups' | 'db-history';

const MASTER_TABS: Array<{ value: MasterKind; label: string }> = [
  { value: 'devices', label: '장비' },
  { value: 'dnis', label: 'DNIS' },
  { value: 'uui', label: 'UUI' },
  { value: 'variables', label: '변수' },
  { value: 'packets', label: '전문' },
  { value: 'service-codes', label: '서비스코드' },
  { value: 'backups', label: '백업이력' },
  { value: 'db-history', label: 'DB이력' },
];

export const MastersPage: React.FC = () => {
  const toast = useToast();
  const [kind, setKind] = useState<MasterKind>('devices');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<MasterTableResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailRow, setDetailRow] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(
    async (k: MasterKind, q = '') => {
      setLoading(true);
      try {
        setData(await api.masterTable(k, q));
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '마스터 테이블 조회 실패');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    load(kind, search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const columns = data && data.items.length > 0
    ? Object.keys(data.items[0]).filter((c) => c !== 'fields')
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>마스터 조회</span>
          {data && <span className="pill pill-chip mono">{data.table_name} · {data.total}건</span>}
        </div>

        <SegmentedTabs value={kind} onChange={setKind} items={MASTER_TABS} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              load(kind, search);
            }}
            style={{ display: 'flex', gap: 6 }}
          >
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
              <input
                type="text"
                className="studio-input"
                style={{ width: 200, paddingLeft: 28 }}
                placeholder="키워드 필터"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="studio-btn is-primary" disabled={loading}>
              조회
            </button>
          </form>
          <button type="button" className="studio-btn is-icon" onClick={() => load(kind, search)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-scroll">
        {data && !data.oracle_connected ? (
          <div className="studio-card" style={{ padding: 26, display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 11,
                background: 'var(--warn-bg)',
                color: 'var(--warn-fg)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Database size={19} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 14 }}>{data.table_name} · Oracle 연결 대기</div>
              <div style={{ color: 'var(--muted)', marginTop: 3 }}>{data.message}</div>
            </div>
          </div>
        ) : (
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  {columns.map((c) => (
                    <th key={c} className="mono">
                      {c.toUpperCase()}
                    </th>
                  ))}
                  {data?.items.some((r) => Array.isArray(r.fields)) && <th style={{ width: 92 }}>하위 필드</th>}
                </tr>
              </thead>
              <tbody>
                {!data || data.items.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, columns.length + 1)} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                      {loading ? '조회 중...' : '조회된 레코드가 없습니다.'}
                    </td>
                  </tr>
                ) : (
                  data.items.map((row, idx) => (
                    <tr key={idx}>
                      {columns.map((c) => {
                        const val = row[c];
                        const isTestFlag = c === 'is_test' && val === true;
                        return (
                          <td key={c} className="mono">
                            {isTestFlag ? (
                              <span className="pill pill-ok">TEST 전용</span>
                            ) : typeof val === 'boolean' ? (
                              val ? 'Y' : 'N'
                            ) : (
                              String(val ?? '-')
                            )}
                          </td>
                        );
                      })}
                      {data.items.some((r) => Array.isArray(r.fields)) && (
                        <td>
                          {Array.isArray(row.fields) && (
                            <button type="button" className="studio-btn is-sm" onClick={() => setDetailRow(row)}>
                              필드 {row.fields.length}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detailRow && (
        <div className="modal-backdrop" onClick={() => setDetailRow(null)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>하위 필드 상세</span>
              <button type="button" className="studio-btn is-icon" onClick={() => setDetailRow(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <pre className="code-console">{JSON.stringify(detailRow, null, 2)}</pre>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn is-primary" onClick={() => setDetailRow(null)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
