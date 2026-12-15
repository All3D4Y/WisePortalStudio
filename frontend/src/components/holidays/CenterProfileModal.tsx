import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, Building2, Check, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import { CenterHolidayProfileDto, GenesysProfilesResponse } from '../../types/studio';
import { useToast } from '../Toast';

interface CenterProfileModalProps {
  open: boolean;
  canEdit: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

type FilterKind = 'all' | 'active' | 'inactive' | 'ivr' | 'cme' | 'ap';

export const CenterProfileModal: React.FC<CenterProfileModalProps> = ({
  open,
  canEdit,
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const [data, setData] = useState<GenesysProfilesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [syncingAp, setSyncingAp] = useState(false);
  const [bulkTogglingIvr, setBulkTogglingIvr] = useState(false);
  const [search, setSearch] = useState('');
  const [filterKind, setFilterKind] = useState<FilterKind>('all');

  // Inline table name edit drafts keyed by profile id
  const [tableDrafts, setTableDrafts] = useState<Record<number, string>>({});

  // Manual Add Center sub-form (Progressive Disclosure)
  const [addOpen, setAddOpen] = useState(false);
  const [newCenterName, setNewCenterName] = useState('');
  const [newTelOpsCode, setNewTelOpsCode] = useState('');
  const [newStatTable, setNewStatTable] = useState('');
  const [newPolicy, setNewPolicy] = useState<'HOLIDAY_OFF' | 'ALWAYS_OPEN'>('HOLIDAY_OFF');
  const [newLocation, setNewLocation] = useState('');
  const [newNote, setNewNote] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.genesysHolidayProfiles();
      setData(res);
      const nextDrafts: Record<number, string> = {};
      for (const p of res.profiles) {
        nextDrafts[p.id] = p.genesys_stat_table_name || '';
      }
      setTableDrafts(nextDrafts);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '센터 프로필 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    setAddOpen(false);
    setSearch('');
    setFilterKind('all');
    load();
  }, [open, load]);

  const filteredProfiles = useMemo(() => {
    const list = data?.profiles || [];
    const q = search.trim().toLowerCase();
    return list.filter((p) => {
      if (filterKind === 'active' && !p.is_active) return false;
      if (filterKind === 'inactive' && p.is_active) return false;
      if (filterKind === 'ivr' && !p.ivr_overlap) return false;
      if (filterKind === 'cme' && !p.table_exists_in_cme) return false;
      if (filterKind === 'ap' && !p.has_ap) return false;
      if (!q) return true;
      return (
        p.center_name.toLowerCase().includes(q) ||
        (p.genesys_stat_table_name || '').toLowerCase().includes(q) ||
        (p.location || '').toLowerCase().includes(q) ||
        (p.ivr_site_name || '').toLowerCase().includes(q)
      );
    });
  }, [data, search, filterKind]);

  const activeIvrOverlapCount = useMemo(
    () => (data?.profiles || []).filter((p) => p.ivr_overlap && p.is_active).length,
    [data]
  );
  const totalIvrOverlapCount = useMemo(
    () => (data?.profiles || []).filter((p) => p.ivr_overlap).length,
    [data]
  );

  // TelOps centers not yet added to profiles (for quick manual selection)
  const unaddedTelOpsCenters = useMemo(() => {
    if (!data) return [];
    const existingCodes = new Set(
      data.profiles.map((p) => (p.telops_center_code || p.center_name).trim().toLowerCase())
    );
    return data.telops_centers.filter(
      (c) => !existingCodes.has(c.center_code.trim().toLowerCase()) && !existingCodes.has(c.center_name.trim().toLowerCase())
    );
  }, [data]);

  if (!open) return null;

