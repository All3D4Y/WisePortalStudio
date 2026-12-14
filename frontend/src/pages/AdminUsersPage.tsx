import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, Pencil, Plus, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import { api } from '../api/client';
import { TablePagination } from '../components/TablePagination';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { UserDto, UserRole } from '../types/studio';

export const AdminUsersPage: React.FC = () => {
  const toast = useToast();
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<UserDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'' | UserRole>('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [rbacGuideOpen, setRbacGuideOpen] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('VIEWER');

  const [resetTarget, setResetTarget] = useState<UserDto | null>(null);
  const [resetPw, setResetPw] = useState('');

  const [renameTarget, setRenameTarget] = useState<UserDto | null>(null);
  const [renameDisplay, setRenameDisplay] = useState('');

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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (!q) return true;
      return u.username.toLowerCase().includes(q) || (u.display_name || '').toLowerCase().includes(q);
    });
  }, [users, query, roleFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filtered, safePage, pageSize]
  );

  useEffect(() => {
    setPage(1);
  }, [query, roleFilter]);

  const [submitting, setSubmitting] = useState(false);

  const closeCreateModal = () => {
    if (submitting) return;
    setCreateOpen(false);
    setNewUsername('');
    setNewDisplay('');
    setNewPassword('');
    setNewRole('VIEWER');
  };

  const closeRenameModal = () => {
    if (submitting) return;
    setRenameTarget(null);
    setRenameDisplay('');
  };

  const closeResetModal = () => {
    if (submitting) return;
    setResetTarget(null);
    setResetPw('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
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
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (u: UserDto, role: UserRole) => {
    if (currentUser && u.id === currentUser.id && role !== 'ADMIN') {
      toast.push('warn', '현재 로그인된 관리자 본인의 ADMIN 권한은 해제할 수 없습니다.');
      return;
    }
    try {
      await api.updateUser(u.id, { role });
      toast.push('ok', `${u.username} 권한 변경: ${role}`);
      load();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '권한 변경 실패');
    }
  };

  const handleActiveToggle = async (u: UserDto) => {
    if (currentUser && u.id === currentUser.id && u.is_active) {
      toast.push('warn', '현재 로그인된 관리자 본인 계정은 비활성화할 수 없습니다.');
      return;
    }
    if (u.is_active && !window.confirm(`'${u.username}' 계정을 비활성화하시겠습니까?`)) {
      return;
    }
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
    if (!resetTarget || submitting) return;
    setSubmitting(true);
    try {
      await api.updateUser(resetTarget.id, { password: resetPw });
      toast.push('ok', `${resetTarget.username} 비밀번호 재설정 완료`);
      setResetTarget(null);
      setResetPw('');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '비밀번호 재설정 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || submitting) return;
    setSubmitting(true);
    try {
      await api.updateUser(renameTarget.id, { display_name: renameDisplay.trim() });
      toast.push('ok', `${renameTarget.username} 표시 이름 변경 완료`);
      setRenameTarget(null);
      setRenameDisplay('');
      load();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '이름 변경 실패');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>계정 관리</span>
          <span className="pill pill-chip mono">{users.length}명</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="studio-btn is-sm" onClick={() => setRbacGuideOpen((v) => !v)}>
            <ShieldCheck size={12} />
            권한 안내
            {rbacGuideOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          <button type="button" className="studio-btn is-sm is-primary" onClick={() => setCreateOpen(true)}>
            <Plus size={13} />
            계정 추가
          </button>
          <button type="button" className="studio-btn is-icon" onClick={load} disabled={loading} title="새로고침">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-toolbar">
        <select
          className="studio-select mono"
          style={{ width: 145 }}
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as '' | UserRole)}
        >
          <option value="">전체 권한</option>
          <option value="ADMIN">ADMIN</option>
          <option value="EDITOR">EDITOR</option>
          <option value="VIEWER">VIEWER</option>
        </select>

        <div style={{ position: 'relative' }}>
          <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
          <input
            type="text"
            className="studio-input"
            style={{ width: 210, paddingLeft: 28 }}
            placeholder="아이디 · 표시 이름 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Progressive-Disclosure RBAC Guide */}
        {rbacGuideOpen && (
          <div
            className="studio-card"
            style={{
              padding: '10px 14px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 10,
              fontSize: 12,
            }}
          >
            <div>
              <span className="pill pill-chip mono">ADMIN</span>
              <div style={{ color: 'var(--muted)', marginTop: 5, lineHeight: 1.45 }}>
                전체 시나리오·음성·휴일 편집, Google TTS API 키 설정, 계정 관리, 운영 배포
              </div>
            </div>
            <div>
              <span className="pill pill-ok mono">EDITOR</span>
              <div style={{ color: 'var(--muted)', marginTop: 5, lineHeight: 1.45 }}>
                시나리오 편집·프리셋·전수 스캔, 음성·TTS 생성, 휴일 편집
              </div>
            </div>
            <div>
              <span className="pill pill-muted mono">VIEWER</span>
              <div style={{ color: 'var(--muted)', marginTop: 5, lineHeight: 1.45 }}>
                시나리오·음성·휴일·마스터·감사로그 읽기 전용 조회 및 음성 미리듣기
              </div>
            </div>
          </div>
        )}

        <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 56 }}>ID</th>
                <th style={{ minWidth: 110 }}>아이디</th>
                <th style={{ minWidth: 130 }}>표시 이름</th>
                <th style={{ width: 120 }}>권한</th>
                <th style={{ width: 84 }}>상태</th>
                <th style={{ minWidth: 160 }}>최근 로그인</th>
                <th style={{ width: 190 }}>작업</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 26, color: 'var(--muted)' }}>
                    {loading ? '조회 중...' : '표시할 계정이 없습니다.'}
                  </td>
                </tr>
              ) : (
                pageItems.map((u) => {
                  const isSelf = Boolean(currentUser && u.id === currentUser.id);
                  return (
                    <tr key={u.id}>
                      <td className="mono">{u.id}</td>
                      <td className="mono" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {u.username}
                        {isSelf && (
                          <span className="pill pill-info" style={{ marginLeft: 6, fontSize: 9.5, padding: '0 5px' }}>
                            나
                          </span>
                        )}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{u.display_name}</td>
                      <td>
                        <select
                          className="studio-select mono"
                          style={{ height: 28, fontSize: 12 }}
                          disabled={isSelf}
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
                        <div style={{ display: 'flex', gap: 5 }}>
                          <button
                            type="button"
                            className="studio-btn is-sm is-icon"
                            title="표시 이름 변경"
                            onClick={() => {
                              setRenameTarget(u);
                              setRenameDisplay(u.display_name || '');
                            }}
                          >
                            <Pencil size={11} />
                          </button>
                          <button type="button" className="studio-btn is-sm" onClick={() => setResetTarget(u)}>
                            <KeyRound size={12} />
                            비번
                          </button>
                          <button
                            type="button"
                            className="studio-btn is-sm"
                            disabled={isSelf}
                            onClick={() => handleActiveToggle(u)}
                          >
                            {u.is_active ? '비활성화' : '활성화'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={filtered.length}
          page={safePage}
          pageSize={pageSize}
          unitLabel="명"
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

      {/* Create User Modal */}
      {createOpen && (
        <div className="modal-backdrop" onClick={closeCreateModal}>
          <form className="modal-card" style={{ maxWidth: 440 }} onSubmit={handleCreate} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <ShieldCheck size={16} style={{ color: 'var(--primary)' }} />
                신규 계정 생성
              </div>
              <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={closeCreateModal}>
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
                  <option value="EDITOR">EDITOR (편집 · 음성 · 휴일)</option>
                  <option value="ADMIN">ADMIN (전체 · TTS 키 · 계정)</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" disabled={submitting} onClick={closeCreateModal}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary" disabled={submitting}>
                {submitting ? '생성 중...' : '생성'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Display Name Rename Modal */}
      {renameTarget && (
        <div className="modal-backdrop" onClick={closeRenameModal}>
          <form className="modal-card" style={{ maxWidth: 400 }} onSubmit={handleRenameSave} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>
                표시 이름 변경 · <span className="mono">{renameTarget.username}</span>
              </span>
              <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={closeRenameModal}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>표시 이름</label>
              <input
                type="text"
                autoFocus
                className="studio-input"
                style={{ width: '100%', marginTop: 5 }}
                value={renameDisplay}
                onChange={(e) => setRenameDisplay(e.target.value)}
                disabled={submitting}
                required
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" disabled={submitting} onClick={closeRenameModal}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary" disabled={submitting}>
                {submitting ? '저장 중...' : '저장'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <div className="modal-backdrop" onClick={closeResetModal}>
          <form className="modal-card" style={{ maxWidth: 400 }} onSubmit={handleResetPw} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ fontWeight: 700 }}>
                비밀번호 재설정 · <span className="mono">{resetTarget.username}</span>
              </span>
              <button type="button" className="studio-btn is-icon" disabled={submitting} onClick={closeResetModal}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>새 비밀번호 (6자 이상)</label>
              <input
                type="password"
                autoFocus
                className="studio-input"
                style={{ width: '100%', marginTop: 5 }}
                value={resetPw}
                onChange={(e) => setResetPw(e.target.value)}
                disabled={submitting}
                minLength={6}
                required
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" disabled={submitting} onClick={closeResetModal}>
                취소
              </button>
              <button type="submit" className="studio-btn is-primary" disabled={submitting}>
                {submitting ? '저장 중...' : '저장'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
