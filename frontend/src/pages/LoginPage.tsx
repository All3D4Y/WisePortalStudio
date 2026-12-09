import React, { useState } from 'react';
import { Lock, Moon, Sun, User, Workflow } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

const LAST_USER_KEY = 'wise_ivr_last_username';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const { isDark, toggleLightDark } = useTheme();
  const [username, setUsername] = useState(() => localStorage.getItem(LAST_USER_KEY) || '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const uname = username.trim();
    if (!uname || !password) return;
    setError(null);
    setSubmitting(true);
    try {
      await login(uname, password);
      localStorage.setItem(LAST_USER_KEY, uname);
    } catch (err) {
      setError(err instanceof Error ? err.message : '아이디 또는 비밀번호가 올바르지 않습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="studio-login-stage">
      <button
        type="button"
        className="studio-btn is-sm"
        onClick={toggleLightDark}
        style={{ position: 'absolute', top: 20, right: 20 }}
      >
        {isDark ? <Sun size={14} /> : <Moon size={14} />}
        <span>{isDark ? 'Light 모드' : 'Dark 모드'}</span>
      </button>

      <div className="studio-login-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22 }}>
          <div className="studio-brand-mark is-lg">
            <Workflow size={20} />
          </div>
          <div>
            <div style={{ fontSize: 19, fontWeight: 800, letterSpacing: '-0.03em', color: 'var(--text)' }}>
              WISE IVR Studio
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              LBUcess · WISEPORTAL 5.0.8
            </div>
          </div>
        </div>

        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && (
            <div
              className="pill pill-err"
              style={{
                borderRadius: 10,
                padding: '9px 12px',
                fontSize: 12,
                whiteSpace: 'normal',
                justifyContent: 'flex-start',
              }}
            >
              {error}
            </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
              아이디
            </label>
            <div style={{ position: 'relative' }}>
              <User
                size={14}
                style={{
                  position: 'absolute',
                  left: 11,
                  top: 12,
                  color: 'var(--muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="text"
                className="studio-input mono"
                style={{ width: '100%', paddingLeft: 34, height: 38, fontSize: 13.5, borderRadius: 10 }}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="아이디 입력"
                autoComplete="username"
                autoFocus={!username}
                required
              />
            </div>
          </div>

          <div style={{ marginBottom: 2 }}>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
              비밀번호
            </label>
            <div style={{ position: 'relative' }}>
              <Lock
                size={14}
                style={{
                  position: 'absolute',
                  left: 11,
                  top: 12,
                  color: 'var(--muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="password"
                className="studio-input"
                style={{ width: '100%', paddingLeft: 34, height: 38, fontSize: 13.5, borderRadius: 10 }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="비밀번호 입력"
                autoComplete="current-password"
                autoFocus={Boolean(username)}
                required
              />
            </div>
          </div>

          <button
            type="submit"
            className="studio-btn is-primary"
            style={{ width: '100%', height: 38, fontSize: 13.5, borderRadius: 10 }}
            disabled={submitting || !username.trim() || !password}
          >
            {submitting ? '인증 확인 중...' : '스튜디오 로그인'}
          </button>
        </form>
      </div>

      <div style={{ marginTop: 14, fontSize: 11.5, color: 'var(--muted)' }}>
        LBUcess · WISE IVR Studio
      </div>
    </div>
  );
};
