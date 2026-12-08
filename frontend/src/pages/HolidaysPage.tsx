import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Database, RefreshCw, Search } from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { HolidayMatrixResponse } from '../types/studio';

type MatrixFilter = 'all' | 'missing';

export const HolidaysPage: React.FC = () => {
  const toast = useToast();
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [filter, setFilter] = useState<MatrixFilter>('all');
  const [siteQuery, setSiteQuery] = useState('');
  const [data, setData] = useState<HolidayMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (y: string) => {
      setLoading(true);
      try {
        setData(await api.holidayMatrix(y));
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '휴일 매트릭스 조회 실패');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    load(year);
  }, [year, load]);

  const years = useMemo(() => {
    const avail = data?.available_years;
    if (avail && avail.length > 0) return avail;
    return ['2026', '2025', '2024', '2023', '2022', '2021'];
  }, [data]);

  const visibleSites = useMemo(() => {
    if (!data) return [];
    const q = siteQuery.trim().toLowerCase();
    if (!q) return data.sites;
    return data.sites.filter(
      (s) => s.site_name.toLowerCase().includes(q) || String(s.site_code).includes(q)
    );
  }, [data, siteQuery]);

  const rows = useMemo(() => {
    if (!data) return [];
    return filter === 'missing' ? data.dates.filter((d) => d.missing_count > 0) : data.dates;
  }, [data, filter]);

  const kpis = useMemo(() => {
    if (!data) return { dates: 0, full: 0, partial: 0, type1: 0, type2: 0 };
    let full = 0;
    let partial = 0;
    let type1 = 0;
    let type2 = 0;
    for (const d of data.dates) {
      if (d.missing_count === 0) full += 1;
      else partial += 1;
      for (const cell of Object.values(d.cells)) {
        if (cell.holiday_type === '1') type1 += 1;
        else if (cell.holiday_type === '2') type2 += 1;
      }
    }
    return { dates: data.dates.length, full, partial, type1, type2 };
  }, [data]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>휴일 22개 사이트 매트릭스</span>
          {data?.oracle_connected && (
            <span className="pill pill-chip mono">
              {data.year}년 · {kpis.dates}일 · {data.sites.length}사이트
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <select className="studio-select mono" value={year} onChange={(e) => setYear(e.target.value)}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}년
              </option>
            ))}
          </select>
          <button type="button" className="studio-btn is-icon" onClick={() => load(year)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-toolbar">
        <SegmentedTabs
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'all', label: `전체 일자 (${kpis.dates})` },
            { value: 'missing', label: `누락 포함 (${kpis.partial})` },
          ]}
        />
        <div style={{ position: 'relative' }}>
          <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
          <input
            type="text"
            className="studio-input"
            style={{ width: 200, paddingLeft: 28 }}
            placeholder="사이트 필터"
            value={siteQuery}
            onChange={(e) => setSiteQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {data && !data.oracle_connected ? (
          <div className="studio-card" style={{ padding: 28, display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: 'var(--warn-bg)',
                color: 'var(--warn-fg)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Database size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 14 }}>Oracle DB 미연결</div>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>{data.message}</div>
            </div>
          </div>
        ) : (
          <>
            {/* Compact KPI Strip */}
            <div className="kpi-grid">
              <div className="studio-card" style={{ padding: '11px 14px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>등록 일자 ({year}년)</div>
                <div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 2, whiteSpace: 'nowrap' }}>
                  {kpis.dates}일
                </div>
              </div>
              <div className="studio-card" style={{ padding: '11px 14px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>전 사이트 일괄 등록</div>
                <div className="mono" style={{ fontSize: 19, fontWeight: 800, marginTop: 2, color: 'var(--ok-fg)', whiteSpace: 'nowrap' }}>
                  {kpis.full}일
                </div>
              </div>
              <div className="studio-card" style={{ padding: '11px 14px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>미등록 사이트 존재</div>
                <div
                  className="mono"
                  style={{ fontSize: 19, fontWeight: 800, marginTop: 2, color: kpis.partial > 0 ? 'var(--err-fg)' : 'var(--ok-fg)', whiteSpace: 'nowrap' }}
                >
                  {kpis.partial}일
                </div>
              </div>
              <div className="studio-card" style={{ padding: '11px 14px' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>유형 분포</div>
                <div className="mono" style={{ marginTop: 5, display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  <span className="pill pill-ok">지정2 · {kpis.type2}</span>
                  <span className="pill pill-chip">공휴1 · {kpis.type1}</span>
                </div>
              </div>
            </div>

            <div className="studio-table-wrap" style={{ flex: 1 }}>
              <table className="studio-table">
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', left: 0, zIndex: 4, background: 'var(--surface-alt)', width: 100, minWidth: 100 }}>일자</th>
                    <th style={{ position: 'sticky', left: 100, zIndex: 4, background: 'var(--surface-alt)', width: 130, minWidth: 130 }}>
                      설명
                    </th>
                    <th style={{ position: 'sticky', left: 230, zIndex: 4, background: 'var(--surface-alt)', width: 78, minWidth: 78, borderRight: '1px solid var(--border)' }}>
                      누락
                    </th>
                    {visibleSites.map((s) => (
                      <th key={s.site_code} className="mono" title={s.site_name} style={{ textAlign: 'center', minWidth: 78 }}>
                        <div>#{s.site_code}</div>
                        <div style={{ fontWeight: 500, fontSize: 10, maxWidth: 74, overflow: 'hidden', textOverflow: 'ellipsis', margin: '0 auto' }}>
                          {s.site_name.replace(/^\d+\./, '')}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={visibleSites.length + 3} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                        <CalendarDays size={16} style={{ display: 'inline', marginRight: 6 }} />
                        {loading ? '조회 중...' : '해당 연도 휴일 데이터 없음'}
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.date}>
                        <td
                          className="mono"
                          style={{ fontWeight: 700, position: 'sticky', left: 0, zIndex: 2, background: 'var(--surface)' }}
                        >
                          {row.formatted_date}
                        </td>
                        <td
                          style={{
                            position: 'sticky',
                            left: 100,
                            zIndex: 2,
                            background: 'var(--surface)',
                            maxWidth: 130,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={row.summary_desc}
                        >
                          {row.summary_desc || '-'}
                        </td>
                        <td
                          style={{
                            position: 'sticky',
                            left: 230,
                            zIndex: 2,
                            background: 'var(--surface)',
                            borderRight: '1px solid var(--border)',
                          }}
                        >
                          <span className={`pill mono ${row.missing_count > 0 ? 'pill-err' : 'pill-ok'}`}>
                            {row.missing_count > 0 ? `누락 ${row.missing_count}` : '완전'}
                          </span>
                        </td>
                        {visibleSites.map((s) => {
                          const cell = row.cells[String(s.site_code)];
                          return (
                            <td key={s.site_code} style={{ textAlign: 'center' }}>
                              {cell ? (
                                <span
                                  className={`pill ${cell.holiday_type === '1' ? 'pill-chip' : 'pill-ok'}`}
                                  style={{ fontSize: 10.5 }}
                                  title={`${s.site_name} · ${cell.type_label}(${cell.holiday_type}) · ${cell.desc}`}
                                >
                                  {cell.type_label}
                                </span>
                              ) : (
                                <span className="pill pill-err" style={{ fontSize: 10.5 }}>
                                  미등록
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
