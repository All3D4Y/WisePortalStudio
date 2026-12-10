import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Database,
  Download,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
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

const COLUMN_LABELS: Record<string, string> = {
  site_code: '사이트#',
  site_name: '사이트명',
  device_code: '장비코드',
  device_name: '장비명',
  device_desc: '장비명',
  device_ip: 'IP 주소',
  device_type: '유형',
  role: '역할',
  log_level: '로그레벨',
  cpu_critical: 'CPU 임계(%)',
  memory_critical: '메모리 임계(%)',
  hdd_critical: '디스크 임계(%)',
  server_code: '서버코드',
  is_test: '환경',
  dnis: 'DNIS',
  dnis_name: 'DNIS명',
  dnis_code: 'DNIS코드',
  teleoffice_code: '국사코드',
  task_code: '업무코드',
  dial_use_yn: '발신사용',
  channel_limit: '채널제한',
  monitoring_yn: '모니터링',
  duple_yn: '이중화',
  scenario_code: '시나리오#',
  scenario_name: '시나리오명',
  uui_code: 'UUI코드',
  uui_name: 'UUI명',
  uui_section: '구분',
  uui_string: 'UUI 구조',
  variable_name: '변수명',
  variable_type: '타입',
  variable_desc: '설명',
  default_value: '기본값',
  packet_code: '전문코드',
  packet_name: '전문명',
  send_packet_string: '송신 전문',
  recv_packet_string: '수신 전문',
  service_code: '서비스코드',
  service_name: '서비스명',
  service_code_type: '코드유형',
  service_desc: '설명',
  backup_code: '백업#',
  backup_name: '백업 파일',
  backup_datetime: '백업 일시',
  backup_desc: '백업 설명',
  update_user: '작업자',
  update_datetime: '수정 일시',
  client_ip: '클라이언트 IP',
  work_datetime: '작업 일시',
  work_user: '작업자',
  work_desc: '작업 내용',
  table_name: '테이블',
};

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200, 500];

function buildPageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 2);
  const end = Math.min(total - 1, current + 2);
  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p += 1) pages.push(p);
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

