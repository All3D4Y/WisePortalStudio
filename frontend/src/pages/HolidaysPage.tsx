import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  Database,
  Download,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { HolidaySyncModal } from '../components/deploy/HolidaySyncModal';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { HolidayMatrixResponse } from '../types/studio';

type MatrixFilter = 'all' | 'missing';

interface CellEditTarget {
  siteCode: number;
  siteName: string;
  date: string;
  formattedDate: string;
  exists: boolean;
  holidayType: '1' | '2';
  desc: string;
}

interface BulkTarget {
  mode: 'create' | 'fill-missing';
  date: string;
  endDate: string;
  holidayType: '1' | '2';
  desc: string;
  selectedSites: number[];
}

function calcDaySpan(startIso: string, endIso: string): number {
  if (!startIso) return 0;
  const s = new Date(`${startIso}T00:00:00`);
  const e = new Date(`${(endIso || startIso)}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.floor((e.getTime() - s.getTime()) / 86_400_000) + 1;
}

export const HolidaysPage: React.FC = () => {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [filter, setFilter] = useState<MatrixFilter>('all');
  const [siteQuery, setSiteQuery] = useState('');
  const [data, setData] = useState<HolidayMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [cellModal, setCellModal] = useState<CellEditTarget | null>(null);
  const [bulkModal, setBulkModal] = useState<BulkTarget | null>(null);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    async (y: string) => {
      setLoading(true);
      try {
        setData(await api.holidayMatrix(y));
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '휴일 조회 실패');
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

  const handleSaveCell = async (del = false) => {
    if (!cellModal) return;
    setSaving(true);
    try {
      await api.upsertHolidayCell({
        site_code: cellModal.siteCode,
        holiday_date: cellModal.date,
        holiday_type: cellModal.holidayType,
        holiday_desc: cellModal.desc.trim(),
        delete: del,
      });
      toast.push(
        'ok',
        del
          ? `${cellModal.siteName} · ${cellModal.formattedDate} 휴일 삭제 완료 (로컬)`
          : `${cellModal.siteName} · ${cellModal.formattedDate} 휴일 저장 완료 (로컬)`
      );
      setCellModal(null);
      await load(year);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '휴일 저장 실패');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBulk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkModal) return;
    if (!bulkModal.date.trim()) {
      toast.push('warn', '시작일을 선택하세요.');
      return;
    }
    const effEnd = bulkModal.mode === 'fill-missing' ? bulkModal.date : bulkModal.endDate || bulkModal.date;
    const span = calcDaySpan(bulkModal.date, effEnd);
    if (span < 1) {
      toast.push('warn', '종료일은 시작일과 같거나 이후여야 합니다.');
      return;
    }
    if (span > 62) {
      toast.push('warn', '기간 일괄 등록은 1회 최대 62일까지 지원합니다.');
      return;
    }
    if (bulkModal.selectedSites.length === 0) {
      toast.push('warn', '적용할 사이트를 1개 이상 선택하세요.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.bulkUpsertHolidays({
        holiday_date: bulkModal.date,
        end_date: effEnd,
        holiday_type: bulkModal.holidayType,
        holiday_desc: bulkModal.desc.trim(),
        site_codes: bulkModal.selectedSites,
      });
      const nextYear = res.holiday_date.slice(0, 4);
      toast.push(
        'ok',
        res.date_count > 1
          ? `${bulkModal.date} ~ ${effEnd} (${res.date_count}일) · ${res.applied_count}개 사이트 일괄 등록 완료 (로컬)`
          : `${res.applied_count}개 사이트에 ${bulkModal.date} 휴일 일괄 등록 완료 (로컬)`
      );
      setBulkModal(null);
      if (nextYear && nextYear !== year) {
        setYear(nextYear);
      } else {
        await load(year);
      }
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '휴일 일괄 등록 실패');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    if (!data || data.dates.length === 0) return;
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['일자', '설명', '누락수', ...visibleSites.map((s) => `#${s.site_code} ${s.site_name}`)];
    const lines = [header.map(esc).join(',')];
    for (const r of rows) {
      const cells = visibleSites.map((s) => {
        const c = r.cells[String(s.site_code)];
        return c ? `${c.type_label}(${c.holiday_type})` : '미등록';
      });
      lines.push([r.formatted_date, r.summary_desc || '-', String(r.missing_count), ...cells].map(esc).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `wise_holidays_${year}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openBulkCreate = () => {
    if (!data) return;
    const initDate = `${year}-01-01`;
    setBulkModal({
      mode: 'create',
      date: initDate,
      endDate: initDate,
      holidayType: '2',
      desc: '',
      selectedSites: data.sites.map((s) => s.site_code),
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15.5, letterSpacing: '-0.02em' }}>휴일</span>
          {data?.oracle_connected && (
            <span className="pill pill-chip mono">
              {data.year}년 · {kpis.dates}일 · {data.sites.length}사이트
            </span>
          )}
          {(data?.local_change_count ?? 0) > 0 && (
            <span className="pill pill-info mono" style={{ fontSize: 11 }}>
              로컬 변경 {data?.local_change_count}건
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
          {canEdit && data?.oracle_connected && (data.local_change_count ?? 0) > 0 && (
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ borderColor: 'var(--primary)', color: 'var(--primary)' }}
              onClick={() => setSyncModalOpen(true)}
              title="로컬 변경사항을 Oracle MASTER_HOLIDAY에 일괄 반영"
            >
              <UploadCloud size={13} />
              Oracle 반영 ({data.local_change_count})
            </button>
          )}
          {canEdit && data?.oracle_connected && (
            <button type="button" className="studio-btn is-sm is-primary" onClick={openBulkCreate}>
              <Plus size={13} />
              일괄 등록
            </button>
          )}
          {data?.oracle_connected && rows.length > 0 && (
            <button type="button" className="studio-btn is-sm" onClick={handleExportCsv} title="현재 매트릭스 CSV 내보내기">
              <Download size={12} />
              CSV
            </button>
          )}
          <button type="button" className="studio-btn is-icon" onClick={() => load(year)} disabled={loading} title="새로고침">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SegmentedTabs
            value={filter}
            onChange={setFilter}
            items={[
              { value: 'all', label: `전체 (${kpis.dates})` },
              { value: 'missing', label: `누락 포함 (${kpis.partial})` },
            ]}
          />
          {data?.oracle_connected && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--muted)' }}>
              <span className="pill pill-ok mono" style={{ fontSize: 10.5 }}>
                완전 {kpis.full}일
              </span>
              <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>
                지정2 {kpis.type2} · 공휴1 {kpis.type1}
              </span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {canEdit && (
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>
              셀 클릭으로 개별 수정 · <strong style={{ color: 'var(--err-fg)' }}>누락</strong> 클릭으로 일괄 보완
            </span>
          )}
          <div style={{ position: 'relative' }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
            <input
              type="text"
              className="studio-input"
              style={{ width: 185, paddingLeft: 28 }}
              placeholder="사이트 필터"
              value={siteQuery}
              onChange={(e) => setSiteQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
          <div className="studio-table-wrap" style={{ flex: 1 }}>
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ position: 'sticky', left: 0, zIndex: 4, background: 'var(--surface-alt)', width: 102, minWidth: 102 }}>일자</th>
                  <th style={{ position: 'sticky', left: 102, zIndex: 4, background: 'var(--surface-alt)', width: 132, minWidth: 132 }}>
                    설명
                  </th>
                  <th style={{ position: 'sticky', left: 234, zIndex: 4, background: 'var(--surface-alt)', width: 86, minWidth: 86, borderRight: '1px solid var(--border)' }}>
                    상태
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
                      {loading ? '조회 중...' : '표시할 휴일 데이터가 없습니다.'}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    // Infer dominant holiday type for 1-click missing-site fill
                    const cellVals = Object.values(row.cells);
                    const dominantType: '1' | '2' =
                      cellVals.filter((c) => c.holiday_type === '1').length > cellVals.length / 2 ? '1' : '2';

                    return (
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
                            left: 102,
                            zIndex: 2,
                            background: 'var(--surface)',
                            maxWidth: 132,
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
                            left: 234,
                            zIndex: 2,
                            background: 'var(--surface)',
                            borderRight: '1px solid var(--border)',
                          }}
                        >
                          {row.missing_count > 0 && canEdit ? (
                            <button
                              type="button"
                              className="pill mono pill-err"
                              style={{ cursor: 'pointer', border: 'none' }}
                              title={`누락된 ${row.missing_count}개 사이트 일괄 보완`}
                              onClick={() =>
                                setBulkModal({
                                  mode: 'fill-missing',
                                  date: row.formatted_date,
                                  endDate: row.formatted_date,
                                  holidayType: dominantType,
                                  desc: row.summary_desc.split(' / ')[0] || '',
                                  selectedSites: row.missing_sites,
                                })
                              }
                            >
                              누락 {row.missing_count}
                            </button>
                          ) : (
                            <span className={`pill mono ${row.missing_count > 0 ? 'pill-err' : 'pill-ok'}`}>
                              {row.missing_count > 0 ? `누락 ${row.missing_count}` : '완전'}
                            </span>
                          )}
                        </td>
                        {visibleSites.map((s) => {
                          const cell = row.cells[String(s.site_code)];
                          return (
                            <td key={s.site_code} style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                disabled={!canEdit}
                                onClick={() =>
                                  setCellModal({
                                    siteCode: s.site_code,
                                    siteName: s.site_name,
                                    date: row.date,
                                    formattedDate: row.formatted_date,
                                    exists: Boolean(cell),
                                    holidayType: (cell?.holiday_type === '1' ? '1' : '2') as '1' | '2',
                                    desc: cell?.desc || row.summary_desc.split(' / ')[0] || '',
                                  })
                                }
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: 0,
                                  cursor: canEdit ? 'pointer' : 'default',
                                }}
                                title={
                                  cell
                                    ? `${s.site_name} · ${cell.type_label}(${cell.holiday_type}) · ${cell.desc}${cell.is_local ? ' [로컬 수정]' : ''}`
                                    : `${s.site_name} · 미등록 (클릭하여 추가)`
                                }
                              >
                                {cell ? (
                                  <span
                                    className={`pill ${cell.holiday_type === '1' ? 'pill-chip' : 'pill-ok'}`}
                                    style={{
                                      fontSize: 10.5,
                                      outline: cell.is_local ? '1.5px solid var(--primary)' : undefined,
                                    }}
                                  >
                                    {cell.type_label}
                                  </span>
                                ) : (
                                  <span className="pill pill-err" style={{ fontSize: 10.5 }}>
                                    미등록
                                  </span>
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Individual Cell Edit Modal */}
      {cellModal && (
        <div className="modal-backdrop" onClick={() => !saving && setCellModal(null)}>
          <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <CalendarDays size={16} style={{ color: 'var(--primary)' }} />
                휴일 개별 편집 · <span className="mono">{cellModal.formattedDate}</span>
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setCellModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                #{cellModal.siteCode} {cellModal.siteName}
                <span className="pill pill-muted" style={{ marginLeft: 8, fontSize: 10.5 }}>
                  로컬 반영 (운영 Oracle 미반영)
                </span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  휴일 유형
                </label>
                <select
                  className="studio-select"
                  style={{ width: '100%' }}
                  value={cellModal.holidayType}
                  onChange={(e) => setCellModal({ ...cellModal, holidayType: e.target.value as '1' | '2' })}
                >
                  <option value="2">지정휴일 (2)</option>
                  <option value="1">공휴일 (1)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  설명 (HOLIDAY_DESC)
                </label>
                <input
                  type="text"
                  autoFocus
                  className="studio-input"
                  style={{ width: '100%' }}
                  placeholder="예: 성탄절, 임시공휴일"
                  value={cellModal.desc}
                  onChange={(e) => setCellModal({ ...cellModal, desc: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !saving) handleSaveCell(false);
                  }}
                />
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
              <div>
                {cellModal.exists && (
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ color: 'var(--err-fg)', borderColor: 'var(--err-border)' }}
                    disabled={saving}
                    onClick={() => handleSaveCell(true)}
                  >
                    <Trash2 size={13} />
                    미등록 처리
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="studio-btn" disabled={saving} onClick={() => setCellModal(null)}>
                  취소
                </button>
                <button type="button" className="studio-btn is-primary" disabled={saving} onClick={() => handleSaveCell(false)}>
                  {saving ? '저장 중...' : '저장'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Holiday Create (Single / Date-Range) & Missing-Site Fill Modal */}
      {bulkModal && data && (() => {
        const effEnd = bulkModal.mode === 'fill-missing' ? bulkModal.date : bulkModal.endDate || bulkModal.date;
        const daySpan = calcDaySpan(bulkModal.date, effEnd);
        const rangeInvalid = daySpan < 1 || daySpan > 62;
        return (
        <div className="modal-backdrop" onClick={() => !saving && setBulkModal(null)}>
          <form className="modal-card" style={{ maxWidth: 540 }} onSubmit={handleSaveBulk} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <Sparkles size={16} style={{ color: 'var(--primary)' }} />
                {bulkModal.mode === 'fill-missing'
                  ? `누락 사이트 일괄 보완 (${bulkModal.date})`
                  : '휴일 일괄 등록 (단일 · 기간)'}
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setBulkModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              {bulkModal.mode === 'create' ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                      시작일
                    </label>
                    <input
                      type="date"
                      className="studio-input mono"
                      style={{ width: '100%' }}
                      value={bulkModal.date}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        setBulkModal({
                          ...bulkModal,
                          date: nextStart,
                          endDate: !bulkModal.endDate || bulkModal.endDate < nextStart ? nextStart : bulkModal.endDate,
                        });
                      }}
                      required
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                      종료일 (연휴 시 선택)
                    </label>
                    <input
                      type="date"
                      className="studio-input mono"
                      style={{ width: '100%' }}
                      min={bulkModal.date}
                      value={bulkModal.endDate}
                      onChange={(e) => setBulkModal({ ...bulkModal, endDate: e.target.value })}
                      required
                    />
                  </div>
                  <div style={{ paddingBottom: 4 }}>
                    <span className={`pill mono ${rangeInvalid ? 'pill-err' : daySpan > 1 ? 'pill-chip' : 'pill-muted'}`}>
                      {daySpan < 1 ? '날짜 오류' : daySpan > 62 ? '최대 62일' : `${daySpan}일`}
                    </span>
                  </div>
                </div>
              ) : (
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    대상 일자
                  </label>
                  <input type="date" className="studio-input mono" style={{ width: '100%' }} disabled value={bulkModal.date} />
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    휴일 유형
                  </label>
                  <select
                    className="studio-select"
                    style={{ width: '100%' }}
                    value={bulkModal.holidayType}
                    onChange={(e) => setBulkModal({ ...bulkModal, holidayType: e.target.value as '1' | '2' })}
                  >
                    <option value="2">지정휴일 (2)</option>
                    <option value="1">공휴일 (1)</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    휴일 설명
                  </label>
                  <input
                    type="text"
                    autoFocus
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="예: 추석 연휴, 설 연휴, 임시공휴일"
                    value={bulkModal.desc}
                    onChange={(e) => setBulkModal({ ...bulkModal, desc: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                    적용 센터 ({bulkModal.selectedSites.length} / {data.sites.length}) ·{' '}
                    <span style={{ fontWeight: 500 }}>연중무휴 센터 제외 가능</span>
                  </label>
                  <div style={{ display: 'flex', gap: 5 }}>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      style={{ height: 22, fontSize: 10.5 }}
                      onClick={() => setBulkModal({ ...bulkModal, selectedSites: data.sites.map((s) => s.site_code) })}
                    >
                      전체 선택
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      style={{ height: 22, fontSize: 10.5 }}
                      onClick={() => setBulkModal({ ...bulkModal, selectedSites: [] })}
                    >
                      전체 해제
                    </button>
                  </div>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(135px, 1fr))',
                    gap: 5,
                    maxHeight: 175,
                    overflowY: 'auto',
                    padding: 8,
                    borderRadius: 9,
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {data.sites.map((s) => {
                    const checked = bulkModal.selectedSites.includes(s.site_code);
                    return (
                      <label
                        key={s.site_code}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          cursor: 'pointer',
                          overflow: 'hidden',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...bulkModal.selectedSites, s.site_code]
                              : bulkModal.selectedSites.filter((c) => c !== s.site_code);
                            setBulkModal({ ...bulkModal, selectedSites: next });
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          #{s.site_code} {s.site_name.replace(/^\d+\./, '')}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" disabled={saving} onClick={() => setBulkModal(null)}>
                취소
              </button>
              <button
                type="submit"
                className="studio-btn is-primary"
                disabled={saving || rangeInvalid || bulkModal.selectedSites.length === 0}
              >
                <Sparkles size={13} />
                {saving
                  ? '등록 중...'
                  : daySpan > 1
                  ? `${daySpan}일 × ${bulkModal.selectedSites.length}개 센터 일괄 적용`
                  : `${bulkModal.selectedSites.length}개 센터 일괄 적용`}
              </button>
            </div>
          </form>
        </div>
        );
      })()}

      <HolidaySyncModal
        open={syncModalOpen}
        year={year}
        onClose={() => setSyncModalOpen(false)}
        onSynced={() => load(year)}
      />
    </div>
  );
};
