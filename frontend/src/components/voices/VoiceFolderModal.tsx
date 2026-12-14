import React, { useMemo, useState } from 'react';
import { FolderPlus, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import { VoiceFolderItem } from '../../types/studio';
import { useToast } from '../Toast';

interface VoiceFolderModalProps {
  siteOptions: Array<[string, string]>;
  defaultSiteCode?: string;
  folders: VoiceFolderItem[];
  onClose: () => void;
  onChanged: (createdDir?: string) => Promise<void> | void;
}

export const VoiceFolderModal: React.FC<VoiceFolderModalProps> = ({
  siteOptions,
  defaultSiteCode = '',
  folders,
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const [siteCode, setSiteCode] = useState(defaultSiteCode);
  const [recordDir, setRecordDir] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  // Local folder typed-delete confirmation
  const [deletingFolder, setDeletingFolder] = useState<VoiceFolderItem | null>(null);
  const [deleteTyped, setDeleteTyped] = useState('');

  const localFolders = useMemo(() => folders.filter((f) => f.is_local_folder), [folders]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = recordDir.trim().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleaned) {
      toast.push('warn', '생성할 폴더 경로를 입력하세요.');
      return;
    }
    const matchedSite = siteOptions.find(([code]) => code === siteCode);
    setSaving(true);
    try {
      const created = await api.createVoiceFolder({
        record_dir: cleaned,
        site_code: siteCode ? Number(siteCode) : null,
        site_name: matchedSite ? matchedSite[1] : '',
        class_name: cleaned,
        description: description.trim(),
      });
      toast.push('ok', `음성 폴더 '${created.record_dir}' 생성 완료`);
      await onChanged(created.record_dir);
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '폴더 생성 실패');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLocalFolder = async () => {
    if (!deletingFolder || deletingFolder.id == null) return;
    if (deleteTyped.trim() !== '삭제한다') {
      toast.push('warn', "'삭제한다'를 정확히 입력하세요.");
      return;
    }
    setSaving(true);
    try {
      await api.deleteVoiceFolder(deletingFolder.id, deleteTyped.trim());
      toast.push('ok', `로컬 폴더 '${deletingFolder.record_dir}' 삭제 완료`);
      setDeletingFolder(null);
      setDeleteTyped('');
      await onChanged();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '폴더 삭제 실패');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !saving && onClose()}>
      <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <FolderPlus size={16} style={{ color: 'var(--primary)' }} />
            음성 폴더 생성
          </div>
          <button type="button" className="studio-btn is-icon" disabled={saving} onClick={() => !saving && onClose()}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <form id="voice-folder-create-form" onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {siteOptions.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>사이트 (선택)</label>
                <select
                  className="studio-select"
                  value={siteCode}
                  onChange={(e) => setSiteCode(e.target.value)}
                >
                  <option value="">공통 / 사이트 미지정</option>
                  {siteOptions.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                폴더 경로 <span style={{ color: 'var(--err-fg)' }}>*</span>
              </label>
              <input
                type="text"
                autoFocus
                className="studio-input mono"
                placeholder="예: sound/gs_event 또는 gs_notice"
                value={recordDir}
                onChange={(e) => setRecordDir(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>설명 (선택)</label>
              <input
                type="text"
                className="studio-input"
                placeholder="예: 2026 연말 휴일 안내 멘트 모음"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </form>

          {/* Existing local folders management (outside create form so Enter inside delete input never submits folder creation) */}
            {localFolders.length > 0 && (
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                  생성된 로컬 폴더 ({localFolders.length})
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 150, overflowY: 'auto' }}>
                  {localFolders.map((lf) => (
                    <div
                      key={lf.record_dir}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 9px',
                        borderRadius: 8,
                        background: 'var(--surface-alt)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className="mono" style={{ fontSize: 12, fontWeight: 700 }}>
                          {lf.record_dir}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          {lf.site_name ? `${lf.site_name} · ` : ''}음성 {lf.file_count}건
                          {lf.description ? ` · ${lf.description}` : ''}
                        </div>
                      </div>
                      {lf.id != null && lf.file_count === 0 && (
                        <button
                          type="button"
                          className="studio-btn is-sm is-icon"
                          style={{ color: 'var(--err-fg)' }}
                          title="빈 로컬 폴더 삭제"
                          onClick={() => {
                            setDeletingFolder(lf);
                            setDeleteTyped('');
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {deletingFolder && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'var(--err-bg)',
                  border: '1px solid var(--err-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--err-fg)' }}>
                  폴더 <span className="mono">{deletingFolder.record_dir}</span> 삭제 확인
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text)' }}>
                  계속하려면 아래 입력창에 <strong>삭제한다</strong>를 입력하세요.
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ flex: 1, height: 30, fontSize: 12 }}
                    placeholder="삭제한다"
                    value={deleteTyped}
                    onChange={(e) => setDeleteTyped(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.nativeEvent.isComposing &&
                        deleteTyped.trim() === '삭제한다' &&
                        !saving
                      ) {
                        e.preventDefault();
                        handleDeleteLocalFolder();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    onClick={() => {
                      setDeletingFolder(null);
                      setDeleteTyped('');
                    }}
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{
                      background: deleteTyped.trim() === '삭제한다' ? 'var(--err-fg)' : undefined,
                      color: deleteTyped.trim() === '삭제한다' ? '#fff' : undefined,
                    }}
                    disabled={saving || deleteTyped.trim() !== '삭제한다'}
                    onClick={handleDeleteLocalFolder}
                  >
                    폴더 삭제
                  </button>
                </div>
              </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="studio-btn" onClick={() => !saving && onClose()} disabled={saving}>
            취소
          </button>
          <button
            type="submit"
            form="voice-folder-create-form"
            className="studio-btn is-primary"
            disabled={saving || !recordDir.trim()}
          >
            <FolderPlus size={13} />
            {saving ? '생성 중...' : '폴더 생성'}
          </button>
        </div>
      </div>
    </div>
  );
};
