import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Database,
  Edit3,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { GenesysStatDayDetailDto, GenesysStatDayListResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface StatDayManagerModalProps {
  open: boolean;
  isAdmin: boolean;
  initialYear?: string;
  onClose: () => void;
  onChanged?: () => void;
}

function suggestStatDayName(dateIso: string, desc: string): string {
  const digits = (dateIso || '').replace(/[^0-9]/g, '');
  if (digits.length !== 8) return '';
  const cleaned = (desc || '')
    .trim()
    .replace(/[\s/\\:*?"<>|]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned ? `SD_${digits}_${cleaned}` : `SD_${digits}`;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function isTestTableName(name: string): boolean {
  const u = (name || '').trim().toUpperCase();
  return (
    u === 'ST_TEST' ||
    u === 'SD_TEST' ||
    u === 'HOLIDAY_TEST' ||
    u.startsWith('ST_TEST_') ||
    u.startsWith('SD_TEST_') ||
    u.startsWith('HOLIDAY_TEST_') ||
    u.startsWith('TEST_')
  );
}

function isTestDayName(name: string): boolean {
  const u = (name || '').trim().toUpperCase();
  return (
    u === 'TEST' ||
    u === 'SD_TEST' ||
    u === 'HOLIDAY_TEST' ||
    u.startsWith('TEST_') ||
    u.startsWith('SD_TEST_') ||
    u.startsWith('HOLIDAY_TEST_')
  );
}

function isAllowedInTestMode(item: GenesysStatDayDetailDto): boolean {
  if (item.linked_tables.length > 0) {
    return item.linked_tables.every((t) => isTestTableName(t));
  }
  return isTestDayName(item.name);
}

export const StatDayManagerModal: React.FC<StatDayManagerModalProps> = ({
  open,
  isAdmin,
  initialYear = 'all',
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const [year, setYear] = useState<string>(initialYear || 'all');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<GenesysStatDayListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Collapsible create form (Progressive Disclosure)
  const [createOpen, setCreateOpen] = useState(false);
  const [createDate, setCreateDate] = useState(todayIso());
  const [createDesc, setCreateDesc] = useState('');
  const [createName, setCreateName] = useState('');
  const [createNameTouched, setCreateNameTouched] = useState(false);
  const [createEnabled, setCreateEnabled] = useState(true);

  // Active edit target
  const [editTarget, setEditTarget] = useState<GenesysStatDayDetailDto | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editName, setEditName] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);

  // Active delete confirmation target
  const [deleteTarget, setDeleteTarget] = useState<GenesysStatDayDetailDto | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');

  const load = useCallback(
    async (targetYear: string) => {
      setLoading(true);
      try {
        const res = await api.genesysStatDays(targetYear);
        setData(res);
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : 'Stat Day 원본 목록 조회 실패');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!open) return;
    setYear(initialYear || 'all');
    setQuery('');
    setCreateOpen(false);
    setEditTarget(null);
    setDeleteTarget(null);
    setDeleteConfirm('');
    load(initialYear || 'all');
  }, [open, initialYear, load]);

  const handleYearChange = (nextYear: string) => {
    setYear(nextYear);
    load(nextYear);
  };

  const openCreateForm = () => {
    setEditTarget(null);
    setDeleteTarget(null);
    setDeleteConfirm('');
    const baseDate = year !== 'all' ? `${year}-01-01` : todayIso();
    setCreateDate(baseDate);
    setCreateDesc('');
    setCreateName(suggestStatDayName(baseDate, ''));
    setCreateNameTouched(false);
    setCreateEnabled(true);
    setCreateOpen(true);
  };

  const updateCreateDate = (val: string) => {
    setCreateDate(val);
    if (!createNameTouched) {
      setCreateName(suggestStatDayName(val, createDesc));
    }
  };

  const updateCreateDesc = (val: string) => {
    setCreateDesc(val);
    if (!createNameTouched) {
      setCreateName(suggestStatDayName(createDate, val));
    }
  };

  const openEditPanel = (item: GenesysStatDayDetailDto) => {
    setCreateOpen(false);
    setDeleteTarget(null);
    setDeleteConfirm('');
    setEditTarget(item);
    setEditDate(item.formatted_date || '');
    setEditDesc(item.desc || '');
    setEditName(item.name || '');
    setEditEnabled(Boolean(item.enabled));
  };

  const openDeletePanel = (item: GenesysStatDayDetailDto) => {
    setCreateOpen(false);
    setEditTarget(null);
    setDeleteTarget(item);
    setDeleteConfirm('');
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createDate.trim()) {
      toast.push('warn', '일자를 선택하세요.');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createGenesysStatDay({
        date: createDate,
        desc: createDesc.trim(),
        name: createName.trim(),
        enabled: createEnabled,
      });
      toast.push('ok', `Stat Day 원본 생성 완료: ${created.name} (DBID ${created.dbid})`);
      setCreateOpen(false);
      await load(year);
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Stat Day 원본 생성 실패');
    } finally {
      setBusy(false);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    if (!editName.trim()) {
      toast.push('warn', 'Stat Day 원본 이름을 입력하세요.');
      return;
    }
    setBusy(true);
    try {
      const updated = await api.updateGenesysStatDay(editTarget.dbid, {
        date: editDate || undefined,
        desc: editDesc.trim(),
        name: editName.trim(),
        enabled: editEnabled,
      });
      toast.push('ok', `Stat Day 원본 수정 완료: ${updated.name}`);
      setEditTarget(null);
      await load(year);
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Stat Day 원본 수정 실패');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteExecute = async () => {
    if (!deleteTarget || deleteConfirm.trim() !== '원본삭제') return;
    setBusy(true);
    try {
      const res = await api.deleteGenesysStatDay(deleteTarget.dbid, deleteConfirm.trim());
      const detCount = res.detached_tables.length;
      toast.push(
        'ok',
        detCount > 0
          ? `Stat Day 원본 '${res.name}' 삭제 완료 (연결 StatTable ${detCount}개 숏컷 해제됨)`
          : `Stat Day 원본 '${res.name}' 삭제 완료`
      );
      setDeleteTarget(null);
      setDeleteConfirm('');
      await load(year);
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'Stat Day 원본 삭제 실패');
    } finally {
      setBusy(false);
    }
  };

  const years = useMemo(() => {
    const avail = data?.available_years || [];
    if (avail.length > 0) return avail;
    return [String(new Date().getFullYear())];
  }, [data]);

  const filteredItems = useMemo(() => {
    const items = data?.items || [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.formatted_date.includes(q) ||
        it.date.includes(q) ||
        (it.desc || '').toLowerCase().includes(q) ||
        String(it.dbid).includes(q) ||
        it.linked_tables.some((t) => t.toLowerCase().includes(q))
    );
  }, [data, query]);

  if (!open) return null;

  const isReadOnly = Boolean(data?.read_only);
  const isTestMode = Boolean(data?.test_mode);
  const canMutate = isAdmin && !isReadOnly && !data?.noop && Boolean(data?.connected);

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal-card"
        style={{ maxWidth: 880, width: '94vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Database size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>Stat Day 원본 관리</span>
            <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>
              총 {data?.total_count ?? 0}건
            </span>
            {isTestMode && (
              <span className="pill pill-warn" style={{ fontSize: 10.5 }}>
                테스트 모드 ON
              </span>
            )}
            {isReadOnly && (
              <span className="pill pill-err" style={{ fontSize: 10.5 }}>
                읽기 전용
              </span>
            )}
          </div>
          <button
            type="button"
            className="studio-btn is-icon"
            disabled={busy}
            onClick={onClose}
            aria-label="닫기"
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden' }}>
          {/* Compact Control Bar */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <select
                className="studio-select mono"
                style={{ height: 30, fontSize: 12 }}
                value={year}
                onChange={(e) => handleYearChange(e.target.value)}
                disabled={loading || busy}
              >
                <option value="all">전체 연도</option>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}년
                  </option>
                ))}
              </select>
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: 9, top: 9, color: 'var(--muted)' }} />
                <input
                  type="text"
                  className="studio-input"
                  style={{ width: 220, height: 30, paddingLeft: 28, fontSize: 12 }}
                  placeholder="이름 · 일자 · 메모 · StatTable 검색"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="studio-btn is-sm"
                disabled={loading || busy}
                onClick={() => load(year)}
                title="CME 원본 다시 불러오기"
              >
                <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                새로고침
              </button>
            </div>

            {isAdmin && (
              <button
                type="button"
                className={`studio-btn is-sm ${createOpen ? '' : 'is-primary'}`}
                disabled={!canMutate || busy}
                onClick={() => (createOpen ? setCreateOpen(false) : openCreateForm())}
                title={canMutate ? 'CME Statistical Days 폴더에 Stat Day 원본 직접 추가' : '읽기 전용이거나 CME 미연결 상태입니다'}
              >
                <Plus size={13} />
                {createOpen ? '생성 폼 닫기' : 'Stat Day 추가'}
              </button>
            )}
          </div>

          {/* Collapsible Create Form */}
          {createOpen && (
            <form
              onSubmit={handleCreateSubmit}
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--surface-alt)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 800, fontSize: 12.5 }}>새 Stat Day 원본 생성</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={createEnabled}
                    onChange={(e) => setCreateEnabled(e.target.checked)}
                    disabled={busy}
                  />
                  활성 (CFGEnabled)
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr 1.2fr', gap: 8 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    일자
                  </label>
                  <input
                    type="date"
                    className="studio-input mono"
                    style={{ width: '100%' }}
                    value={createDate}
                    onChange={(e) => updateCreateDate(e.target.value)}
                    disabled={busy}
                    required
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    메모 (선택)
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="예: 성탄절, 추석연휴"
                    value={createDesc}
                    onChange={(e) => updateCreateDesc(e.target.value)}
                    disabled={busy}
                  />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                      Stat Day 원본 이름
                    </label>
                    {createNameTouched && (
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ padding: '1px 6px', height: 19, fontSize: 10 }}
                        onClick={() => {
                          setCreateName(suggestStatDayName(createDate, createDesc));
                          setCreateNameTouched(false);
                        }}
                      >
                        자동맞춤
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    className="studio-input mono"
                    style={{ width: '100%' }}
                    placeholder="SD_YYYYMMDD_메모"
                    value={createName}
                    onChange={(e) => {
                      setCreateName(e.target.value);
                      setCreateNameTouched(true);
                    }}
                    disabled={busy}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {isTestMode
                    ? '테스트 모드 ON: 이름이 TEST_ 또는 SD_TEST_로 시작하는 테스트용 Stat Day만 생성할 수 있습니다.'
                    : '메모 입력 시 SD_YYYYMMDD_메모 형식으로 자동 구성됩니다.'}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    disabled={busy}
                    onClick={() => setCreateOpen(false)}
                  >
                    취소
                  </button>
                  <button type="submit" className="studio-btn is-sm is-primary" disabled={busy}>
                    <Save size={12} />
                    {busy ? '생성 중...' : '원본 생성'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Active Edit Form */}
          {editTarget && (
            <form
              onSubmit={handleEditSubmit}
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--surface-alt)',
                border: '1px solid var(--primary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Edit3 size={13} style={{ color: 'var(--primary)' }} />
                  <span style={{ fontWeight: 800, fontSize: 12.5 }}>
                    Stat Day 원본 수정 <span className="mono" style={{ color: 'var(--muted)' }}>#{editTarget.dbid}</span>
                  </span>
                  {editTarget.linked_table_count > 0 && (
                    <span className="pill pill-info" style={{ fontSize: 10 }}>
                      연결 StatTable {editTarget.linked_table_count}개에 즉시 반영
                    </span>
                  )}
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editEnabled}
                    onChange={(e) => setEditEnabled(e.target.checked)}
                    disabled={busy}
                  />
                  활성 (CFGEnabled)
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr 1.3fr', gap: 8 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    일자
                  </label>
                  <input
                    type="date"
                    className="studio-input mono"
                    style={{ width: '100%' }}
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    disabled={busy}
                    required
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    메모
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="예: 성탄절"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    disabled={busy}
                  />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                      Stat Day 원본 이름
                    </label>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      style={{ padding: '1px 6px', height: 19, fontSize: 10 }}
                      disabled={busy}
                      onClick={() => {
                        const suggested = suggestStatDayName(editDate, editDesc);
                        if (suggested) setEditName(suggested);
                      }}
                      title="현재 일자·메모 기준으로 SD_YYYYMMDD_메모 형식으로 이름 맞추기"
                    >
                      <Sparkles size={10} />
                      SD_일자_메모 맞춤
                    </button>
                  </div>
                  <input
                    type="text"
                    className="studio-input mono"
                    style={{ width: '100%' }}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    disabled={busy}
                    required
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="studio-btn is-sm"
                  disabled={busy}
                  onClick={() => setEditTarget(null)}
                >
                  취소
                </button>
                <button type="submit" className="studio-btn is-sm is-primary" disabled={busy}>
                  <Save size={12} />
                  {busy ? '저장 중...' : '변경 저장'}
                </button>
              </div>
            </form>
          )}

          {/* Safe Permanent Delete Confirmation Panel */}
          {deleteTarget && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--err-bg)',
                border: '1px solid var(--err-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, color: 'var(--err-fg)', fontWeight: 800, fontSize: 12.5 }}>
                <AlertTriangle size={15} />
                <span>
                  Stat Day 원본 영구 삭제: <span className="mono">{deleteTarget.name}</span> ({deleteTarget.formatted_date}, DBID #{deleteTarget.dbid})
                </span>
              </div>
              {deleteTarget.linked_table_count > 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--text)' }}>
                  아래 연결된 StatTable <strong className="mono">{deleteTarget.linked_table_count}개</strong>에서 숏컷을 먼저 해제한 뒤 Stat Day 원본을 영구 삭제합니다:
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                    {deleteTarget.linked_tables.map((t) => (
                      <span key={t} className="pill pill-warn mono" style={{ fontSize: 10.5 }}>
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  현재 어떤 StatTable에도 연결되어 있지 않은 독립 Stat Day입니다.
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ flex: 1, maxWidth: 260 }}
                  placeholder="확인 입력: 원본삭제"
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="studio-btn is-sm"
                  disabled={busy}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteConfirm('');
                  }}
                >
                  취소
                </button>
                <button
                  type="button"
                  className="studio-btn is-sm"
                  style={{
                    background: 'var(--danger-bg)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger-fg)',
                    fontWeight: 700,
                  }}
                  disabled={busy || deleteConfirm.trim() !== '원본삭제'}
                  onClick={handleDeleteExecute}
                >
                  <Trash2 size={12} />
                  {busy ? '삭제 중...' : '원본 영구 삭제'}
                </button>
              </div>
            </div>
          )}

          {/* Error / Disconnected Notice */}
          {data && !data.connected && data.message && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--warn-bg)',
                border: '1px solid var(--warn-border)',
                color: 'var(--warn-fg)',
                fontSize: 12,
              }}
            >
              {data.message}
            </div>
          )}

          {/* Main Stat Day Table */}
          <div className="studio-table-wrap" style={{ flex: 1, minHeight: 220, maxHeight: '48vh', overflowY: 'auto' }}>
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ width: 108 }}>일자</th>
                  <th style={{ minWidth: 200 }}>Stat Day 원본 이름</th>
                  <th style={{ minWidth: 120 }}>메모</th>
                  <th style={{ width: 72 }}>상태</th>
                  <th style={{ minWidth: 190 }}>연결된 StatTable</th>
                  {isAdmin && <th style={{ width: 126, textAlign: 'right' }}>작업</th>}
                </tr>
              </thead>
              <tbody>
                {loading && filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 6 : 5} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)', fontSize: 12 }}>
                      <RefreshCw size={14} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
                      Genesys CME에서 Stat Day 원본 목록을 불러오는 중...
                    </td>
                  </tr>
                ) : filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 6 : 5} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)', fontSize: 12 }}>
                      표시할 CfgStatDay 원본이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((item) => {
                    const blockedByTestMode = isTestMode && !isAllowedInTestMode(item);
                    const rowDisabled = !canMutate || busy || blockedByTestMode;
                    const isEditingThis = editTarget?.dbid === item.dbid;
                    const isDeletingThis = deleteTarget?.dbid === item.dbid;
                    const previewTables = item.linked_tables.slice(0, 3);
                    const moreTables = item.linked_tables.length - previewTables.length;
                    return (
                      <tr
                        key={item.dbid}
                        style={{
                          background: isDeletingThis
                            ? 'var(--err-bg)'
                            : isEditingThis
                            ? 'var(--surface-alt)'
                            : undefined,
                        }}
                      >
                        <td className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                          {item.formatted_date || item.date || '-'}
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className="mono" style={{ fontSize: 12, fontWeight: 700 }}>
                              {item.name}
                            </span>
                            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                              #{item.dbid}
                            </span>
                          </div>
                        </td>
                        <td style={{ fontSize: 12, color: item.desc ? 'var(--text)' : 'var(--muted)' }}>
                          {item.desc || '-'}
                        </td>
                        <td>
                          <span className={`pill ${item.enabled ? 'pill-ok' : 'pill-muted'}`} style={{ fontSize: 10 }}>
                            {item.enabled ? '활성' : '비활성'}
                          </span>
                        </td>
                        <td>
                          {item.linked_tables.length > 0 ? (
                            <div
                              style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}
                              title={item.linked_tables.join(', ')}
                            >
                              {previewTables.map((tbl) => (
                                <span key={tbl} className="pill pill-chip mono" style={{ fontSize: 10 }}>
                                  {tbl}
                                </span>
                              ))}
                              {moreTables > 0 && (
                                <span className="pill pill-muted mono" style={{ fontSize: 10 }}>
                                  +{moreTables}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--muted)' }}>연결 없음</span>
                          )}
                        </td>
                        {isAdmin && (
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 4 }}>
                              <button
                                type="button"
                                className="studio-btn is-sm"
                                style={{ padding: '2px 7px', height: 24, fontSize: 11 }}
                                disabled={rowDisabled}
                                onClick={() => openEditPanel(item)}
                                title={
                                  blockedByTestMode
                                    ? '테스트 모드 ON 상태에서는 운영 Stat Day를 수정할 수 없습니다'
                                    : 'Stat Day 원본 이름·일자·메모·활성 상태 수정'
                                }
                              >
                                <Edit3 size={11} />
                                수정
                              </button>
                              <button
                                type="button"
                                className="studio-btn is-sm"
                                style={{
                                  padding: '2px 7px',
                                  height: 24,
                                  fontSize: 11,
                                  color: rowDisabled ? undefined : 'var(--err-fg)',
                                  borderColor: rowDisabled ? undefined : 'var(--err-border)',
                                }}
                                disabled={rowDisabled}
                                onClick={() => openDeletePanel(item)}
                                title={
                                  blockedByTestMode
                                    ? '테스트 모드 ON 상태에서는 운영 Stat Day를 삭제할 수 없습니다'
                                    : '연결된 StatTable 숏컷 해제 후 Stat Day 원본 영구 삭제'
                                }
                              >
                                <Trash2 size={11} />
                                삭제
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            원본 수정·삭제는 Genesys CME(Statistical Days)에 즉시 반영되며, 삭제 시 연결된 StatTable 숏컷이 함께 해제됩니다.
          </span>
          <button type="button" className="studio-btn" disabled={busy} onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
