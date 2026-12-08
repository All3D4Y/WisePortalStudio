import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api } from '../api/client';
import { useToast } from '../components/Toast';
import { UserDto, UserRole } from '../types/studio';

export const AdminUsersPage: React.FC = () => {
  const toast = useToast();
  const [users, setUsers] = useState<UserDto[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('VIEWER');

  const [resetTarget, setResetTarget] = useState<UserDto | null>(null);
  const [resetPw, setResetPw] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.users();
      setUsers(res.items);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '계정 목록 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createUser({
        username: newUsername.trim(),
        display_name: newDisplay.trim(),
        password: newPassword,
        role: newRole,
      });
      toast.push('ok', `계정 생성 완료: ${newUsername}`);
      setCreateOpen(false);
      setNewUsername('');
      setNewDisplay('');
      setNewPassword('');
      setNewRole('VIEWER');
      load();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '계정 생성 실패');
    }
  };

  const handleRoleChange = async (u: UserDto, role: UserRole) => {
    try {
      await api.updateUser(u.id, { role });
      toast.push('ok', `${u.username} 권한 변경: ${role}`);
      load();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '권한 변경 실패');
    }
  };

  const handleActiveToggle = async (u: UserDto) => {
    try {
      await api.updateUser(u.id, { is_active: !u.is_active });
      toast.push('ok', `${u.username} 상태 변경: ${!u.is_active ? '활성' : '비활성'}`);
      load();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '상태 변경 실패');
    }
  };

  const handleResetPw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    try {
      await api.updateUser(resetTarget.id, { password: resetPw });
      toast.push('ok', `${resetTarget.username} 비밀번호 재설정 완료`);
      setResetTarget(null);
      setResetPw('');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '비밀번호 재설정 실패');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>계정 · RBAC 관리</span>
          <span className="pill pill-chip mono">{users.length}명</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <button type="button" className="studio-btn is-primary" onClick={() => setCreateOpen(true)}>
            <Plus size={14} />
            계정 추가
          </button>
          <button type="button" className="studio-btn is-icon" onClick={load} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-scroll">
        <div className="studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 56 }}>ID</th>
                <th style={{ minWidth: 110 }}>아이디</th>
                <th style={{ minWidth: 120 }}>이름</th>
                <th style={{ width: 120 }}>권한 (RBAC)</th>
                <th style={{ width: 84 }}>상태</th>
                <th style={{ minWidth: 160 }}>최근 로그인</th>
                <th style={{ width: 155 }}>작업</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="mono">{u.id}</td>
                  <td className="mono" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {u.username}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{u.display_name}</td>
                  <td>
                    <select
                      className="studio-select mono"
                      style={{ height: 28, fontSize: 12 }}
                      value={u.role}
                      onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                    >
                      <option value="ADMIN">ADMIN</option>
                      <option value="EDITOR">EDITOR</option>
                      <option value="VIEWER">VIEWER</option>
                    </select>
                  </td>
                  <td>
                    <span className={`pill ${u.is_active ? 'pill-ok' : 'pill-err'}`}>
                      {u.is_active ? '활성' : '비활성'}
                    </span>
                  </td>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {u.last_login_at ? new Date(u.last_login_at).toLocaleString('ko-KR') : '-'}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="studio-btn is-sm" onClick={() => setResetTarget(u)}>
                        <KeyRound size={12} />
                        비번
                      </button>
                      <button type="button" className="studio-btn is-sm" onClick={() => handleActiveToggle(u)}>
                        {u.is_active ? '비활성화' : '활성화'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create User Modal */}
      {createOpen && (
        <div className="modal-backdrop" onClick={() => setCreateOpen(false)}>
          <form className="modal-card" style={{ maxWidth: 440 }} onSubmit={handleCreate} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <ShieldCheck size={16} style={{ color: 'var(--primary)' }} />
                신규 계정 생성
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setCreateOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>아이디</label>
                <input
                  className="studio-input mono"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>표시 이름</label>
                <input
                  className="studio-input"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newDisplay}
                  onChange={(e) => setNewDisplay(e.target.value)}
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>초기 비밀번호 (6자 이상)</label>
                <input
                  type="password"
                  className="studio-input"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={6}
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>권한</label>
                <select
                  className="studio-select mono"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                >
                  <option value="VIEWER">VIEWER (읽기 전용)</option>
                  <option value="EDITOR">EDITOR (편집 · IVR#TEST · 휴일)</option>
                  <option value="ADMIN">ADMIN (전체 · 운영 배포 · 계정)</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" onClick={() => setCreateOpen(false)}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary">
                생성
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <div className="modal-backdrop" onClick={() => setResetTarget(null)}>
          <form className="modal-card" style={{ maxWidth: 400 }} onSubmit={handleResetPw} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>
                비밀번호 재설정 · <span className="mono">{resetTarget.username}</span>
              </span>
              <button type="button" className="studio-btn is-icon" onClick={() => setResetTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>새 비밀번호 (6자 이상)</label>
              <input
                type="password"
                className="studio-input"
                style={{ width: '100%', marginTop: 5 }}
                value={resetPw}
                onChange={(e) => setResetPw(e.target.value)}
                minLength={6}
                required
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" onClick={() => setResetTarget(null)}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary">
                저장
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
