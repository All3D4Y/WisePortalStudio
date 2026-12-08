import React, { useEffect, useState } from 'react';
import {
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
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const [status, setStatus] = useState<SystemStatusDto | null>(null);
  const [audioTrack, setAudioTrack] = useState<ActiveAudioTrack | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{
    siteCode: number;
    scenarioCode: number;
    nodeKey?: string | null;
  } | null>(null);

  useEffect(() => {
    api
      .systemStatus()
      .then(setStatus)
      .catch(() => {});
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

        {/* System Status Badges + User Footer */}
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ color: 'var(--muted)', fontWeight: 600 }}>모드</span>
                <span className="pill pill-ok mono" style={{ fontSize: 10, padding: '1px 7px' }}>
                  <ShieldCheck size={11} />
                  {status.read_only ? 'READ-ONLY' : 'READ-WRITE'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ color: 'var(--muted)', fontWeight: 600 }}>DS :7800</span>
                <span className={`pill mono ${status.ds.reachable ? 'pill-ok' : 'pill-err'}`} style={{ fontSize: 10, padding: '1px 7px' }}>
                  {status.ds.reachable ? `OK ${status.ds.latency_ms}ms` : 'OFFLINE'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ color: 'var(--muted)', fontWeight: 600 }}>Oracle DB</span>
                <span
                  className={`pill mono ${status.oracle.connected ? 'pill-ok' : 'pill-warn'}`}
                  style={{ fontSize: 10, padding: '1px 7px' }}
                  title={status.oracle.error || status.oracle.version || ''}
                >
                  {status.oracle.connected ? status.oracle.mode.toUpperCase() : 'PW 대기'}
                </span>
              </div>
            </div>
          )}

          {!collapsed && user && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: 6,
                borderTop: '1px solid var(--border)',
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
              onConsumeTarget={() => setJumpTarget(null)}
              onPlayVoice={handlePlayVoice}
            />
          )}
          {activeTab === 'voices' && (
            <VoicesPage onPlayVoice={handlePlayVoice} onOpenScenarioNode={handleJumpToScenario} />
          )}
          {activeTab === 'holidays' && <HolidaysPage />}
          {activeTab === 'masters' && <MastersPage />}
          {activeTab === 'analyzer' && <AnalyzerPage onOpenScenario={handleJumpToScenario} />}
          {activeTab === 'audit' && <AuditLogsPage />}
          {activeTab === 'users' && user?.role === 'ADMIN' && <AdminUsersPage />}
        </div>

        {/* Persistent Audio Mini Player (streams real-time G.711 A-law -> PCM WAV) */}
        <AudioMiniPlayer track={audioTrack} onClose={() => setAudioTrack(null)} />
      </div>

      {/* Modals */}
      <ThemeModal open={themeModalOpen} onClose={() => setThemeModalOpen(false)} />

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