  const handleToggleActive = async (p: CenterHolidayProfileDto) => {
    if (!canEdit) return;
    const nextActive = !p.is_active;
    setBusyId(p.id);
    try {
      await api.updateGenesysProfile(p.id, { is_active: nextActive });
      toast.push(
        'ok',
        nextActive
          ? `${p.center_name} 활성화됨 (Genesys 테이블 생성·휴일 반영 허용)`
          : `${p.center_name} 비활성화됨 (Genesys 기능 전체 중지)`
      );
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '활성 상태 변경 실패');
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkDisableIvrOverlap = async () => {
    if (!canEdit || activeIvrOverlapCount === 0) return;
    if (
      !window.confirm(
        `IVR과 중복된 활성 센터 ${activeIvrOverlapCount}개를 일괄 비활성화할까요?\n목록에서 삭제되지 않으며, 테이블 생성·휴일 등록·Genesys 반영이 모두 중지됩니다.`
      )
    ) {
      return;
    }
    setBulkTogglingIvr(true);
    try {
      const res = await api.bulkToggleGenesysProfilesActive({ target: 'ivr_overlap', is_active: false });
      toast.push(
        'ok',
        `IVR 중복 센터 ${res.updated_count}개 비활성화 완료${res.cleared_pending_count > 0 ? ` (미반영 대기 ${res.cleared_pending_count}건 정리)` : ''}`
      );
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'IVR 중복 일괄 비활성화 실패');
    } finally {
      setBulkTogglingIvr(false);
    }
  };

