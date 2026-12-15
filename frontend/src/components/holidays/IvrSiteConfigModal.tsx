import React, { useMemo, useState } from 'react';
import { Building2, Search, X } from 'lucide-react';
import { api } from '../../api/client';
import { HolidayMatrixSite } from '../../types/studio';
import { useToast } from '../Toast';

interface IvrSiteConfigModalProps {
  open: boolean;
  canEdit: boolean;
  sites: HolidayMatrixSite[];
  onClose: () => void;
  onChanged?: () => void;
}

type FilterKind = 'all' | 'active' | 'inactive';

export const IvrSiteConfigModal: React.FC<IvrSiteConfigModalProps> = ({
  open,
  canEdit,
  sites,
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [filterKind, setFilterKind] = useState<FilterKind>('all');
  const [busySite, setBusySite] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sites.filter((s) => {
      const active = s.is_active !== false;
      if (filterKind === 'active' && !active) return false;
      if (filterKind === 'inactive' && active) return false;
      if (!q) return true;
      return s.site_name.toLowerCase().includes(q) || String(s.site_code).includes(q);
    });
  }, [sites, search, filterKind]);

  if (!open) return null;

  const activeCount = sites.filter((s) => s.is_active !== false).length;
  const disabledCount = sites.length - activeCount;

  const handleToggleActive = async (s: HolidayMatrixSite) => {
    if (!canEdit) return;
    const nextActive = s.is_active === false;
    setBusySite(s.site_code);
    try {
      const res = await api.updateIvrSiteHolidayConfig(s.site_code, { is_active: nextActive });
      toast.push(
        'ok',
        nextActive
          ? `${s.site_name} 활성화됨 (휴일 등록·Oracle 반영 허용)`
          : `${s.site_name} 비활성화됨 (목록 숨김 · 휴일 기능 전체 중지${res.cleared_pending_count > 0 ? ` · 대기 ${res.cleared_pending_count}건 정리` : ''})`
      );
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '사이트 활성 상태 변경 실패');
    } finally {
      setBusySite(null);
    }
  };

  const handleTogglePolicy = async (s: HolidayMatrixSite) => {
    if (!canEdit || s.is_active === false) return;
    const nextPol = s.default_holiday_policy === 'ALWAYS_OPEN' ? 'HOLIDAY_OFF' : 'ALWAYS_OPEN';
    setBusySite(s.site_code);
    try {
      await api.updateIvrSiteHolidayConfig(s.site_code, { default_holiday_policy: nextPol });
      onChanged?.();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '기본 정책 변경 실패');
    } finally {
      setBusySite(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 640, width: '92vw', maxHeight: '84vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Building2 size={16} style={{ color: 'var(--primary)' }} />
            <span style={{ fontWeight: 800, fontSize: 14.5 }}>IVR 휴일 사이트 관리</span>
            <span className="pill pill-chip mono" style={{ fontSize: 11 }}>
              활성 {activeCount} · 비활성 {disabledCount}
            </span>
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, overflow: 'hidden', flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
              <input
                type="text"
                className="studio-input"
                style={{ width: 200, paddingLeft: 28 }}
                placeholder="사이트명 · 코드 검색"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="studio-select"
              style={{ width: 130 }}
              value={filterKind}
              onChange={(e) => setFilterKind(e.target.value as FilterKind)}
            >
              <option value="all">전체 보기</option>
              <option value="active">활성 사이트만</option>
              <option value="inactive">비활성만</option>
            </select>
          </div>

          <div className="studio-table-wrap" style={{ flex: 1, overflowY: 'auto' }}>
            <table className="studio-table">
              <thead>
                <tr>
                  <th style={{ width: 72, textAlign: 'center' }}>사용</th>
                  <th style={{ width: 70 }}>코드</th>
                  <th>사이트명</th>
                  <th style={{ width: 120, textAlign: 'center' }}>기본 정책</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: 24, color: 'var(--muted)' }}>
                      조건에 맞는 사이트가 없습니다.
                    </td>
                  </tr>
                ) : (
                  filtered.map((s) => {
                    const active = s.is_active !== false;
                    const busy = busySite === s.site_code;
                    const policy = s.default_holiday_policy || 'HOLIDAY_OFF';
                    return (
                      <tr key={s.site_code} style={{ opacity: active ? 1 : 0.6, background: active ? undefined : 'var(--surface-alt)' }}>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={active}
                            disabled={!canEdit || busy}
                            onClick={() => handleToggleActive(s)}
                            title={
                              active
                                ? '활성 — 클릭 시 목록 숨김 및 휴일 등록·Oracle 반영 비활성화'
                                : '비활성 — 클릭 시 다시 활성화'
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
                              background: active ? 'var(--primary)' : 'var(--border-strong, var(--border))',
                              transition: 'background 150ms ease',
                            }}
                          >
                            <span
                              style={{
                                position: 'absolute',
                                top: 2,
                                left: active ? 20 : 2,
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
                        <td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                          #{s.site_code}
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontWeight: 700, fontSize: 12.5 }}>{s.site_name}</span>
                            {!active && (
                              <span className="pill pill-muted" style={{ fontSize: 9.5 }}>
                                비활성
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {active ? (
                            <button
                              type="button"
                              disabled={!canEdit || busy}
                              onClick={() => handleTogglePolicy(s)}
                              style={{ background: 'none', border: 'none', padding: 0, cursor: canEdit ? 'pointer' : 'default' }}
                              title="클릭하여 일괄 등록 기본 체크 정책 전환"
                            >
                              <span className={`pill ${policy === 'HOLIDAY_OFF' ? 'pill-ok' : 'pill-warn'}`} style={{ fontSize: 10.5 }}>
                                {policy === 'HOLIDAY_OFF' ? '휴무형' : '연중무휴'}
                              </span>
                            </button>
                          ) : (
                            <span className="pill pill-muted" style={{ fontSize: 10 }}>
                              기능 중지
                            </span>
                          )}
                        </td>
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
            <strong>비활성</strong> 사이트는 조회 목록에서 숨겨지며 휴일 등록·편집·Oracle 반영이 중지됩니다.
          </span>
          <button type="button" className="studio-btn is-primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
