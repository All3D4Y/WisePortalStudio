import React, { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  CalendarDays,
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
      { id: 'scenarios', label: '시나리오 뷰어', icon: Workflow },
      { id: 'voices', label: '음성 · 역추적', icon: Volume2 },
      { id: 'analyzer', label: '스캔 · 골든 테스트', icon: BarChart3 },
    ],
  },
  {
    title: '휴일 · 마스터',
    items: [
      { id: 'holidays', label: '휴일 매트릭스', icon: CalendarDays },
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
  const [collapsed, setCollapsed] = useState(false);
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const [status, setStatus] = useState<SystemStatusDto | null>(null);
  const [togglingTestMode, setTogglingTestMode] = useState(false);
  const [audioTrack, setAudioTrack] = useState<ActiveAudioTrack | null>(null);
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

  const handlePlayVoice = (filePath: string, scriptText?: string | null, recordCode?: number | null) => {
    setAudioTrack({ filePath, scriptText, recordCode });
  };

  const handleJumpToScenario = (siteCode: number, scenarioCode: number, nodeKey?: string | null) => {
    setJumpTarget({ siteCode, scenarioCode, nodeKey });
    setActiveTab('scenarios');
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.changePassword(curPw, newPw);
      toast.push('ok', '비밀번호 변경 완료');
      setPwModalOpen(false);
      setCurPw('');
      setNewPw('');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '비밀번호 변경 실패');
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
        next ? 'ok' : 'warn',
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

  return (
    <div className="studio-shell">
      {/* Left Collapsible Grouped Sidebar */}
      <aside className={`studio-sidebar${collapsed ? ' is-collapsed' : ''}`}>
        {/* Brand header */}
        <div
          style={{
            height: 62,
            display: 'flex',
            alignItems: 'center',
            justifyContent: collapsed ? 'center' : 'space-between',
            padding: collapsed ? '0 8px' : '0 14px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          {!collapsed && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  background: 'var(--hero-grad)',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Workflow size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 13.5, letterSpacing: '-0.02em' }}>WISE IVR Studio</div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  WISEPORTAL 5.0.8
                </div>
              </div>
            </div>
          )}
          <button
            type="button"
            className="studio-btn is-icon"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>

        {/* Navigation Groups */}
        <nav style={{ flex: 1, overflowY: 'auto', padding: collapsed ? '10px 8px' : '12px 10px' }}>
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter((it) => !it.adminOnly || user?.role === 'ADMIN');
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.title} style={{ marginBottom: 14 }}>
                {!collapsed && (
                  <div
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      padding: '0 8px 6px',
                      letterSpacing: '0.02em',
                    }}
                  >
                    {group.title}
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {visibleItems.map((it) => {
                    const Icon = it.icon;
                    const active = activeTab === it.id;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => setActiveTab(it.id)}
                        title={collapsed ? it.label : undefined}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: collapsed ? 'center' : 'flex-start',
                          gap: 9,
                          height: 36,
                          padding: collapsed ? '0' : '0 10px',
                          borderRadius: 9,
                          border: 'none',
                          background: active ? 'var(--chip-bg)' : 'transparent',
                          color: active ? 'var(--chip-fg)' : 'var(--text)',
                          fontWeight: active ? 700 : 600,
                          fontSize: 12.5,
                          cursor: 'pointer',
                          transition: 'background 140ms ease',
                        }}
                      >
                        <Icon size={16} style={{ flexShrink: 0 }} />
                        {!collapsed && <span>{it.label}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* System Status Summary + User Footer */}
        <div
          style={{
            borderTop: '1px solid var(--border)',
            padding: collapsed ? '10px 6px' : '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            background: 'var(--surface-alt)',
          }}
        >
          {!collapsed && status && (
            <button
              type="button"
              onClick={() => {
                refreshStatus();
                setStatusModalOpen(true);
              }}
              title="클릭하여 Oracle · DS · TTS 연동 상태 자세히 보기"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '7px 9px',
                borderRadius: 9,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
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
                    ? 'pill-err'
                    : status.deploy?.mode === 'TEST_ONLY'
                    ? 'pill-info'
                    : 'pill-ok'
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
            </button>
          )}

          {!collapsed && user && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: 4,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                  {user.username}
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  {user.role}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button type="button" className="studio-btn is-icon" onClick={toggleLightDark} title="라이트/다크 전환">
                  {isDark ? <Sun size={14} /> : <Moon size={14} />}
                </button>
                <button type="button" className="studio-btn is-icon" onClick={() => setThemeModalOpen(true)} title="테마 팔레트">
                  <Palette size={14} />
                </button>
                <button type="button" className="studio-btn is-icon" onClick={() => setPwModalOpen(true)} title="비밀번호 변경">
                  <KeyRound size={14} />
                </button>
                <button type="button" className="studio-btn is-icon" onClick={logout} title="로그아웃">
                  <LogOut size={14} />
                </button>
              </div>
            </div>
          )}

          {collapsed && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
              <button type="button" className="studio-btn is-icon" onClick={toggleLightDark} title="라이트/다크 전환">
                {isDark ? <Sun size={14} /> : <Moon size={14} />}
              </button>
              <button type="button" className="studio-btn is-icon" onClick={() => setThemeModalOpen(true)} title="테마">
                <Palette size={14} />
              </button>
              <button type="button" className="studio-btn is-icon" onClick={logout} title="로그아웃">
                <LogOut size={14} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="studio-main">
        <div className="studio-workspace">
          {activeTab === 'scenarios' && (
            <ScenariosPage
              requestedTarget={jumpTarget}
              activeAudioPath={audioTrack?.filePath ?? null}
              onConsumeTarget={() => setJumpTarget(null)}
              onPlayVoice={handlePlayVoice}
            />
          )}
          {activeTab === 'voices' && (
            <VoicesPage
              activeAudioPath={audioTrack?.filePath ?? null}
              onPlayVoice={handlePlayVoice}
              onOpenScenarioNode={handleJumpToScenario}
            />
          )}
          {activeTab === 'holidays' && <HolidaysPage />}
          {activeTab === 'masters' && <MastersPage />}
          {activeTab === 'analyzer' && <AnalyzerPage onOpenScenario={handleJumpToScenario} />}
          {activeTab === 'audit' && <AuditLogsPage />}
          {activeTab === 'users' && user?.role === 'ADMIN' && <AdminUsersPage />}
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
                                  ? 'pill-err'
                                  : status.deploy?.mode === 'TEST_ONLY'
                                  ? 'pill-info'
                                  : 'pill-ok'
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
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>
                                  테스트 모드 {status.deploy.test_mode ? 'ON' : 'OFF'}
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                                  {status.deploy.test_mode
                                    ? '켜짐: IVR#TEST만 배포 가능, 운영 서버·Oracle 쓰기 자동 차단'
                                    : '꺼짐: 운영 IVR#1·#2 배포 및 Oracle DB 반영 허용'}
                                </span>
                              </div>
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
                                  background: status.deploy.test_mode ? 'var(--primary)' : 'var(--border-strong, #cbd5e1)',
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
        <div className="modal-backdrop" onClick={() => setPwModalOpen(false)}>
          <form className="modal-card" style={{ maxWidth: 400 }} onSubmit={handleChangePassword} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>비밀번호 변경</span>
              <button type="button" className="studio-btn is-icon" onClick={() => setPwModalOpen(false)}>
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
                  minLength={6}
                  required
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" onClick={() => setPwModalOpen(false)}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary">
                변경
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