  const handleTogglePolicy = async (p: CenterHolidayProfileDto) => {
    if (!canEdit) return;
    const next = p.default_holiday_policy === 'HOLIDAY_OFF' ? 'ALWAYS_OPEN' : 'HOLIDAY_OFF';
    setBusyId(p.id);
    try {
      await api.updateGenesysProfile(p.id, { default_holiday_policy: next });
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '기본 정책 변경 실패');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveStatTable = async (p: CenterHolidayProfileDto) => {
    if (!canEdit) return;
    const val = (tableDrafts[p.id] ?? '').trim();
    if (val === (p.genesys_stat_table_name || '')) return;
    setBusyId(p.id);
    try {
      await api.updateGenesysProfile(p.id, { genesys_stat_table_name: val });
      toast.push('ok', `${p.center_name} StatTable 저장 완료`);
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'StatTable 저장 실패');
      setTableDrafts((prev) => ({ ...prev, [p.id]: p.genesys_stat_table_name || '' }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (p: CenterHolidayProfileDto) => {
    if (!canEdit) return;
    if (!window.confirm(`'${p.center_name}' 센터 프로필을 목록에서 삭제할까요? (CME 테이블은 삭제되지 않습니다)`)) return;
    setBusyId(p.id);
    try {
      await api.deleteGenesysProfile(p.id);
      toast.push('ok', `${p.center_name} 프로필 삭제됨`);
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '프로필 삭제 실패');
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncAp = async () => {
    setSyncingAp(true);
    try {
      const res = await api.syncTelOpsApProfiles();
      toast.push('ok', `Config 센터 동기화 완료 (신규 ${res.added}개 추가 · 기존 ${res.skipped}개 유지)`);
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'TelOps AP 센터 동기화 실패');
    } finally {
      setSyncingAp(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cname = newCenterName.trim();
    if (!cname) {
      toast.push('warn', '센터명을 입력하세요.');
      return;
    }
    setCreating(true);
    try {
      await api.createGenesysProfile({
        center_name: cname,
        telops_center_code: newTelOpsCode.trim() || null,
        genesys_stat_table_name: newStatTable.trim() || `SD_${cname.replace(/\s+/g, '_')}`,
        default_holiday_policy: newPolicy,
        location: newLocation.trim(),
        note: newNote.trim(),
        is_active: true,
      });
      toast.push('ok', `${cname} 센터 추가 완료`);
      setNewCenterName('');
      setNewTelOpsCode('');
      setNewStatTable('');
      setNewPolicy('HOLIDAY_OFF');
      setNewLocation('');
      setNewNote('');
      setAddOpen(false);
      await load();
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '센터 추가 실패');
    } finally {
      setCreating(false);
    }
  };

  const handlePickTelOpsCenter = (code: string) => {
    if (!code) {
      setNewTelOpsCode('');
      return;
    }
    const found = unaddedTelOpsCenters.find((c) => c.center_code === code);
    if (!found) return;
    setNewTelOpsCode(found.center_code);
    setNewCenterName(found.center_name);
    setNewStatTable(`SD_${found.center_name.replace(/\s+/g, '_')}`);
    setNewLocation(found.location || '');
  };

  return (
    <div className="modal-backdrop" onClick={() => onClose()}>
      <div
        className="modal-card"
        style={{ maxWidth: 880, width: '94vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Building2 size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>Genesys 휴일 센터 관리</span>
            {data && (
              <span className="pill pill-chip mono" style={{ fontSize: 11 }}>
                활성 {data.profiles.filter((p) => p.is_active).length} · 비활성 {data.profiles.filter((p) => !p.is_active).length}
                {totalIvrOverlapCount > 0 ? ` · IVR중복 ${totalIvrOverlapCount}` : ''}
              </span>
            )}
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, overflow: 'hidden', flex: 1 }}>
          {/* Controls Row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                <input
                  type="text"
                  className="studio-input"
                  style={{ width: 200, paddingLeft: 28 }}
                  placeholder="센터명 · StatTable 검색"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <select
                className="studio-select"
                value={filterKind}
                onChange={(e) => setFilterKind(e.target.value as FilterKind)}
                style={{ width: 136 }}
              >
                <option value="all">전체 보기</option>
                <option value="active">활성 센터만</option>
                <option value="inactive">비활성만</option>
                <option value="ivr">IVR 중복 ({totalIvrOverlapCount})</option>
                <option value="ap">상담AP 등록</option>
                <option value="cme">CME 테이블 있음</option>
              </select>
            </div>

            {canEdit && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {activeIvrOverlapCount > 0 && (
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{ borderColor: 'var(--warn-border)', color: 'var(--warn-fg)', background: 'var(--warn-bg)' }}
                    onClick={handleBulkDisableIvrOverlap}
                    disabled={bulkTogglingIvr}
                    title="WISE IVR과 겹치는 센터를 목록에 남겨둔 채 Genesys 기능 전체를 일괄 비활성화"
                  >
                    <Ban size={12} />
                    IVR 중복 일괄 비활성화 ({activeIvrOverlapCount})
                  </button>
                )}
                <button
                  type="button"
                  className="studio-btn is-sm"
                  onClick={handleSyncAp}
                  disabled={syncingAp || !data?.telops_connected}
                  title="TelOps Config 마스터에서 새로 등록된 센터만 동기화 (기존 설정 유지)"
                >
                  <RefreshCw size={12} className={syncingAp ? 'animate-spin' : ''} />
                  Config 센터 동기화
                </button>
                <button
                  type="button"
                  className="studio-btn is-sm is-primary"
                  onClick={() => setAddOpen((v) => !v)}
                >
                  <Plus size={13} />
                  센터 수동 추가
                </button>
              </div>
            )}
          </div>

          {/* Collapsible Manual Add Form */}
          {canEdit && addOpen && (
            <form
              onSubmit={handleCreate}
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--surface-alt)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    TelOps 미등록 센터 선택 (선택)
                  </label>
                  <select
                    className="studio-select"
                    style={{ width: '100%' }}
                    value={newTelOpsCode}
                    onChange={(e) => handlePickTelOpsCenter(e.target.value)}
                  >
                    <option value="">직접 입력</option>
                    {unaddedTelOpsCenters.map((c) => (
                      <option key={c.center_code} value={c.center_code}>
                        {c.center_name} {c.has_ap ? '(AP)' : ''} {c.location ? `· ${c.location}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    센터 표시명 *
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="예: 스타벅스"
                    value={newCenterName}
                    onChange={(e) => {
                      const next = e.target.value;
                      setNewCenterName(next);
                      if (!newStatTable || newStatTable.startsWith('SD_') || newStatTable.startsWith('HOLIDAY_')) {
                        setNewStatTable(next.trim() ? `SD_${next.trim().replace(/\s+/g, '_')}` : '');
                      }
                    }}
                    required
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    CME CfgStatTable 이름
                  </label>
                  <input
                    type="text"
                    list="cme-stat-table-datalist"
                    className="studio-input mono"
                    style={{ width: '100%' }}
                    placeholder="SD_센터명"
                    value={newStatTable}
                    onChange={(e) => setNewStatTable(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '170px 140px 1fr auto', gap: 8, alignItems: 'end' }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    기본 휴일 정책
                  </label>
                  <select
                    className="studio-select"
                    style={{ width: '100%' }}
                    value={newPolicy}
                    onChange={(e) => setNewPolicy(e.target.value as 'HOLIDAY_OFF' | 'ALWAYS_OPEN')}
                  >
                    <option value="HOLIDAY_OFF">기본 휴무형 (체크)</option>
                    <option value="ALWAYS_OPEN">연중무휴형 (해제)</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    위치 (선택)
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="예: 24층"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 3 }}>
                    메모 (선택)
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    placeholder="비고"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="studio-btn is-sm" onClick={() => setAddOpen(false)}>
                    취소
                  </button>
                  <button type="submit" className="studio-btn is-sm is-primary" disabled={creating}>
                    <Check size={13} />
                    {creating ? '추가 중...' : '추가'}
                  </button>
                </div>
              </div>
            </form>
          )}

          <datalist id="cme-stat-table-datalist">
            {(data?.live_stat_tables || []).map((t) => (
              <option key={t.dbid || t.name} value={t.name} />
            ))}
          </datalist>

          {/* Profiles Table */}
          <div className="studio-table-wrap" style={{ flex: 1, overflowY: 'auto' }}>
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ width: 72, textAlign: 'center' }}>사용</th>
                  <th>센터명</th>
                  <th style={{ width: 126 }}>구분</th>
                  <th style={{ width: 220 }}>CME CfgStatTable</th>
                  <th style={{ width: 112, textAlign: 'center' }}>기본 정책</th>
                  {canEdit && <th style={{ width: 48, textAlign: 'center' }}>삭제</th>}
                </tr>
              </thead>
              <tbody>
                {loading && !data ? (
                  <tr>
                    <td colSpan={canEdit ? 6 : 5} style={{ textAlign: 'center', padding: 24, color: 'var(--muted)' }}>
                      불러오는 중...
                    </td>
                  </tr>
                ) : filteredProfiles.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 6 : 5} style={{ textAlign: 'center', padding: 24, color: 'var(--muted)' }}>
                      조건에 맞는 센터 프로필이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredProfiles.map((p) => {
                    const draftVal = tableDrafts[p.id] ?? (p.genesys_stat_table_name || '');
                    const tblDirty = draftVal.trim() !== (p.genesys_stat_table_name || '');
                    const busy = busyId === p.id;
                    return (
                      <tr key={p.id} style={{ opacity: p.is_active ? 1 : 0.62, background: p.is_active ? undefined : 'var(--surface-alt)' }}>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={p.is_active}
                            disabled={!canEdit || busy}
                            onClick={() => handleToggleActive(p)}
                            title={
                              p.is_active
                                ? '활성 — 클릭 시 Genesys 기능 전체(테이블 생성·휴일 등록·반영) 비활성화'
                                : '비활성 — 클릭 시 Genesys 기능 다시 활성화'
                            }
                            style={{
                              position: 'relative',
                              width: 38,
                              height: 20,
                              borderRadius: 999,
                              border: 'none',
                              padding: 0,
                              verticalAlign: 'middle',
                              cursor: canEdit && !busy ? 'pointer' : 'not-allowed',
                              background: p.is_active ? 'var(--primary)' : 'var(--border-strong, var(--border))',
                              transition: 'background 150ms ease',
                            }}
                          >
                            <span
                              style={{
                                position: 'absolute',
                                top: 2,
                                left: p.is_active ? 20 : 2,
                                width: 16,
                                height: 16,
                                borderRadius: '50%',
                                background: '#ffffff',
                                boxShadow: '0 1px 2px rgba(15,23,42,0.28)',
                                transition: 'left 150ms ease',
                              }}
                            />
                          </button>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 700, fontSize: 12.5 }}>{p.center_name}</span>
                            {!p.is_active && (
                              <span className="pill pill-muted" style={{ fontSize: 9.5 }}>
                                비활성
                              </span>
                            )}
                          </div>
                          {(p.location || p.ivr_site_name || p.note) && (
                            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                              {[
                                p.location,
                                p.ivr_site_name ? `IVR: ${p.ivr_site_name}` : '',
                                p.note,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {p.ivr_overlap && (
                              <span
                                className="pill pill-warn"
                                style={{ fontSize: 10 }}
                                title={`WISE IVR 중복 (#${p.ivr_site_code} ${p.ivr_site_name})`}
                              >
                                IVR중복
                              </span>
                            )}
                            {p.has_ap && (
                              <span className="pill pill-info" style={{ fontSize: 10 }}>
                                AP
                              </span>
                            )}
                            {p.table_exists_in_cme ? (
                              <span className="pill pill-ok" style={{ fontSize: 10 }} title={`DBID #${p.stat_table_dbid}`}>
                                CME
                              </span>
                            ) : (
                              <span className="pill pill-muted" style={{ fontSize: 10 }} title="활성 상태에서 반영 시 자동 생성됨">
                                미생성
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="text"
                              list="cme-stat-table-datalist"
                              className="studio-input mono"
                              style={{ height: 28, fontSize: 11.5, flex: 1, minWidth: 0 }}
                              value={draftVal}
                              disabled={!canEdit || busy || !p.is_active}
                              onChange={(e) => setTableDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                              onBlur={() => tblDirty && handleSaveStatTable(p)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing && tblDirty) {
                                  e.preventDefault();
                                  handleSaveStatTable(p);
                                }
                              }}
                            />
                            {tblDirty && p.is_active && (
                              <button
                                type="button"
                                className="studio-btn is-sm is-primary"
                                style={{ height: 28, padding: '0 7px' }}
                                disabled={busy}
                                onClick={() => handleSaveStatTable(p)}
                                title="StatTable 이름 저장"
                              >
                                <Check size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {p.is_active ? (
                            <button
                              type="button"
                              disabled={!canEdit || busy}
                              onClick={() => handleTogglePolicy(p)}
                              style={{ background: 'none', border: 'none', padding: 0, cursor: canEdit ? 'pointer' : 'default' }}
                              title="클릭하여 기본 휴일 정책 전환 (일괄 등록 기본 체크 여부)"
                            >
                              <span
                                className={`pill ${p.default_holiday_policy === 'HOLIDAY_OFF' ? 'pill-ok' : 'pill-warn'}`}
                                style={{ fontSize: 10.5 }}
                              >
                                {p.default_holiday_policy === 'HOLIDAY_OFF' ? '휴무형' : '연중무휴'}
                              </span>
                            </button>
                          ) : (
                            <span className="pill pill-muted" style={{ fontSize: 10 }} title="Genesys 연동 전체 중지">
                              기능 중지
                            </span>
                          )}
                        </td>
                        {canEdit && (
                          <td style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              className="studio-btn is-icon"
                              style={{ width: 26, height: 26, color: 'var(--err-fg)' }}
                              disabled={busy}
                              onClick={() => handleDelete(p)}
                              title="프로필 삭제"
                            >
                              <Trash2 size={13} />
                            </button>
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
            <strong>비활성</strong> 센터는 목록에 유지되지만 테이블 생성·휴일 등록·Genesys 반영이 모두 중지됩니다.
          </span>
          <button type="button" className="studio-btn is-primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
