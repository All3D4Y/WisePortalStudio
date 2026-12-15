import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  CalendarDays,
  ChevronRight,
  Database,
  KeyRound,
  LogOut,
  LucideIcon,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  ShieldCheck,
  Sun,
  Users,
  Volume2,
  Workflow,
  X,
} from 'lucide-react';
import brandIcon from '../assets/brand-icon.png';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { NavTabId, SystemStatusDto } from '../types/studio';
import { ActiveAudioTrack, AudioMiniPlayer } from './AudioMiniPlayer';
import { ThemeModal } from './ThemeModal';
import { useToast } from './Toast';
import { ScenariosPage } from '../pages/ScenariosPage';
import { VoicesPage } from '../pages/VoicesPage';
import { HolidaysPage } from '../pages/HolidaysPage';
import { MastersPage } from '../pages/MastersPage';
import { AnalyzerPage } from '../pages/AnalyzerPage';
import { AuditLogsPage } from '../pages/AuditLogsPage';
import { AdminUsersPage } from '../pages/AdminUsersPage';

interface NavItem {
  id: NavTabId;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: '시나리오 · 음성',
    items: [
      { id: 'scenarios', label: '시나리오', icon: Workflow },
      { id: 'voices', label: '멘트', icon: Volume2 },
      { id: 'analyzer', label: '스캔 · 골든 테스트', icon: BarChart3 },
    ],
  },
  {
    title: '휴일 · 마스터',
    items: [
      { id: 'holidays', label: '휴일', icon: CalendarDays },
      { id: 'masters', label: '마스터 조회', icon: Database },
    ],
  },
  {
    title: '운영 · 보안',
    items: [
      { id: 'audit', label: '감사 로그', icon: ScrollText },
      { id: 'users', label: '계정 관리', icon: Users, adminOnly: true },
    ],
  },
];

