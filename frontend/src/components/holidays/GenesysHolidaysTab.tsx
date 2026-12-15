import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Building2,
  CalendarDays,
  Clock,
  Database,
  Eye,
  EyeOff,
  Lock,
  Network,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { CenterHolidayProfileDto, GenesysHolidayMatrixResponse } from '../../types/studio';
import { TablePagination } from '../TablePagination';
import { useToast } from '../Toast';
import { CenterProfileModal } from './CenterProfileModal';
import { GenesysCleanupModal } from './GenesysCleanupModal';
import { GenesysHolidaySyncModal } from './GenesysHolidaySyncModal';
import { StatDayManagerModal } from './StatDayManagerModal';

type SortOrder = 'desc' | 'asc';

interface GenesysCellEditTarget {
  profileId: number;
  centerName: string;
  statTableName: string;
  date: string;
  formattedDate: string;
  exists: boolean;
  desc: string;
}

interface GenesysBulkTarget {
  date: string;
  endDate: string;
  desc: string;
  selectedProfileIds: number[];
}

function calcDaySpan(startIso: string, endIso: string): number {
  if (!startIso) return 0;
  const s = new Date(`${startIso}T00:00:00`);
  const e = new Date(`${endIso || startIso}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.floor((e.getTime() - s.getTime()) / 86_400_000) + 1;
}

export interface GenesysHeaderBridge {
  year: string;
  years: string[];
  loading: boolean;
  connected: boolean;
  profileCount: number;
  disabledCount: number;
  dateCount: number;
  pendingCount: number;
  hasRows: boolean;
  setYear: (y: string) => void;
  openBulk: () => void;
  openSync: () => void;
  exportCsv: () => void;
  refresh: () => void;
}

interface GenesysHolidaysTabProps {
  onHeaderBridge?: (bridge: GenesysHeaderBridge) => void;
}

export const GenesysHolidaysTab: React.FC<GenesysHolidaysTabProps> = ({ onHeaderBridge }) => {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';
  const isAdmin = user?.role === 'ADMIN';

  const [year, setYear] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [cmeOnly, setCmeOnly] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
  const [centerQuery, setCenterQuery] = useState('');
  const [bulkFilter, setBulkFilter] = useState('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<GenesysHolidayMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [cellModal, setCellModal] = useState<GenesysCellEditTarget | null>(null);
  const [bulkModal, setBulkModal] = useState<GenesysBulkTarget | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [statDayModalOpen, setStatDayModalOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [cleanupModalOpen, setCleanupModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const tableWrapRef = useRef<HTMLDivElement>(null);
  const loadReqIdRef = useRef(0);

  const load = useCallback(
    async (y: string, refresh = false) => {
      const reqId = ++loadReqIdRef.current;
      setLoading(true);
      try {
        const res = await api.genesysHolidayMatrix(y, refresh);
        if (reqId !== loadReqIdRef.current) return;
        setData(res);
        setPage(1);
      } catch (err) {
        if (reqId !== loadReqIdRef.current) return;
        toast.push('err', err instanceof Error ? err.message : 'Genesys 휴일 조회 실패');
      } finally {
        if (reqId === loadReqIdRef.current) setLoading(false);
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
    const curY = String(new Date().getFullYear());
    return [curY];
  }, [data]);

  const allProfiles = useMemo(() => data?.profiles || [], [data]);
  const activeProfiles = useMemo(() => allProfiles.filter((p) => p.is_active), [allProfiles]);
  const disabledCount = allProfiles.length - activeProfiles.length;

  const visibleProfiles = useMemo(() => {
    const q = centerQuery.trim().toLowerCase();
    return allProfiles.filter((p) => {
      if (!showDisabled && !p.is_active) return false;
      if (cmeOnly && !p.table_exists_in_cme) return false;
      if (!q) return true;
      return (
        p.center_name.toLowerCase().includes(q) ||
        (p.genesys_stat_table_name || '').toLowerCase().includes(q) ||
        (p.location || '').toLowerCase().includes(q)
      );
    });
  }, [allProfiles, centerQuery, cmeOnly, showDisabled]);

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

  const stats = useMemo(() => {
    let offCount = 0;
    let openCount = 0;
    let cmeCount = 0;
    for (const p of activeProfiles) {
      if (p.default_holiday_policy === 'ALWAYS_OPEN') openCount += 1;
      else offCount += 1;
    }
    for (const p of allProfiles) {
      if (p.table_exists_in_cme) cmeCount += 1;
    }
    return { offCount, openCount, cmeCount };
  }, [activeProfiles, allProfiles]);

  const pendingCount = data?.total_local_pending ?? data?.local_change_count ?? 0;

  const openBulkCreate = useCallback(() => {
    const now = new Date();
    const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const initDate = year === 'all' ? localToday : `${year}-01-01`;
    // Preset auto-selection: HOLIDAY_OFF checked by default, ALWAYS_OPEN unchecked
    const defaultChecked = activeProfiles
      .filter((p) => p.default_holiday_policy !== 'ALWAYS_OPEN')
      .map((p) => p.id);
    setBulkFilter('');
    setBulkModal({
      date: initDate,
      endDate: initDate,
      desc: '',
      selectedProfileIds: defaultChecked,
    });
  }, [activeProfiles, year]);

  const handleExportCsv = useCallback(() => {
    if (!data || rows.length === 0) return;
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = [
      '일자',
      '설명',
      ...visibleProfiles.map((p) => `${p.center_name} (${p.genesys_stat_table_name || '-'})`),
    ];
    const lines = [header.map(esc).join(',')];
    for (const r of rows) {
      const cells = visibleProfiles.map((p) => {
        const c = r.cells[String(p.id)];
        return c ? c.desc || '휴일' : '-';
      });
      lines.push([r.formatted_date, r.summary_desc || '-', ...cells].map(esc).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `genesys_holidays_${year}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [data, rows, visibleProfiles, year]);

  // Expose live header controls to parent HolidaysPage unified subheader
  useEffect(() => {
    onHeaderBridge?.({
      year,
      years,
      loading,
      connected: Boolean(data?.telops_connected),
      profileCount: activeProfiles.length,
      disabledCount,
      dateCount: rows.length,
      pendingCount,
      hasRows: rows.length > 0,
      setYear,
      openBulk: openBulkCreate,
      openSync: () => setSyncModalOpen(true),
      exportCsv: handleExportCsv,
      refresh: () => load(year, true),
    });
  }, [
    onHeaderBridge,
    year,
    years,
    loading,
    data?.telops_connected,
    activeProfiles.length,
    disabledCount,
    rows.length,
    pendingCount,
    openBulkCreate,
    handleExportCsv,
    load,
  ]);

  const handleSaveCell = async (del = false) => {
    if (!cellModal) return;
    setSaving(true);
    try {
      await api.upsertGenesysHolidayCell({
        profile_id: cellModal.profileId,
        holiday_date: cellModal.date,
        holiday_desc: cellModal.desc.trim(),
        delete: del,
      });
      toast.push(
        'ok',
        del
          ? `${cellModal.centerName} · ${cellModal.formattedDate} 삭제 스테이징 완료`
          : `${cellModal.centerName} · ${cellModal.formattedDate} 저장 스테이징 완료`
      );
      setCellModal(null);
      await load(year);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Genesys 휴일 저장 실패');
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
    if (bulkModal.selectedProfileIds.length === 0) {
      toast.push('warn', '적용할 센터를 1개 이상 선택하세요.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.bulkUpsertGenesysHolidays({
        holiday_date: bulkModal.date,
        end_date: effEnd,
        holiday_desc: bulkModal.desc.trim(),
        profile_ids: bulkModal.selectedProfileIds,
      });
      const startYear = res.holiday_date.slice(0, 4);
      const endYear = (res.end_date || res.holiday_date).slice(0, 4);
      toast.push(
        'ok',
        res.date_count > 1
          ? `${bulkModal.date} ~ ${effEnd} (${res.date_count}일) · ${res.applied_count}개 센터 스테이징 완료`
          : `${res.applied_count}개 센터에 ${bulkModal.date} 휴일 스테이징 완료`
      );
      setBulkModal(null);
      if (startYear && endYear && startYear !== endYear) {
        if (year !== 'all') setYear('all');
        else await load('all');
      } else if (year !== 'all' && startYear && startYear !== year) {
        setYear(startYear);
      } else {
        await load(year);
      }
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Genesys 휴일 일괄 등록 실패');
    } finally {
      setSaving(false);
    }
  };

  const handleDiscardAllGenesysPending = async () => {
    if (pendingCount <= 0) return;
    if (
      !window.confirm(
        `Genesys CME에 반영되지 않은 로컬 변경점 ${pendingCount}건을 모두 삭제할까요?\n(실제 Genesys Config Server 데이터는 변경되지 않습니다.)`
      )
    ) {
      return;
    }
    setDiscarding(true);
    try {
      const res = await api.discardAllGenesysLocalHolidays('all');
      toast.push('ok', `Genesys 미반영 변경점 ${res.deleted_count}건 삭제 완료`);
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

  const bulkFilteredProfiles: CenterHolidayProfileDto[] = useMemo(() => {
    const q = bulkFilter.trim().toLowerCase();
    if (!q) return activeProfiles;
    return activeProfiles.filter(
      (p) =>
        p.center_name.toLowerCase().includes(q) ||
        (p.genesys_stat_table_name || '').toLowerCase().includes(q)
    );
  }, [activeProfiles, bulkFilter]);

  return (
    <>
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
            className={`studio-btn is-sm ${cmeOnly ? 'is-primary' : ''}`}
            onClick={() => setCmeOnly((v) => !v)}
            title="CME에 CfgStatTable이 이미 생성된 센터만 보기"
          >
            CME 연결 ({stats.cmeCount})
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={showDisabled}
            className={`studio-btn is-sm ${showDisabled ? 'is-primary' : ''}`}
            onClick={() => setShowDisabled((v) => !v)}
            title="비활성화된 숨김 센터를 조회 목록에 표시/숨김 (기본값: 미표시)"
          >
            {showDisabled ? <Eye size={12} /> : <EyeOff size={12} />}
            숨김 센터 표시{disabledCount > 0 ? ` (${disabledCount})` : ''}
          </button>
          <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>
            휴무형 {stats.offCount} · 연중무휴 {stats.openCount}
          </span>
          {data?.noop_mode && (
            <span className="pill pill-warn" style={{ fontSize: 10.5 }}>
              TelOps NoOp 모드
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
            <input
              type="text"
              className="studio-input"
              style={{ width: 165, paddingLeft: 28 }}
              placeholder="센터 · StatTable 필터"
              value={centerQuery}
              onChange={(e) => setCenterQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="studio-btn is-sm"
            onClick={() => setProfileModalOpen(true)}
            title="선번장 센터 동기화 · 수동 센터 추가 · 기본 휴무/연중무휴 정책 관리"
          >
            <Building2 size={13} />
            센터 관리 ({data?.all_profile_count ?? activeProfiles.length})
          </button>
          <button
            type="button"
            className="studio-btn is-sm"
            onClick={() => setStatDayModalOpen(true)}
            title="Genesys CME Stat Day 원본 조회 · 생성 · 수정 · 영구 삭제"
          >
            <Database size={13} />
            Stat Day 관리
          </button>
          <button
            type="button"
            className="studio-btn is-sm"
            onClick={() => setCleanupModalOpen(true)}
            title="과거 CfgStatDay 수동/자동 정리 및 보관 일수(N일) 설정"
          >
            <Clock size={13} />
            과거 정리
          </button>
          {rows.length > 0 && (
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={handleExportCsv}
              title="Genesys 매트릭스 CSV 내보내기"
            >
              CSV
            </button>
          )}
        </div>
      </div>

      {/* High-visibility Pending Staging Strip */}
      {canEdit && pendingCount > 0 && (
        <div className="sync-pending-strip">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700 }}>
            <UploadCloud size={15} style={{ color: 'var(--primary)' }} />
            <span>
              미반영 Genesys 휴일 변경사항 <strong className="mono">{pendingCount}건</strong>이 로컬에 대기 중입니다.
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="studio-btn is-sm"
              style={{ color: 'var(--err-fg)', borderColor: 'var(--err-border)' }}
              disabled={discarding}
              onClick={handleDiscardAllGenesysPending}
              title="Genesys CME 반영 전 로컬 대기 변경점 전체 삭제"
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
              Genesys 반영
              <span className="sync-cta-badge mono">{pendingCount}</span>
            </button>
          </div>
        </div>
      )}

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {data && !data.telops_connected && !data.noop_mode && data.message ? (
          <div className="studio-card" style={{ padding: 24, display: 'flex', alignItems: 'center', gap: 14 }}>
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
              <Network size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 14 }}>TelOps(Genesys) 미연결</div>
              <div style={{ color: 'var(--muted)', marginTop: 4, fontSize: 12.5 }}>{data.message}</div>
            </div>
          </div>
        ) : null}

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
                {visibleProfiles.map((p) => {
                  const locked = !p.is_active;
                  return (
                  <th
                    key={p.id}
                    title={
                      locked
                        ? `${p.center_name} [비활성화됨]\n테이블 생성·휴일 등록·Genesys 반영 전체 중지${p.ivr_site_name ? `\nIVR 중복: ${p.ivr_site_name}` : ''}\n센터 관리에서 활성화할 수 있습니다.`
                        : `${p.center_name}\nStatTable: ${p.genesys_stat_table_name || '미지정'} (${p.table_exists_in_cme ? 'CME 존재' : '반영 시 생성'})\n기본 정책: ${p.default_holiday_policy === 'ALWAYS_OPEN' ? '연중무휴' : '휴무형'}${p.ivr_site_name ? `\nIVR 중복: ${p.ivr_site_name}` : ''}`
                    }
                    style={{
                      textAlign: 'center',
                      minWidth: 94,
                      opacity: locked ? 0.52 : 1,
                      background: locked ? 'var(--surface-alt)' : undefined,
                    }}
                  >
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        maxWidth: 88,
                      }}
                    >
                      {locked ? (
                        <Lock size={10} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                      ) : (
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            flexShrink: 0,
                            background: p.table_exists_in_cme ? 'var(--ok-fg)' : 'var(--muted)',
                            opacity: p.table_exists_in_cme ? 1 : 0.4,
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontWeight: 700,
                          fontSize: 11,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          textDecoration: locked ? 'line-through' : undefined,
                        }}
                      >
                        {p.center_name}
                      </span>
                    </div>
                    {(() => {
                      const subLabel = locked
                        ? p.ivr_overlap
                          ? '비활성·IVR'
                          : '비활성'
                        : p.default_holiday_policy === 'ALWAYS_OPEN'
                        ? '연중무휴'
                        : p.table_exists_in_cme
                        ? 'CME'
                        : '';
                      if (!subLabel) return null;
                      return (
                        <div
                          className="mono"
                          style={{
                            fontWeight: 500,
                            fontSize: 9.5,
                            color: locked
                              ? 'var(--muted)'
                              : p.default_holiday_policy === 'ALWAYS_OPEN'
                              ? 'var(--warn-fg)'
                              : 'var(--muted)',
                            maxWidth: 88,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            margin: '1px auto 0',
                          }}
                        >
                          {subLabel}
                        </div>
                      );
                    })()}
                  </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={visibleProfiles.length + 2} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                    <CalendarDays size={16} style={{ display: 'inline', marginRight: 6 }} />
                    {loading ? 'Genesys CME 조회 중...' : '등록된 Genesys 휴일이 없습니다. 우측 상단 [일괄 등록]으로 추가하세요.'}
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
                    {visibleProfiles.map((p) => {
                      const cell = row.cells[String(p.id)];
                      const locked = !p.is_active;
                      return (
                        <td
                          key={p.id}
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
                                profileId: p.id,
                                centerName: p.center_name,
                                statTableName: p.genesys_stat_table_name || '',
                                date: row.date,
                                formattedDate: row.formatted_date,
                                exists: Boolean(cell),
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
                                ? `${p.center_name} · 비활성화 상태 (편집·반영 불가)`
                                : cell
                                ? `${p.center_name} (${p.genesys_stat_table_name || '-'})\n${cell.desc || '휴일'}${cell.is_local ? ' [로컬 대기]' : ' [CME 등록]'}`
                                : `${p.center_name} · 휴일 추가`
                            }
                          >
                            {cell ? (
                              <span
                                className={`pill ${locked ? 'pill-muted' : 'pill-ok'}`}
                                style={{
                                  fontSize: 10.5,
                                  outline: !locked && cell.is_local ? '1.5px solid var(--primary)' : undefined,
                                }}
                              >
                                {locked ? '중지' : cell.is_local ? '대기' : '등록'}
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
      </div>

      {/* Individual Cell Edit Modal */}
      {cellModal && (
        <div className="modal-backdrop" onClick={() => !saving && setCellModal(null)}>
          <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <CalendarDays size={16} style={{ color: 'var(--primary)' }} />
                Genesys 휴일 편집 · <span className="mono">{cellModal.formattedDate}</span>
              </div>
              <button type="button" className="studio-btn is-icon" disabled={saving} onClick={() => !saving && setCellModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 800 }}>{cellModal.centerName}</div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  StatTable: {cellModal.statTableName || '미지정'}
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  휴일명 / 설명
                </label>
                <input
                  type="text"
                  autoFocus
                  className="studio-input"
                  style={{ width: '100%' }}
                  placeholder="예: 성탄절, 추석연휴"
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

      {/* Bulk Holiday Create Modal (Policy Preset + Exception Toggle) */}
      {bulkModal && (() => {
        const effEnd = bulkModal.endDate || bulkModal.date;
        const daySpan = calcDaySpan(bulkModal.date, effEnd);
        const rangeInvalid = daySpan < 1 || daySpan > 62;
        return (
          <div className="modal-backdrop" onClick={() => !saving && setBulkModal(null)}>
            <form className="modal-card" style={{ maxWidth: 620, width: '92vw' }} onSubmit={handleSaveBulk} onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                  <Sparkles size={16} style={{ color: 'var(--primary)' }} />
                  Genesys 휴일 일괄 등록 (정책 프리셋)
                </div>
                <button type="button" className="studio-btn is-icon" disabled={saving} onClick={() => setBulkModal(null)}>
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

                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    휴일명 / 설명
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

                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                    <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                      적용 센터 ({bulkModal.selectedProfileIds.length} / 활성 {activeProfiles.length}
                      {disabledCount > 0 ? ` · 비활성 ${disabledCount} 제외` : ''})
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 24, width: 130, fontSize: 11 }}
                        placeholder="센터 검색"
                        value={bulkFilter}
                        onChange={(e) => setBulkFilter(e.target.value)}
                      />
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 24, fontSize: 10.5 }}
                        onClick={() =>
                          setBulkModal({
                            ...bulkModal,
                            selectedProfileIds: activeProfiles
                              .filter((p) => p.default_holiday_policy !== 'ALWAYS_OPEN')
                              .map((p) => p.id),
                          })
                        }
                        title="휴무형 센터만 자동 체크, 연중무휴 센터는 해제"
                      >
                        기본 정책
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 24, fontSize: 10.5 }}
                        onClick={() =>
                          setBulkModal({ ...bulkModal, selectedProfileIds: activeProfiles.map((p) => p.id) })
                        }
                      >
                        전체 선택
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 24, fontSize: 10.5 }}
                        onClick={() => setBulkModal({ ...bulkModal, selectedProfileIds: [] })}
                      >
                        전체 해제
                      </button>
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))',
                      gap: 5,
                      maxHeight: 220,
                      overflowY: 'auto',
                      padding: 9,
                      borderRadius: 9,
                      background: 'var(--surface-alt)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {bulkFilteredProfiles.map((p) => {
                      const locked = !p.is_active;
                      const checked = !locked && bulkModal.selectedProfileIds.includes(p.id);
                      const isAlwaysOpen = p.default_holiday_policy === 'ALWAYS_OPEN';
                      return (
                        <label
                          key={p.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 11.5,
                            cursor: locked ? 'not-allowed' : 'pointer',
                            opacity: locked ? 0.5 : 1,
                            overflow: 'hidden',
                            padding: '2px 4px',
                            borderRadius: 5,
                            background: checked ? 'color-mix(in srgb, var(--primary) 10%, transparent)' : 'transparent',
                          }}
                          title={
                            locked
                              ? `${p.center_name} · 비활성화됨 (일괄 등록 제외)`
                              : `${p.center_name} (${p.genesys_stat_table_name || '-'}) · ${isAlwaysOpen ? '기본 연중무휴' : '기본 휴무형'}`
                          }
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={locked}
                            onChange={(e) => {
                              if (locked) return;
                              const next = e.target.checked
                                ? [...bulkModal.selectedProfileIds, p.id]
                                : bulkModal.selectedProfileIds.filter((id) => id !== p.id);
                              setBulkModal({ ...bulkModal, selectedProfileIds: next });
                            }}
                          />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                              textDecoration: locked ? 'line-through' : undefined,
                            }}
                          >
                            {p.center_name}
                          </span>
                          {locked ? (
                            <span style={{ fontSize: 9.5, color: 'var(--muted)', flexShrink: 0 }}>비활성</span>
                          ) : isAlwaysOpen ? (
                            <span style={{ fontSize: 9.5, color: 'var(--warn-fg)', flexShrink: 0 }}>무휴</span>
                          ) : null}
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
                  disabled={saving || rangeInvalid || bulkModal.selectedProfileIds.length === 0}
                >
                  <Sparkles size={13} />
                  {saving
                    ? '등록 중...'
                    : daySpan > 1
                    ? `${daySpan}일 · ${bulkModal.selectedProfileIds.length}개 센터 스테이징`
                    : `${bulkModal.selectedProfileIds.length}개 센터 스테이징`}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Center Profile Manager Modal */}
      <CenterProfileModal
        open={profileModalOpen}
        canEdit={canEdit}
        onClose={() => setProfileModalOpen(false)}
        onChanged={() => load(year)}
      />

      {/* 2-Stage Genesys CME Sync Modal */}
      <GenesysHolidaySyncModal
        open={syncModalOpen}
        year={year}
        onClose={() => setSyncModalOpen(false)}
        onSynced={() => load(year, true)}
      />

      {/* Raw CfgStatDay Master Manager Modal */}
      <StatDayManagerModal
        open={statDayModalOpen}
        isAdmin={isAdmin}
        initialYear={year}
        onClose={() => setStatDayModalOpen(false)}
        onChanged={() => load(year, true)}
      />

      {/* Past CfgStatDay Cleanup Config & Manual Execute Modal */}
      <GenesysCleanupModal
        open={cleanupModalOpen}
        isAdmin={isAdmin}
        onClose={() => setCleanupModalOpen(false)}
        onCleaned={() => load(year, true)}
      />
    </>
  );
};
