import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Building2,
  CalendarDays,
  Database,
  Download,
  Eye,
  EyeOff,
  Lock,
  Network,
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
import { GenesysHeaderBridge, GenesysHolidaysTab } from '../components/holidays/GenesysHolidaysTab';
import { IvrSiteConfigModal } from '../components/holidays/IvrSiteConfigModal';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { TablePagination } from '../components/TablePagination';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { HolidayMatrixResponse } from '../types/studio';

type SortOrder = 'desc' | 'asc';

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
  date: string;
  endDate: string;
  holidayType: '1' | '2';
  desc: string;
  selectedSites: number[];
}

function calcDaySpan(startIso: string, endIso: string): number {
  if (!startIso) return 0;
  const s = new Date(`${startIso}T00:00:00`);
  const e = new Date(`${endIso || startIso}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.floor((e.getTime() - s.getTime()) / 86_400_000) + 1;
}

export const HolidaysPage: React.FC = () => {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  const [subTab, setSubTab] = useState<'ivr' | 'genesys'>('ivr');
  const [visitedGenesys, setVisitedGenesys] = useState(false);
  const [genesysBridge, setGenesysBridge] = useState<GenesysHeaderBridge | null>(null);

  const [year, setYear] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [showDisabledSites, setShowDisabledSites] = useState(false);
  const [siteQuery, setSiteQuery] = useState('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HolidayMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [cellModal, setCellModal] = useState<CellEditTarget | null>(null);
  const [bulkModal, setBulkModal] = useState<BulkTarget | null>(null);
  const [siteModalOpen, setSiteModalOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const loadReqIdRef = useRef(0);

  const load = useCallback(
    async (y: string, refresh = false) => {
      const reqId = ++loadReqIdRef.current;
      setLoading(true);
      try {
        const res = await api.holidayMatrix(y, refresh);
        if (reqId !== loadReqIdRef.current) return;
        setData(res);
        setPage(1);
      } catch (err) {
        if (reqId !== loadReqIdRef.current) return;
        toast.push('err', err instanceof Error ? err.message : '휴일 조회 실패');
      } finally {
        if (reqId === loadReqIdRef.current) {
          setLoading(false);
        }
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

  const realSites = useMemo(
    () => (data?.sites || []).filter((s) => s.site_code > 0),
    [data]
  );
  const activeSites = useMemo(
    () => realSites.filter((s) => s.is_active !== false),
    [realSites]
  );
  const disabledSiteCount = realSites.length - activeSites.length;

  const visibleSites = useMemo(() => {
    const q = siteQuery.trim().toLowerCase();
    return realSites.filter((s) => {
      if (!showDisabledSites && s.is_active === false) return false;
      if (!q) return true;
      return s.site_name.toLowerCase().includes(q) || String(s.site_code).includes(q);
    });
  }, [realSites, siteQuery, showDisabledSites]);

  const rows = useMemo(() => {
    if (!data) return [];
    const list = [...data.dates];
    list.sort((a, b) =>
      sortOrder === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)
    );
    return list;
  }, [data, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [rows, safePage, pageSize]
  );

  const kpis = useMemo(() => {
    if (!data) return { dates: 0, type1: 0, type2: 0 };
    let type1 = 0;
    let type2 = 0;
    for (const d of data.dates) {
      for (const cell of Object.values(d.cells)) {
        if (cell.holiday_type === '1') type1 += 1;
        else if (cell.holiday_type === '2') type2 += 1;
      }
    }
    return { dates: data.dates.length, type1, type2 };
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
          ? `${cellModal.siteName} · ${cellModal.formattedDate} 휴일 삭제 완료`
          : `${cellModal.siteName} · ${cellModal.formattedDate} 휴일 저장 완료`
      );
      setCellModal(null);
      window.dispatchEvent(new Event('wise-holidays-changed'));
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
    const effEnd = bulkModal.endDate || bulkModal.date;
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
      const startYear = res.holiday_date.slice(0, 4);
      const endYear = (res.end_date || res.holiday_date).slice(0, 4);
      toast.push(
        'ok',
        res.date_count > 1
          ? `${bulkModal.date} ~ ${effEnd} (${res.date_count}일) · ${res.applied_count}개 센터 일괄 등록 완료`
          : `${res.applied_count}개 센터에 ${bulkModal.date} 휴일 일괄 등록 완료`
      );
      setBulkModal(null);
      window.dispatchEvent(new Event('wise-holidays-changed'));
      if (startYear && endYear && startYear !== endYear) {
        if (year !== 'all') {
          setYear('all');
        } else {
          await load('all');
        }
      } else if (year !== 'all' && startYear && startYear !== year) {
        setYear(startYear);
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
    if (!data || rows.length === 0) return;
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['일자', '설명', ...visibleSites.map((s) => `#${s.site_code} ${s.site_name}`)];
    const lines = [header.map(esc).join(',')];
    for (const r of rows) {
      const cells = visibleSites.map((s) => {
        const c = r.cells[String(s.site_code)];
        return c ? `${c.type_label}(${c.holiday_type})` : '-';
      });
      lines.push([r.formatted_date, r.summary_desc || '-', ...cells].map(esc).join(','));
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
    const now = new Date();
    const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const initDate = year === 'all' ? localToday : `${year}-01-01`;
    setBulkModal({
      date: initDate,
      endDate: initDate,
      holidayType: '2',
      desc: '',
      selectedSites: activeSites
        .filter((s) => s.default_holiday_policy !== 'ALWAYS_OPEN')
        .map((s) => s.site_code),
    });
  };

  const handleDiscardAllIvrPending = async () => {
    if (ivrPendingCount <= 0) return;
    if (
      !window.confirm(
        `Oracle에 반영되지 않은 IVR 로컬 변경점 ${ivrPendingCount}건을 모두 삭제할까요?\n(실제 Oracle DB 데이터는 변경되지 않습니다.)`
      )
    ) {
      return;
    }
    setDiscarding(true);
    try {
      const res = await api.discardAllLocalHolidays(year);
      toast.push('ok', `IVR 미반영 변경점 ${res.deleted_count}건 삭제 완료`);
      window.dispatchEvent(new Event('wise-holidays-changed'));
      await load(year);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '변경점 삭제 실패');
    } finally {
      setDiscarding(false);
    }
  };

  const toggleSortOrder = () => {
    setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    setPage(1);
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
  };

  const ivrPendingCount = data?.local_change_count ?? 0;
  const genesysPendingCount = genesysBridge?.pendingCount ?? 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header
        className="studio-subheader"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
          alignItems: 'center',
        }}
      >
        <div className="studio-subheader-title" style={{ justifySelf: 'start' }}>
          <span style={{ fontWeight: 800, fontSize: 15.5, letterSpacing: '-0.02em' }}>휴일</span>
          {subTab === 'ivr' && data?.oracle_connected && (
            <span className="pill pill-chip mono">
              {year === 'all' ? '전체' : `${year}년`} · {kpis.dates}일 ·{' '}
              {disabledSiteCount > 0
                ? `활성 ${activeSites.length} / ${realSites.length}사이트`
                : `${realSites.length}사이트`}
            </span>
          )}
          {subTab === 'genesys' && genesysBridge && (
            <span className="pill pill-chip mono">
              {genesysBridge.year === 'all' ? '전체' : `${genesysBridge.year}년`} · {genesysBridge.dateCount}일 ·{' '}
              {genesysBridge.disabledCount > 0
                ? `활성 ${genesysBridge.profileCount} / ${genesysBridge.profileCount + genesysBridge.disabledCount}센터`
                : `${genesysBridge.profileCount}센터`}
            </span>
          )}
        </div>

        <div style={{ justifySelf: 'center' }}>
          <SegmentedTabs
            value={subTab}
            onChange={(next) => {
              if (next === 'genesys') setVisitedGenesys(true);
              setSubTab(next);
            }}
            items={[
              {
                value: 'ivr',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Database size={12} /> IVR
                    {ivrPendingCount > 0 && (
                      <span className="pill pill-info mono" style={{ fontSize: 9.5, padding: '0 5px', height: 16 }}>
                        {ivrPendingCount}
                      </span>
                    )}
                  </span>
                ),
              },
              {
                value: 'genesys',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Network size={12} /> Genesys
                    {genesysPendingCount > 0 && (
                      <span className="pill pill-info mono" style={{ fontSize: 9.5, padding: '0 5px', height: 16 }}>
                        {genesysPendingCount}
                      </span>
                    )}
                  </span>
                ),
              },
            ]}
          />
        </div>

        <div
          style={{
            justifySelf: 'end',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            flexWrap: 'nowrap',
            gap: 6,
            flexShrink: 0,
          }}
        >
          {subTab === 'ivr' ? (
            <>
              {canEdit && data?.oracle_connected && (
                <button
                  type="button"
                  className={`studio-btn is-sync-cta ${ivrPendingCount > 0 ? 'has-pending' : ''}`}
                  disabled={ivrPendingCount === 0}
                  onClick={() => setSyncModalOpen(true)}
                  title={
                    ivrPendingCount > 0
                      ? `로컬 변경 ${ivrPendingCount}건을 Oracle MASTER_HOLIDAY에 일괄 반영`
                      : 'Oracle에 반영할 대기 변경사항이 없습니다'
                  }
                >
                  <UploadCloud size={14} />
                  Oracle 반영
                  {ivrPendingCount > 0 && <span className="sync-cta-badge mono">{ivrPendingCount}</span>}
                </button>
              )}
              {canEdit && data?.oracle_connected && (
                <button type="button" className="studio-btn is-sm is-primary" onClick={openBulkCreate}>
                  <Plus size={13} />
                  일괄 등록
                </button>
              )}
              <button type="button" className="studio-btn is-icon" onClick={() => load(year, true)} disabled={loading} title="새로고침">
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              </button>
            </>
          ) : (
            <>
              {canEdit && (
                <button
                  type="button"
                  className={`studio-btn is-sync-cta ${genesysPendingCount > 0 ? 'has-pending' : ''}`}
                  disabled={genesysPendingCount === 0}
                  onClick={() => genesysBridge?.openSync()}
                  title={
                    genesysPendingCount > 0
                      ? `로컬 변경 ${genesysPendingCount}건을 Genesys CME CfgStatTable에 반영`
                      : 'Genesys CME에 반영할 대기 변경사항이 없습니다'
                  }
                >
                  <UploadCloud size={14} />
                  Genesys 반영
                  {genesysPendingCount > 0 && <span className="sync-cta-badge mono">{genesysPendingCount}</span>}
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  className="studio-btn is-sm is-primary"
                  disabled={!genesysBridge || genesysBridge.profileCount === 0}
                  onClick={() => genesysBridge?.openBulk()}
                >
                  <Plus size={13} />
                  일괄 등록
                </button>
              )}
              <button
                type="button"
                className="studio-btn is-icon"
                onClick={() => genesysBridge?.refresh()}
                disabled={Boolean(genesysBridge?.loading)}
                title="새로고침"
              >
                <RefreshCw size={14} className={genesysBridge?.loading ? 'animate-spin' : ''} />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Tab 1: IVR (WISE Oracle MASTER_HOLIDAY) */}
      <div
        style={{
          display: subTab === 'ivr' ? 'flex' : 'none',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
      <div className="studio-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <select
            className="studio-select mono"
            style={{ height: 28, fontSize: 12 }}
            value={year}
            onChange={(e) => setYear(e.target.value)}
          >
            <option value="all">전체 연도</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}년
              </option>
            ))}
          </select>
          <button
            type="button"
            className="studio-btn is-sm"
            onClick={toggleSortOrder}
            title="일자 정렬 순서 변경"
          >
            {sortOrder === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
            {sortOrder === 'desc' ? '최신순' : '오래된순'}
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={showDisabledSites}
            className={`studio-btn is-sm ${showDisabledSites ? 'is-primary' : ''}`}
            onClick={() => setShowDisabledSites((v) => !v)}
            title="비활성화된 숨김 사이트를 조회 목록에 표시/숨김 (기본값: 미표시)"
          >
            {showDisabledSites ? <Eye size={12} /> : <EyeOff size={12} />}
            숨김 센터 표시{disabledSiteCount > 0 ? ` (${disabledSiteCount})` : ''}
          </button>
          {data?.oracle_connected && (
            <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>
              지정2 {kpis.type2} · 공휴1 {kpis.type1}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
          {data?.oracle_connected && (
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={() => setSiteModalOpen(true)}
              title="IVR 사이트 활성/비활성(숨김·잠금) 및 기본 정책 관리"
            >
              <Building2 size={13} />
              센터 관리 ({realSites.length})
            </button>
          )}
          {data?.oracle_connected && rows.length > 0 && (
            <button type="button" className="studio-btn is-sm" onClick={handleExportCsv} title="현재 매트릭스 CSV 내보내기">
              <Download size={12} />
              CSV
            </button>
          )}
        </div>
      </div>

      {/* High-visibility IVR Oracle Pending Staging Strip */}
      {canEdit && data?.oracle_connected && ivrPendingCount > 0 && (
        <div className="sync-pending-strip">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700 }}>
            <UploadCloud size={15} style={{ color: 'var(--primary)' }} />
            <span>
              미반영 IVR 휴일 변경사항 <strong className="mono">{ivrPendingCount}건</strong>이 로컬에 대기 중입니다.
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ color: 'var(--err-fg)', borderColor: 'var(--err-border)' }}
              disabled={discarding}
              onClick={handleDiscardAllIvrPending}
              title="서버 반영 전 로컬 대기 변경점 전체 삭제"
            >
              <Trash2 size={13} />
              {discarding ? '삭제 중...' : '변경점 전체 삭제'}
            </button>
            <button
              type="button"
              className="studio-btn is-sync-cta has-pending"
              disabled={discarding}
              onClick={() => setSyncModalOpen(true)}
            >
              <UploadCloud size={14} />
              Oracle 반영
              <span className="sync-cta-badge mono">{ivrPendingCount}</span>
            </button>
          </div>
        </div>
      )}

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
          <>
          <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ position: 'sticky', left: 0, zIndex: 4, background: 'var(--surface-alt)', width: 112, minWidth: 112 }}>
                    <button
                      type="button"
                      onClick={toggleSortOrder}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        font: 'inherit',
                        fontWeight: 700,
                        padding: 0,
                        cursor: 'pointer',
                      }}
                      title={sortOrder === 'desc' ? '오래된순으로 정렬' : '최신순으로 정렬'}
                    >
                      일자
                      {sortOrder === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                    </button>
                  </th>
                  <th
                    style={{
                      position: 'sticky',
                      left: 112,
                      zIndex: 4,
                      background: 'var(--surface-alt)',
                      width: 152,
                      minWidth: 152,
                      borderRight: '1px solid var(--border)',
                    }}
                  >
                    설명
                  </th>
                  {visibleSites.map((s) => {
                    const locked = s.is_active === false;
                    return (
                    <th
                      key={s.site_code}
                      className="mono"
                      title={
                        locked
                          ? `${s.site_name} [비활성화됨]\n휴일 등록·편집·Oracle 반영 중지 (센터 관리에서 활성화 가능)`
                          : s.site_name
                      }
                      style={{
                        textAlign: 'center',
                        minWidth: 78,
                        opacity: locked ? 0.5 : 1,
                        background: locked ? 'var(--surface-alt)' : undefined,
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        {locked && <Lock size={10} />}
                        <span>#{s.site_code}</span>
                      </div>
                      <div
                        style={{
                          fontWeight: 500,
                          fontSize: 10,
                          maxWidth: 74,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          margin: '0 auto',
                          textDecoration: locked ? 'line-through' : undefined,
                        }}
                      >
                        {s.site_name.replace(/^\d+\./, '')}
                      </div>
                    </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={visibleSites.length + 2} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                      <CalendarDays size={16} style={{ display: 'inline', marginRight: 6 }} />
                      {loading ? '조회 중...' : '표시할 휴일 데이터가 없습니다.'}
                    </td>
                  </tr>
                ) : (
                  pageRows.map((row) => (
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
                          left: 112,
                          zIndex: 2,
                          background: 'var(--surface)',
                          maxWidth: 152,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          borderRight: '1px solid var(--border)',
                        }}
                        title={row.summary_desc}
                      >
                        {row.summary_desc || '-'}
                      </td>
                      {visibleSites.map((s) => {
                        const cell = row.cells[String(s.site_code)];
                        const locked = s.is_active === false;
                        return (
                          <td
                            key={s.site_code}
                            style={{
                              textAlign: 'center',
                              opacity: locked ? 0.48 : 1,
                              background: locked ? 'var(--surface-alt)' : undefined,
                            }}
                          >
                            <button
                              type="button"
                              disabled={!canEdit || locked}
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
                                cursor: canEdit && !locked ? 'pointer' : 'not-allowed',
                              }}
                              title={
                                locked
                                  ? `${s.site_name} · 비활성화 상태 (편집·Oracle 반영 불가)`
                                  : cell
                                  ? `${s.site_name} · ${cell.type_label}(${cell.holiday_type}) · ${cell.desc}${cell.is_local ? ' [로컬 수정]' : ''}`
                                  : `${s.site_name} · 휴일 추가`
                              }
                            >
                              {cell ? (
                                <span
                                  className={`pill ${locked ? 'pill-muted' : cell.holiday_type === '1' ? 'pill-chip' : 'pill-ok'}`}
                                  style={{
                                    fontSize: 10.5,
                                    outline: !locked && cell.is_local ? '1.5px solid var(--primary)' : undefined,
                                  }}
                                >
                                  {locked ? '중지' : cell.type_label}
                                </span>
                              ) : (
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minWidth: 38,
                                    height: 22,
                                    borderRadius: 999,
                                    fontSize: 11.5,
                                    color: 'var(--muted)',
                                    opacity: 0.55,
                                  }}
                                >
                                  {locked ? '—' : '-'}
                                </span>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            totalItems={rows.length}
            page={safePage}
            pageSize={pageSize}
            unitLabel="일"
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
          </>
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
              <button type="button" className="studio-btn is-icon" disabled={saving} onClick={() => !saving && setCellModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                #{cellModal.siteCode} {cellModal.siteName}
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
                  설명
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
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !saving) handleSaveCell(false);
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
                    삭제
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

      {/* Bulk Holiday Create (Single / Date-Range) Modal */}
      {bulkModal && data && (() => {
        const effEnd = bulkModal.endDate || bulkModal.date;
        const daySpan = calcDaySpan(bulkModal.date, effEnd);
        const rangeInvalid = daySpan < 1 || daySpan > 62;
        return (
          <div className="modal-backdrop" onClick={() => !saving && setBulkModal(null)}>
            <form className="modal-card" style={{ maxWidth: 540 }} onSubmit={handleSaveBulk} onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                  <Sparkles size={16} style={{ color: 'var(--primary)' }} />
                  휴일 일괄 등록
                </div>
                <button type="button" className="studio-btn is-icon" onClick={() => setBulkModal(null)}>
                  <X size={15} />
                </button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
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
                      종료일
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
                      적용 센터 ({bulkModal.selectedSites.length} / 활성 {activeSites.length}
                      {disabledSiteCount > 0 ? ` · 비활성 ${disabledSiteCount} 제외` : ''})
                    </label>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 22, fontSize: 10.5 }}
                        onClick={() =>
                          setBulkModal({
                            ...bulkModal,
                            selectedSites: activeSites
                              .filter((s) => s.default_holiday_policy !== 'ALWAYS_OPEN')
                              .map((s) => s.site_code),
                          })
                        }
                      >
                        기본 정책
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 22, fontSize: 10.5 }}
                        onClick={() => setBulkModal({ ...bulkModal, selectedSites: activeSites.map((s) => s.site_code) })}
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
                      gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
                      gap: 5,
                      maxHeight: 175,
                      overflowY: 'auto',
                      padding: 8,
                      borderRadius: 9,
                      background: 'var(--surface-alt)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {activeSites.map((s) => {
                      const checked = bulkModal.selectedSites.includes(s.site_code);
                      const isAlwaysOpen = s.default_holiday_policy === 'ALWAYS_OPEN';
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
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            #{s.site_code} {s.site_name.replace(/^\d+\./, '')}
                          </span>
                          {isAlwaysOpen && (
                            <span style={{ fontSize: 9.5, color: 'var(--warn-fg)', flexShrink: 0 }}>무휴</span>
                          )}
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

      <IvrSiteConfigModal
        open={siteModalOpen}
        canEdit={canEdit}
        sites={realSites}
        onClose={() => setSiteModalOpen(false)}
        onChanged={() => load(year)}
      />

      <HolidaySyncModal
        open={syncModalOpen}
        year={year}
        onClose={() => setSyncModalOpen(false)}
        onSynced={() => {
          window.dispatchEvent(new Event('wise-holidays-changed'));
          load(year);
        }}
      />
      </div>

      {/* Tab 2: Genesys (CfgStatTable / CfgStatDay via TelOps PSDK) */}
      {visitedGenesys && (
        <div
          style={{
            display: subTab === 'genesys' ? 'flex' : 'none',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          <GenesysHolidaysTab onHeaderBridge={setGenesysBridge} />
        </div>
      )}
    </div>
  );
};
