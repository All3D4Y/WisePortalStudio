import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Database, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { HolidayMatrixResponse } from '../types/studio';

type MatrixFilter = 'all' | 'missing';

export const HolidaysPage: React.FC = () => {
  const toast = useToast();
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [filter, setFilter] = useState<MatrixFilter>('all');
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

  const rows = useMemo(() => {
    if (!data) return [];
    return filter === 'missing' ? data.dates.filter((d) => d.missing_count > 0) : data.dates;
  }, [data, filter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>휴일 22개 사이트 비교 매트릭스</span>
          <span className="pill pill-muted mono">MASTER_HOLIDAY · 읽기 전용</span>
        </div>

        <SegmentedTabs
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'all', label: '전체 일자' },
            { value: 'missing', label: '누락 사이트 포함 일자' },
          ]}
        />

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <select className="studio-select mono" value={year} onChange={(e) => setYear(e.target.value)}>
            {['2024', '2025', '2026', '2027'].map((y) => (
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

      <div className="studio-scroll">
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
              <div style={{ fontWeight: 800, fontSize: 14 }}>Oracle DB 미연결 (ORACLE_PASSWORD 대기)</div>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>{data.message}</div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 6 }}>
                테이블: MASTER_HOLIDAY (HOLIDAY_TYPE: 1=공휴일, 2=지정휴일)
              </div>
            </div>
          </div>
        ) : (
          <div className="studio-table-wrap">
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ position: 'sticky', left: 0, zIndex: 4, background: 'var(--surface-alt)' }}>일자</th>
                  <th>설명</th>
                  <th>누락</th>
                  {data?.sites.map((s) => (
                    <th key={s.site_code} className="mono" title={s.site_name}>
                      #{s.site_code}
                      <div style={{ fontWeight: 500, fontSize: 10, maxWidth: 74, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {s.site_name}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={(data?.sites.length || 0) + 3} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                      <CalendarDays size={16} style={{ display: 'inline', marginRight: 6 }} />
                      {loading ? '조회 중...' : '해당 연도 휴일 데이터가 없습니다.'}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr key={row.date}>
                      <td className="mono" style={{ fontWeight: 700, position: 'sticky', left: 0, background: 'var(--surface)' }}>
                        {row.formatted_date}
                      </td>
                      <td style={{ maxWidth: 200 }}>{row.summary_desc || '-'}</td>
                      <td>
                        <span className={`pill mono ${row.missing_count > 0 ? 'pill-err' : 'pill-ok'}`}>
                          {row.missing_count > 0 ? `누락 ${row.missing_count}` : '전체 등록'}
                        </span>
                      </td>
                      {data?.sites.map((s) => {
                        const cell = row.cells[String(s.site_code)];
                        return (
                          <td key={s.site_code} style={{ textAlign: 'center' }}>
                            {cell ? (
                              <span
                                className={`pill ${cell.holiday_type === '1' ? 'pill-chip' : 'pill-ok'}`}
                                style={{ fontSize: 10.5 }}
                                title={cell.desc}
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
        )}
      </div>
    </div>
  );
};