export const MastersPage: React.FC = () => {
  const toast = useToast();
  const [kind, setKind] = useState<MasterKind>('devices');
  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [pageSize, setPageSize] = useState<number>(100);
  const [page, setPage] = useState(1);
  const [pageJump, setPageJump] = useState('1');
  const [data, setData] = useState<MasterTableResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailRow, setDetailRow] = useState<Record<string, unknown> | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (k: MasterKind, q = '') => {
      setLoading(true);
      try {
        setData(await api.masterTable(k, q));
        setPage(1);
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '마스터 테이블 조회 실패');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    setSiteFilter('');
    load(kind, search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const siteOptions = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, string>();
    for (const r of data.items) {
      if (r.site_code != null) {
        map.set(String(r.site_code), String(r.site_name || `Site #${r.site_code}`));
      }
    }
    return Array.from(map.entries()).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    if (!siteFilter) return data.items;
    return data.items.filter((r) => String(r.site_code ?? '') === siteFilter);
  }, [data, siteFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filtered, safePage, pageSize]
  );
  const pageNumbers = useMemo(() => buildPageNumbers(safePage, totalPages), [safePage, totalPages]);

  useEffect(() => {
    setPageJump(String(safePage));
  }, [safePage]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, Math.floor(nextPage)));
    setPage(clamped);
    setPageJump(String(clamped));
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
  };

  const columns = data && data.items.length > 0 ? Object.keys(data.items[0]).filter((c) => c !== 'fields') : [];
  const hasFields = Boolean(data?.items.some((r) => Array.isArray(r.fields)));

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    });
  };

  const handleExportCsv = () => {
    if (filtered.length === 0 || columns.length === 0) return;
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = columns.map((c) => COLUMN_LABELS[c] || c.toUpperCase());
    const lines = [header.map(esc).join(',')];
    for (const row of filtered) {
      lines.push(columns.map((c) => esc(row[c])).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wise_master_${kind}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>마스터 조회</span>
          {data && (
            <span className="pill pill-chip mono">
              {data.table_name} · {filtered.length.toLocaleString()}건
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {filtered.length > 0 && (
            <button type="button" className="studio-btn is-sm" onClick={handleExportCsv}>
              <Download size={12} />
              CSV
            </button>
          )}
          <button type="button" className="studio-btn is-sm" onClick={() => load(kind, search)} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            새로고침
          </button>
        </div>
      </header>

      <div className="studio-toolbar" style={{ gap: 8 }}>
        <div style={{ overflowX: 'auto', maxWidth: '100%', paddingBottom: 1 }}>
          <SegmentedTabs value={kind} onChange={setKind} items={MASTER_TABS} />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {siteOptions.length > 1 && (
            <select
              className="studio-select"
              style={{ maxWidth: 165 }}
              value={siteFilter}
              onChange={(e) => {
                setSiteFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">전체 사이트 ({siteOptions.length})</option>
              {siteOptions.map(([c, n]) => (
                <option key={c} value={c}>
                  {n}
                </option>
              ))}
            </select>
          )}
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
                style={{ width: 185, paddingLeft: 28 }}
                placeholder="키워드 필터"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="studio-btn is-primary" disabled={loading}>
              조회
            </button>
          </form>
        </div>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
          <>
            <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
              <table className="studio-table">
                <thead>
                  <tr>
                    {columns.map((c) => (
                      <th key={c} title={c.toUpperCase()}>
                        {COLUMN_LABELS[c] || c.toUpperCase()}
                      </th>
                    ))}
                    {hasFields && <th style={{ width: 92 }}>구성 필드</th>}
                  </tr>
                </thead>
                <tbody>
                  {pageItems.length === 0 ? (
                    <tr>
                      <td colSpan={Math.max(1, columns.length + 1)} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                        {loading ? '조회 중...' : '조회된 레코드 없음'}
                      </td>
                    </tr>
                  ) : (
                    pageItems.map((row, idx) => (
                      <tr key={idx} style={{ cursor: 'pointer' }} onClick={() => setDetailRow(row)}>
                        {columns.map((c) => {
                          const val = row[c];
                          const isTestFlag = c === 'is_test' && val === true;
                          const strVal = String(val ?? '-');
                          const isLongExpr = c === 'uui_string' || c === 'send_packet_string' || c === 'recv_packet_string';
                          return (
                            <td
                              key={c}
                              className="mono"
                              style={
                                isLongExpr
                                  ? { maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
                                  : undefined
                              }
                              title={isLongExpr ? strVal : undefined}
                            >
                              {isTestFlag ? (
                                <span className="pill pill-ok">TEST 전용</span>
                              ) : typeof val === 'boolean' ? (
                                val ? 'Y' : 'N'
                              ) : (
                                strVal
                              )}
                            </td>
                          );
                        })}
                        {hasFields && (
                          <td onClick={(e) => e.stopPropagation()}>
                            {Array.isArray(row.fields) && (
                              <button type="button" className="studio-btn is-sm is-primary" onClick={() => setDetailRow(row)}>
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

            {filtered.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} / {filtered.length.toLocaleString()}건
                  </span>
                  <select
                    aria-label="페이지당 행 수"
                    className="studio-select mono"
                    style={{ height: 28, fontSize: 11.5, padding: '0 8px' }}
                    value={pageSize}
                    onChange={(e) => {
                      const nextSize = Number(e.target.value) || 100;
                      setPageSize(nextSize);
                      setPage(1);
                      if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
                    }}
                  >
                    {PAGE_SIZE_OPTIONS.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz}행씩
                      </option>
                    ))}
                  </select>
                </div>

                {totalPages > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ width: 28, height: 28 }}
                      disabled={safePage <= 1}
                      onClick={() => goToPage(1)}
                      title="첫 페이지"
                      aria-label="첫 페이지"
                    >
                      <ChevronsLeft size={13} />
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ width: 28, height: 28 }}
                      disabled={safePage <= 1}
                      onClick={() => goToPage(safePage - 1)}
                      title="이전 페이지"
                      aria-label="이전 페이지"
                    >
                      <ChevronLeft size={13} />
                    </button>

                    {pageNumbers.map((item, idx) =>
                      item === 'ellipsis' ? (
                        <span
                          key={`el-${idx}`}
                          className="mono"
                          style={{ padding: '0 4px', fontSize: 11.5, color: 'var(--muted)', userSelect: 'none' }}
                        >
                          …
                        </span>
                      ) : (
                        <button
                          key={item}
                          type="button"
                          className={`studio-btn is-sm mono ${item === safePage ? 'is-primary' : ''}`}
                          style={{ minWidth: 28, height: 28, padding: '0 7px', fontSize: 11.5 }}
                          onClick={() => goToPage(item)}
                          aria-current={item === safePage ? 'page' : undefined}
                        >
                          {item}
                        </button>
                      )
                    )}

                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ width: 28, height: 28 }}
                      disabled={safePage >= totalPages}
                      onClick={() => goToPage(safePage + 1)}
                      title="다음 페이지"
                      aria-label="다음 페이지"
                    >
                      <ChevronRight size={13} />
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ width: 28, height: 28 }}
                      disabled={safePage >= totalPages}
                      onClick={() => goToPage(totalPages)}
                      title="마지막 페이지"
                      aria-label="마지막 페이지"
                    >
                      <ChevronsRight size={13} />
                    </button>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const parsed = Number.parseInt(pageJump, 10);
                        if (Number.isFinite(parsed)) goToPage(parsed);
                        else setPageJump(String(safePage));
                      }}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 6 }}
                    >
                      <input
                        type="number"
                        aria-label="페이지 번호 이동"
                        min={1}
                        max={totalPages}
                        className="studio-input mono"
                        style={{ width: 52, height: 28, padding: '0 6px', fontSize: 11.5, textAlign: 'center' }}
                        value={pageJump}
                        onChange={(e) => setPageJump(e.target.value)}
                      />
                      <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        / {totalPages}
                      </span>
                      <button type="submit" className="studio-btn is-sm" style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}>
                        이동
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Row Detail & Structured Fields Modal */}
      {detailRow && (
        <div className="modal-backdrop" onClick={() => setDetailRow(null)}>
          <div className="modal-card is-wide" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>
                레코드 상세 ·{' '}
                <span className="mono">
                  {String(
                    detailRow.uui_name ||
                      detailRow.packet_name ||
                      detailRow.device_name ||
                      detailRow.variable_name ||
                      detailRow.dnis ||
                      detailRow.service_name ||
                      detailRow.backup_name ||
                      data?.table_name ||
                      ''
                  )}
                </span>
              </span>
              <button type="button" className="studio-btn is-icon" onClick={() => setDetailRow(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Key-Value detail grid */}
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <tbody>
                    {Object.entries(detailRow)
                      .filter(([k]) => k !== 'fields')
                      .map(([k, v]) => {
                        const textVal = String(v ?? '-');
                        return (
                          <tr key={k}>
                            <td style={{ width: 145, fontWeight: 700, color: 'var(--muted)' }}>
                              {COLUMN_LABELS[k] || k.toUpperCase()}
                            </td>
                            <td className="mono" style={{ wordBreak: 'break-all' }}>
                              {textVal}
                            </td>
                            <td style={{ width: 42, textAlign: 'right' }}>
                              {textVal && textVal !== '-' && (
                                <button
                                  type="button"
                                  className="studio-btn is-sm is-icon"
                                  style={{ width: 24, height: 24 }}
                                  title="복사"
                                  onClick={() => handleCopy(k, textVal)}
                                >
                                  {copiedKey === k ? <Check size={11} /> : <Copy size={11} />}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>

              {Array.isArray(detailRow.fields) && detailRow.fields.length > 0 && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: 'var(--muted)' }}>
                    구성 필드 ({detailRow.fields.length})
                  </div>
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>순서</th>
                          <th>필드명</th>
                          <th>값 / 변수</th>
                          <th>길이</th>
                          <th>유형</th>
                          <th>설명</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(detailRow.fields as Array<Record<string, unknown>>).map((f, i) => (
                          <tr key={i}>
                            <td className="mono">{String(f.field_order ?? i)}</td>
                            <td className="mono" style={{ fontWeight: 700 }}>
                              {String(f.field_name ?? '-')}
                            </td>
                            <td className="mono">{String(f.field_val_name ?? '-')}</td>
                            <td className="mono">{String(f.field_len ?? '-')}</td>
                            <td>
                              <span className={`pill mono ${f.field_val_kind === 'V' ? 'pill-chip' : 'pill-muted'}`}>
                                {f.field_val_kind === 'V' ? '변수(V)' : '고정문자'}
                              </span>
                            </td>
                            <td>{String(f.field_desc ?? '-')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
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
