import React, { useState } from 'react';
import { Lock, Moon, ShieldCheck, Sun, Workflow } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const { isDark, toggleLightDark } = useTheme();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : '로그인에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--app-bg)',
        padding: 20,
        position: 'relative',
      }}
    >
      <button
        type="button"
        className="studio-btn is-icon"
        onClick={toggleLightDark}
        style={{ position: 'absolute', top: 18, right: 18 }}
        title={isDark ? '라이트 모드' : '다크 모드'}
      >
        {isDark ? <Sun size={15} /> : <Moon size={15} />}
      </button>

      <div className="studio-card" style={{ width: '100%', maxWidth: 400, overflow: 'hidden' }}>
        <div
          style={{
            padding: '22px 24px 18px',
            background: 'var(--hero-grad)',
            color: 'var(--primary-fg)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.18)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Workflow size={18} />
              </div>
              <div>
                <div style={{ fontWeight: 800, fontSize: 16, letterSpacing: '-0.02em' }}>WISE IVR Studio</div>
                <div style={{ fontSize: 11.5, opacity: 0.86 }}>WISEPORTAL 5.0.8.0</div>
              </div>
            </div>
            <span
              className="mono"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.18)',
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              <ShieldCheck size={12} />
              READ-ONLY M1
            </span>
          </div>
        </div>

        <form onSubmit={onSubmit} style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && (
            <div className="pill pill-err" style={{ borderRadius: 9, padding: '8px 11px', whiteSpace: 'normal' }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>아이디</label>
            <input
              type="text"
              className="studio-input mono"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              required
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>비밀번호</label>
            <input
              type="password"
              className="studio-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button
            type="submit"
            className="studio-btn is-primary"
            style={{ height: 38, marginTop: 4 }}
            disabled={submitting || !username.trim() || !password}
          >
            <Lock size={14} />
            {submitting ? '로그인 중...' : '로그인'}
          </button>
        </form>
      </div>
    </div>
  );
};