export const StudioShell: React.FC = () => {
  const { user, logout } = useAuth();
  const { isDark, toggleLightDark } = useTheme();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<NavTabId>('scenarios');
  const [visitedTabs, setVisitedTabs] = useState<Partial<Record<NavTabId, boolean>>>({ scenarios: true });
  const [tabResetKeys, setTabResetKeys] = useState<Partial<Record<NavTabId, number>>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [changingPw, setChangingPw] = useState(false);
  const scenariosDirtyRef = useRef(false);

  const [status, setStatus] = useState<SystemStatusDto | null>(null);
  const [togglingTestMode, setTogglingTestMode] = useState(false);
  const [audioTrack, setAudioTrack] = useState<ActiveAudioTrack | null>(null);
  const playNonceRef = useRef(0);
  const [jumpTarget, setJumpTarget] = useState<{
    siteCode: number;
    scenarioCode: number;
    nodeKey?: string | null;
  } | null>(null);

  const refreshStatus = () => {
    api
      .systemStatus()
      .then(setStatus)
      .catch(() => {});
  };

  useEffect(() => {
    refreshStatus();
  }, []);

  // Global Escape key handler: closes the topmost visible modal (.modal-backdrop) or account popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      // Let active variable picker/autocomplete popovers or self-managed numeric inputs consume Escape first
      if (document.querySelector('[data-var-picker-portal="true"]')) return;
      if ((e.target as HTMLElement | null)?.dataset?.escSelf === 'true') return;
      const backdrops = Array.from(document.querySelectorAll<HTMLElement>('.modal-backdrop')).filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (backdrops.length > 0) {
        let top = backdrops[backdrops.length - 1];
        let topZ = Number.parseInt(window.getComputedStyle(top).zIndex || '0', 10) || 0;
        for (const el of backdrops) {
          const z = Number.parseInt(window.getComputedStyle(el).zIndex || '0', 10) || 0;
          if (z >= topZ) {
            top = el;
            topZ = z;
          }
        }
        if (top.dataset.escManaged === 'self') return;
        e.preventDefault();
        e.stopPropagation();
        top.click();
        return;
      }
      if (accountMenuOpen) {
        e.preventDefault();
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [accountMenuOpen]);

  // Close collapsed sidebar account popover on outside click
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [accountMenuOpen]);

  const handlePlayVoice = (filePath: string, scriptText?: string | null, recordCode?: number | null) => {
    playNonceRef.current += 1;
    setAudioTrack({ filePath, scriptText, recordCode, playNonce: playNonceRef.current });
  };

  const switchTab = (tab: NavTabId) => {
    setVisitedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }));
    setActiveTab(tab);
  };

  const resetTabToInitial = (tab: NavTabId) => {
    if (tab === 'scenarios') {
      if (scenariosDirtyRef.current) {
        const ok = window.confirm('저장되지 않은 시나리오 편집 내용이 있습니다. 초기화면으로 돌아갈까요?');
        if (!ok) return;
      }
      scenariosDirtyRef.current = false;
      setJumpTarget(null);
    }
    setTabResetKeys((prev) => ({ ...prev, [tab]: (prev[tab] || 0) + 1 }));
  };

  const handleSidebarClick = (tab: NavTabId) => {
    if (activeTab === tab) {
      resetTabToInitial(tab);
      return;
    }
    switchTab(tab);
  };

  const handleJumpToScenario = (siteCode: number, scenarioCode: number, nodeKey?: string | null) => {
    setJumpTarget({ siteCode, scenarioCode, nodeKey });
    switchTab('scenarios');
  };

  const closePwModal = () => {
    if (changingPw) return;
    setPwModalOpen(false);
    setCurPw('');
    setNewPw('');
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changingPw) return;
    setChangingPw(true);
    try {
      await api.changePassword(curPw, newPw);
      toast.push('ok', '비밀번호 변경 완료');
      setPwModalOpen(false);
      setCurPw('');
      setNewPw('');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '비밀번호 변경 실패');
    } finally {
      setChangingPw(false);
    }
  };

  const handleToggleTestMode = async () => {
    if (!status?.deploy || togglingTestMode) return;
    const next = !status.deploy.test_mode;
    setTogglingTestMode(true);
    try {
      const res = await api.setDeployTestMode(next);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              deploy: res.deploy,
              ds: { ...prev.ds, mode: res.deploy.ds_deploy_active ? 'GET+DEPLOY' : 'GET_ONLY' },
            }
          : prev
      );
      toast.push(
        'ok',
        next
          ? '테스트 모드 ON — IVR#TEST만 배포 허용 (운영 서버 · Oracle 쓰기 차단)'
          : '테스트 모드 OFF — 운영 배포 및 Oracle 반영이 개방되었습니다.'
      );
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '배포 모드 전환 실패');
    } finally {
      setTogglingTestMode(false);
    }
  };

  const userInitial = (user?.display_name || user?.username || 'U').trim().charAt(0).toUpperCase();
  const userRoleLabel =
    user?.role === 'ADMIN' ? '시스템 관리자' : user?.role === 'EDITOR' ? '시나리오 편집자' : '조회 전용';

  return (
    <div className="studio-shell">
      {/* Left Collapsible Grouped Sidebar (Call Infra Portal layout geometry, Studio colors & icons) */}
      <aside className={`studio-sidebar${collapsed ? ' is-collapsed' : ''}`}>
        {/* Integrated Icon-Only Brand Header */}
        <div className="studio-sidebar-brand-row">
          <button
            type="button"
            className="studio-brand-btn"
            onClick={() => handleSidebarClick('scenarios')}
            title="시나리오"
            aria-label="시나리오"
          >
            <img src={brandIcon} alt="WISE IVR Studio" className="studio-brand-logo" />
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav className="studio-sidebar-nav">
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter((it) => !it.adminOnly || user?.role === 'ADMIN');
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.title} className="studio-nav-group">
                {!collapsed && <div className="studio-nav-group-label">{group.title}</div>}
                <div className="studio-nav-group-items">
                  {visibleItems.map((it) => {
                    const Icon = it.icon;
                    const active = activeTab === it.id;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        className={`studio-nav-item${active ? ' active' : ''}`}
                        onClick={() => handleSidebarClick(it.id)}
                        title={active ? `${it.label} (다시 클릭 시 초기화)` : it.label}
                      >
                        <span className="studio-nav-icon-badge">
                          <Icon size={15} strokeWidth={2.1} />
                        </span>
                        {!collapsed && <span className="studio-nav-item-label">{it.label}</span>}
                        {!collapsed && <ChevronRight size={13} className="studio-nav-chevron" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Footer: System Status + Account Card + Utility Row */}
        <div className="studio-sidebar-footer">
          {status && (
            <button
              type="button"
              className="studio-status-pill-btn"
              onClick={() => {
                refreshStatus();
                setStatusModalOpen(true);
              }}
              title="클릭하여 Oracle · DS · TTS 연동 상태 및 테스트 모드 설정"
            >
              {collapsed ? (
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    background: status.oracle.connected && status.ds.reachable ? 'var(--ok-fg)' : 'var(--warn-fg)',
                  }}
                />
              ) : (
                <>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: status.oracle.connected && status.ds.reachable ? 'var(--ok-fg)' : 'var(--warn-fg)',
                        flexShrink: 0,
                      }}
                    />
                    {status.oracle.connected && status.ds.reachable ? '시스템 정상' : '연동 확인'}
                  </span>
                  <span
                    className={`pill mono ${
                      status.deploy?.mode === 'PROD_ENABLED'
                        ? 'pill-ok'
                        : status.deploy?.mode === 'TEST_ONLY'
                        ? 'pill-info'
                        : 'pill-muted'
                    }`}
                    style={{ fontSize: 9.5, padding: '1px 6px' }}
                  >
                    <ShieldCheck size={9} />
                    {status.deploy?.mode === 'PROD_ENABLED'
                      ? '운영 배포'
                      : status.deploy?.mode === 'TEST_ONLY'
                      ? 'TEST 모드'
                      : 'READ-ONLY'}
                  </span>
                </>
              )}
            </button>
          )}

          {user && (
            <div ref={accountMenuRef} className="studio-account-wrap">
              {collapsed ? (
                <button
                  type="button"
                  className={`studio-user-card${accountMenuOpen ? ' is-open' : ''}`}
                  onClick={() => setAccountMenuOpen((v) => !v)}
                  title={`${user.display_name || user.username} · 계정 메뉴`}
                >
                  <span className="studio-user-avatar">{userInitial}</span>
                </button>
              ) : (
                <div className="studio-user-card" title={`${user.display_name || user.username} (${user.username})`}>
                  <span className="studio-user-avatar">{userInitial}</span>
                  <span className="studio-user-meta">
                    <span className="studio-user-name">{user.display_name || user.username}</span>
                    <span className="studio-user-role">{userRoleLabel}</span>
                  </span>
                  <div className="studio-user-actions">
                    <button
                      type="button"
                      className="studio-user-icon-btn"
                      onClick={() => setThemeModalOpen(true)}
                      title="테마 팔레트"
                      aria-label="테마 팔레트"
                    >
                      <Palette size={13} />
                    </button>
                    <button
                      type="button"
                      className="studio-user-icon-btn"
                      onClick={() => setPwModalOpen(true)}
                      title="비밀번호 변경"
                      aria-label="비밀번호 변경"
                    >
                      <KeyRound size={13} />
                    </button>
                    <button
                      type="button"
                      className="studio-user-icon-btn is-danger"
                      onClick={logout}
                      title="로그아웃"
                      aria-label="로그아웃"
                    >
                      <LogOut size={13} />
                    </button>
                  </div>
                </div>
              )}

              {accountMenuOpen && collapsed && (
                <div className="studio-account-popover">
                  <div className="studio-account-popover-head">
                    <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--text)' }}>
                      {user.display_name || user.username} ({user.username})
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>{userRoleLabel}</div>
                  </div>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setThemeModalOpen(true);
                    }}
                  >
                    <Palette size={13} />
                    <span>테마 팔레트</span>
                  </button>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{ justifyContent: 'flex-start' }}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setPwModalOpen(true);
                    }}
                  >
                    <KeyRound size={13} />
                    <span>비밀번호 변경</span>
                  </button>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{ justifyContent: 'flex-start', color: 'var(--err-fg)' }}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      logout();
                    }}
                  >
                    <LogOut size={13} />
                    <span>로그아웃</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="studio-sidebar-utility-row">
            <button
              type="button"
              className={`studio-btn ${collapsed ? '' : 'is-sm'} studio-util-btn`}
              onClick={toggleLightDark}
              title={isDark ? '라이트 테마로 전환' : '다크 테마로 전환'}
            >
              {isDark ? <Sun size={collapsed ? 17 : 14} /> : <Moon size={collapsed ? 17 : 14} />}
              {!collapsed && <span>{isDark ? '라이트' : '다크'}</span>}
            </button>
            <button
              type="button"
              className={`studio-btn ${collapsed ? '' : 'is-sm'} studio-util-btn`}
              onClick={() => {
                setCollapsed((v) => !v);
                setAccountMenuOpen(false);
              }}
              title={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
            >
              {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={14} />}
              {!collapsed && <span>메뉴 접기</span>}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Workspace (Keep-Alive Tabs: switching preserves state; re-clicking active tab resets) */}
      <div className="studio-main">
        <div className="studio-workspace">
          {visitedTabs.scenarios && (
            <div style={{ display: activeTab === 'scenarios' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <ScenariosPage
                key={tabResetKeys.scenarios || 0}
                isActive={activeTab === 'scenarios'}
                requestedTarget={jumpTarget}
                activeAudioPath={audioTrack?.filePath ?? null}
                onConsumeTarget={() => setJumpTarget(null)}
                onPlayVoice={handlePlayVoice}
                onDirtyChange={(dirty) => {
                  scenariosDirtyRef.current = dirty;
                }}
              />
            </div>
          )}
          {visitedTabs.voices && (
            <div style={{ display: activeTab === 'voices' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <VoicesPage
                key={tabResetKeys.voices || 0}
                isActive={activeTab === 'voices'}
                activeAudioPath={audioTrack?.filePath ?? null}
                onPlayVoice={handlePlayVoice}
                onOpenScenarioNode={handleJumpToScenario}
              />
            </div>
          )}
          {visitedTabs.holidays && (
            <div style={{ display: activeTab === 'holidays' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <HolidaysPage key={tabResetKeys.holidays || 0} />
            </div>
          )}
          {visitedTabs.masters && (
            <div style={{ display: activeTab === 'masters' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <MastersPage key={tabResetKeys.masters || 0} />
            </div>
          )}
          {visitedTabs.analyzer && (
            <div style={{ display: activeTab === 'analyzer' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <AnalyzerPage key={tabResetKeys.analyzer || 0} onOpenScenario={handleJumpToScenario} />
            </div>
          )}
          {visitedTabs.audit && (
            <div style={{ display: activeTab === 'audit' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <AuditLogsPage key={tabResetKeys.audit || 0} />
            </div>
          )}
          {visitedTabs.users && user?.role === 'ADMIN' && (
            <div style={{ display: activeTab === 'users' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%' }}>
              <AdminUsersPage key={tabResetKeys.users || 0} />
            </div>
          )}
        </div>

        <AudioMiniPlayer track={audioTrack} onClose={() => setAudioTrack(null)} />
      </div>

      {/* Theme Modal */}
      <ThemeModal open={themeModalOpen} onClose={() => setThemeModalOpen(false)} />

      {/* System Status Detail Modal */}
      {statusModalOpen && status && (
        <div className="modal-backdrop" onClick={() => setStatusModalOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <Activity size={16} style={{ color: 'var(--primary)' }} />
                시스템 연동 상태
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setStatusModalOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <tbody>
                    <tr>
                      <td style={{ fontWeight: 700, width: 120, verticalAlign: 'top', paddingTop: 12 }}>동작 모드</td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              className={`pill mono ${
                                status.deploy?.mode === 'PROD_ENABLED'
                                  ? 'pill-ok'
                                  : status.deploy?.mode === 'TEST_ONLY'
                                  ? 'pill-info'
                                  : 'pill-muted'
                              }`}
                              style={{ fontSize: 10.5 }}
                            >
                              {status.deploy?.mode || (status.read_only ? 'READ_ONLY' : 'TEST_ONLY')}
                            </span>
                            <span style={{ fontSize: 12, color: 'var(--text)' }}>
                              {status.read_only
                                ? '운영 DB · DS 쓰기 차단'
                                : status.deploy?.mode === 'TEST_ONLY'
                                ? 'IVR#TEST 배포만 허용 · 운영 서버/Oracle 차단'
                                : status.deploy?.mode === 'PROD_ENABLED'
                                ? `IVR#1 · IVR#2 · IVR#TEST 배포 · Oracle ${status.deploy.oracle_writes_active ? '반영' : '차단'}`
                                : '읽기 전용'}
                            </span>
                          </div>

                          {user?.role === 'ADMIN' && status.deploy?.can_toggle_test_mode && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 12,
                                padding: '8px 10px',
                                borderRadius: 9,
                                border: '1px solid var(--border)',
                                background: status.deploy.test_mode ? 'var(--chip-bg)' : 'var(--surface-alt)',
                              }}
                            >
                              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>
                                테스트 모드 {status.deploy.test_mode ? 'ON' : 'OFF'}
                              </span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={Boolean(status.deploy.test_mode)}
                                aria-label="테스트 모드 전환"
                                disabled={togglingTestMode}
                                onClick={handleToggleTestMode}
                                style={{
                                  position: 'relative',
                                  width: 44,
                                  height: 24,
                                  borderRadius: 999,
                                  border: 'none',
                                  padding: 0,
                                  flexShrink: 0,
                                  cursor: togglingTestMode ? 'wait' : 'pointer',
                                  background: status.deploy.test_mode ? 'var(--primary)' : 'var(--border-strong)',
                                  transition: 'background 160ms ease',
                                }}
                              >
                                <span
                                  style={{
                                    position: 'absolute',
                                    top: 3,
                                    left: status.deploy.test_mode ? 23 : 3,
                                    width: 18,
                                    height: 18,
                                    borderRadius: '50%',
                                    background: '#ffffff',
                                    boxShadow: '0 1px 3px rgba(15, 23, 42, 0.28)',
                                    transition: 'left 160ms ease',
                                  }}
                                />
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontWeight: 700 }}>Oracle DB</td>
                      <td className="mono">
                        {status.oracle.user}@{status.oracle.host}/{status.oracle.service_name} ({status.oracle.mode.toUpperCase()})
                        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                          {status.oracle.version || status.oracle.error || '-'}
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontWeight: 700 }}>DS 서버</td>
                      <td className="mono">
                        {status.ds.host} · {status.ds.mode} · {status.ds.latency_ms}ms
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontWeight: 700 }}>로컬 캐시</td>
                      <td className="mono">
                        XML {status.cache.scenarios_xml} · VXML {status.cache.scenarios_vxml} · VCE {status.cache.voices_vce}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ fontWeight: 700 }}>TTS 엔진</td>
                      <td className="mono">
                        <span className={`pill ${status.tts.ready ? 'pill-ok' : 'pill-warn'}`} style={{ fontSize: 10.5 }}>
                          {status.tts.ready ? 'Google Cloud TTS 연결됨' : 'API 키 미설정'}
                        </span>
                      </td>
                    </tr>
                    {status.telops && (
                      <tr>
                        <td style={{ fontWeight: 700 }}>TelOps 연동</td>
                        <td className="mono">
                          <span
                            className={`pill ${
                              status.telops.reachable ? 'pill-ok' : status.telops.noop ? 'pill-muted' : 'pill-err'
                            }`}
                            style={{ fontSize: 10.5 }}
                          >
                            {status.telops.reachable
                              ? `연결됨 · 센터 ${status.telops.center_count ?? status.telops.ap_center_count ?? 0}개`
                              : status.telops.noop
                              ? 'NoOp 모드 (미설정)'
                              : status.telops.message || '연결 실패'}
                          </span>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn is-primary" onClick={() => setStatusModalOpen(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Password Change Modal */}
      {pwModalOpen && (
        <div className="modal-backdrop" onClick={closePwModal}>
          <form className="modal-card" style={{ maxWidth: 400 }} onSubmit={handleChangePassword} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>비밀번호 변경</span>
              <button type="button" className="studio-btn is-icon" disabled={changingPw} onClick={closePwModal}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>현재 비밀번호</label>
                <input
                  type="password"
                  className="studio-input"
                  style={{ width: '100%', marginTop: 4 }}
                  value={curPw}
                  onChange={(e) => setCurPw(e.target.value)}
                  disabled={changingPw}
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>새 비밀번호 (6자 이상)</label>
                <input
                  type="password"
                  className="studio-input"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  disabled={changingPw}
                  minLength={6}
                  required
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" disabled={changingPw} onClick={closePwModal}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary" disabled={changingPw}>
                {changingPw ? '변경 중...' : '변경'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
