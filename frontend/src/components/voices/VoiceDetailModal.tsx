import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileAudio,
  Play,
  Save,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { VoiceCatalogItem, VoiceFolderItem } from '../../types/studio';
import { useToast } from '../Toast';

interface VoiceDetailModalProps {
  voice: VoiceCatalogItem;
  folders: VoiceFolderItem[];
  onClose: () => void;
  onSavedOrDeleted: () => Promise<void> | void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onOpenScenarioNode: (siteCode: number, scenarioCode: number, nodeKey: string) => void;
}

type ConfirmAction = 'save' | 'delete' | 'discard' | null;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const VoiceDetailModal: React.FC<VoiceDetailModalProps> = ({
  voice,
  folders,
  onClose,
  onSavedOrDeleted,
  onPlayVoice,
  onOpenScenarioNode,
}) => {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  const origPath = voice.original_file_path || voice.file_path;
  const [recordDir, setRecordDir] = useState(voice.record_dir || '');
  const [fileName, setFileName] = useState(voice.file_name || '');
  const [scriptText, setScriptText] = useState(voice.script_text || '');
  const [pendingAudio, setPendingAudio] = useState<{
    name: string;
    size: number;
    base64: string;
  } | null>(null);

  const [usagesOpen, setUsagesOpen] = useState(voice.usage_count > 0);
  const [confirmMode, setConfirmMode] = useState<ConfirmAction>(null);
  const [confirmInput, setConfirmInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const folderOptions = useMemo(() => {
    const map = new Map<string, VoiceFolderItem>();
    for (const f of folders) {
      map.set(f.record_dir.toLowerCase(), f);
    }
    if (voice.record_dir && !map.has(voice.record_dir.toLowerCase())) {
      map.set(voice.record_dir.toLowerCase(), {
        id: null,
        record_dir: voice.record_dir,
        site_code: voice.site_code,
        site_name: voice.site_name || '',
        class_name: voice.record_dir,
        description: '',
        is_local_folder: false,
        file_count: 1,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.record_dir.localeCompare(b.record_dir));
  }, [folders, voice]);

  const changeSummary = useMemo(() => {
    const diffs: string[] = [];
    if (recordDir.trim() !== (voice.record_dir || '').trim()) {
      diffs.push(`폴더 변경: ${voice.record_dir || '(없음)'} → ${recordDir.trim()}`);
    }
    if (fileName.trim() !== (voice.file_name || '').trim()) {
      diffs.push(`파일명 변경: ${voice.file_name} → ${fileName.trim()}`);
    }
    if (scriptText.trim() !== (voice.script_text || '').trim()) {
      diffs.push('멘트 설명(desc) 수정');
    }
    if (pendingAudio) {
      diffs.push(`음성 파일 교체: ${pendingAudio.name} (${(pendingAudio.size / 1024).toFixed(1)} KB)`);
    }
    return diffs;
  }, [recordDir, fileName, scriptText, pendingAudio, voice]);

  const hasChanges = changeSummary.length > 0;

  const requestClose = useCallback(() => {
    if (submitting) return;
    if (hasChanges) {
      setConfirmMode('discard');
      setConfirmInput('');
      return;
    }
    onClose();
  }, [hasChanges, onClose, submitting]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (confirmMode) {
          setConfirmMode(null);
          setConfirmInput('');
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmMode, requestClose]);

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.vce') && !lower.endsWith('.wav')) {
      toast.push('warn', '.vce 또는 16-bit PCM .wav 파일만 업로드할 수 있습니다.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.push('warn', '파일 크기는 최대 8MB까지 지원합니다.');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      setPendingAudio({
        name: file.name,
        size: file.size,
        base64: arrayBufferToBase64(buf),
      });
    } catch {
      toast.push('err', '선택한 파일을 읽지 못했습니다.');
    }
  };

  const handleConfirmSave = async () => {
    if (confirmInput.trim() !== '수정한다') {
      toast.push('warn', "'수정한다'를 정확히 입력하세요.");
      return;
    }
    if (!recordDir.trim() || !fileName.trim()) {
      toast.push('warn', '폴더와 파일명을 입력하세요.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.updateVoiceItem({
        original_file_path: origPath,
        site_code: voice.site_code ?? null,
        site_name: voice.site_name || '',
        record_file_code: voice.record_file_code ?? null,
        record_dir: recordDir.trim(),
        file_name: fileName.trim(),
        script_text: scriptText.trim(),
        audio_base64: pendingAudio?.base64 ?? null,
        audio_filename: pendingAudio?.name ?? null,
        confirm_text: confirmInput.trim(),
      });
      toast.push(
        'ok',
        res.replaced_audio_bytes
          ? `음성 수정 및 오디오 교체 완료 (${res.file_path}, ${res.replaced_duration_sec}초)`
          : `음성 변경사항 저장 완료 (${res.file_path})`
      );
      await onSavedOrDeleted();
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '음성 수정 저장 실패');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (confirmInput.trim() !== '삭제한다') {
      toast.push('warn', "'삭제한다'를 정확히 입력하세요.");
      return;
    }
    setSubmitting(true);
    try {
      await api.deleteVoiceItem({
        original_file_path: origPath,
        site_code: voice.site_code ?? null,
        site_name: voice.site_name || '',
        record_file_code: voice.record_file_code ?? null,
        record_dir: voice.record_dir || '',
        file_name: voice.file_name || '',
        confirm_text: confirmInput.trim(),
      });
      toast.push('ok', `음성 '${voice.file_path}' 삭제 완료 (로컬 카탈로그)`);
      await onSavedOrDeleted();
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '음성 삭제 실패');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-esc-managed="self" onClick={requestClose}>
      <div
        className="modal-card is-wide"
        style={{ position: 'relative', maxWidth: 740 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Volume2 size={16} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>음성 세부정보</span>
            <span
              className="mono"
              style={{
                fontSize: 12,
                color: 'var(--muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {voice.file_path}
            </span>
            {voice.is_locally_modified && (
              <span className="pill pill-info" style={{ fontSize: 10, padding: '1px 6px' }}>
                로컬 수정
              </span>
            )}
            {voice.has_local_audio && (
              <span className="pill pill-ok" style={{ fontSize: 10, padding: '1px 6px' }}>
                오디오 교체됨
              </span>
            )}
            {hasChanges && (
              <span className="pill pill-warn" style={{ fontSize: 10, padding: '1px 6px' }}>
                미저장 변경
              </span>
            )}
          </div>
          <button type="button" className="studio-btn is-icon" onClick={requestClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Meta strip + instant playback */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              padding: '9px 12px',
              borderRadius: 10,
              background: 'var(--surface-alt)',
              border: '1px solid var(--border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
              <span className="pill pill-muted">{voice.site_name || (voice.site_code != null ? `Site #${voice.site_code}` : '공통')}</span>
              {voice.record_file_code != null && (
                <span className="pill pill-chip mono">@{voice.record_file_code}</span>
              )}
              <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                사용 시나리오 <strong>{voice.usage_count}건</strong>
              </span>
            </div>
            <button
              type="button"
              className="studio-btn is-sm is-primary"
              onClick={() => onPlayVoice(voice.file_path, scriptText || voice.script_text, voice.record_file_code)}
            >
              <Play size={12} fill="currentColor" />
              음성 재생
            </button>
          </div>

          {/* Edit Form (Folder / Filename / Desc / Audio Replace) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) minmax(180px, 1fr)', gap: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>폴더 (RECORD_DIR)</label>
                <select
                  className="studio-select mono"
                  disabled={!canEdit}
                  value={recordDir}
                  onChange={(e) => setRecordDir(e.target.value)}
                >
                  {folderOptions.map((f) => (
                    <option key={f.record_dir} value={f.record_dir}>
                      {f.record_dir}
                      {f.is_local_folder ? ' (새 폴더)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>파일명 (.vce)</label>
                <input
                  type="text"
                  className="studio-input mono"
                  disabled={!canEdit}
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  placeholder="예: 0001.vce"
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                멘트 설명 (RECORD_FILE_DESC)
              </label>
              <textarea
                className="studio-input"
                rows={4}
                disabled={!canEdit}
                style={{ width: '100%', height: 'auto', padding: '8px 10px', lineHeight: 1.55, resize: 'vertical' }}
                value={scriptText}
                onChange={(e) => setScriptText(e.target.value)}
                placeholder="안내 멘트 원고 또는 설명을 입력하세요."
              />
            </div>

            {/* Optional Audio File Replacement */}
            {canEdit && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>음성 파일 교체 (선택)</label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".vce,.wav,audio/wav"
                  style={{ display: 'none' }}
                  onChange={handleFileSelected}
                />
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 11px',
                    borderRadius: 9,
                    background: pendingAudio ? 'var(--chip-bg)' : 'var(--surface-alt)',
                    border: `1px dashed ${pendingAudio ? 'var(--primary)' : 'var(--border)'}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, fontSize: 12 }}>
                    <FileAudio size={15} style={{ color: pendingAudio ? 'var(--primary)' : 'var(--muted)', flexShrink: 0 }} />
                    {pendingAudio ? (
                      <div style={{ minWidth: 0 }}>
                        <div className="mono" style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {pendingAudio.name} ({(pendingAudio.size / 1024).toFixed(1)} KB)
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          저장 시 8kHz G.711 A-law .vce로 로컬 교체됩니다.
                        </div>
                      </div>
                    ) : (
                      <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                        <code className="mono">.vce</code> 또는 <code className="mono">.wav</code> 파일을 선택하면 8kHz IVR 규격으로 자동 변환해 교체합니다.
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    {pendingAudio && (
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        onClick={() => setPendingAudio(null)}
                      >
                        취소
                      </button>
                    )}
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={12} />
                      {pendingAudio ? '다시 선택' : '파일 선택'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Reverse Usage Collapsible Section */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <button
              type="button"
              onClick={() => setUsagesOpen((v) => !v)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                color: 'var(--text)',
                fontWeight: 700,
                fontSize: 12.5,
              }}
            >
              {usagesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              사용 시나리오 역추적 ({voice.usage_count}건)
            </button>

            {usagesOpen && (
              <div style={{ marginTop: 8 }}>
                {voice.usage_count === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 4px' }}>
                    현재 캐시된 시나리오에서 이 음성 파일을 참조하는 노드가 없습니다.
                  </div>
                ) : (
                  <div className="studio-table-wrap" style={{ maxHeight: 200 }}>
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>시나리오</th>
                          <th>노드</th>
                          <th>필드</th>
                          <th>메모</th>
                          <th style={{ width: 82 }}>이동</th>
                        </tr>
                      </thead>
                      <tbody>
                        {voice.usages.map((u, idx) => (
                          <tr key={idx}>
                            <td className="mono" style={{ fontWeight: 700 }}>
                              {u.file_name}
                            </td>
                            <td className="mono">
                              [{u.node_key}] {u.node_label}
                              {u.is_orphan && (
                                <span className="pill pill-muted" style={{ marginLeft: 5, fontSize: 10 }}>
                                  고아
                                </span>
                              )}
                            </td>
                            <td className="mono">{u.source_field}</td>
                            <td>{u.node_memo || '-'}</td>
                            <td>
                              <button
                                type="button"
                                className="studio-btn is-sm is-primary"
                                onClick={() => {
                                  if (hasChanges && !window.confirm('저장하지 않은 변경사항이 있습니다. 시나리오로 이동할까요?')) {
                                    return;
                                  }
                                  onClose();
                                  onOpenScenarioNode(u.site_code, u.scenario_code, u.node_key);
                                }}
                              >
                                <ExternalLink size={12} />
                                열기
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div>
            {canEdit && (
              <button
                type="button"
                className="studio-btn"
                style={{ color: 'var(--err-fg)', borderColor: 'var(--err-border)' }}
                disabled={submitting}
                onClick={() => {
                  setConfirmMode('delete');
                  setConfirmInput('');
                }}
              >
                <Trash2 size={13} />
                음성 삭제
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="studio-btn" onClick={requestClose} disabled={submitting}>
              {hasChanges ? '취소' : '닫기'}
            </button>
            {canEdit && (
              <button
                type="button"
                className="studio-btn is-primary"
                disabled={!hasChanges || submitting}
                onClick={() => {
                  setConfirmMode('save');
                  setConfirmInput('');
                }}
              >
                <Save size={13} />
                변경사항 저장
              </button>
            )}
          </div>
        </div>

        {/* Overlay Confirmation Gate (Typed Save / Typed Delete / Unsaved Changes Warning) */}
        {confirmMode && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(15, 23, 42, 0.56)',
              backdropFilter: 'blur(2px)',
              borderRadius: 'inherit',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
              zIndex: 20,
            }}
            onClick={() => {
              if (!submitting) {
                setConfirmMode(null);
                setConfirmInput('');
              }
            }}
          >
            <div
              className="studio-card"
              style={{
                width: '100%',
                maxWidth: 420,
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                boxShadow: 'var(--shadow-card)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {confirmMode === 'discard' && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 14, color: 'var(--warn-fg)' }}>
                    <AlertTriangle size={17} />
                    저장하지 않은 변경사항
                  </div>
                  <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--text)' }}>
                    수정 중인 내용이 저장되지 않았습니다. 저장하지 않고 창을 닫으시겠습니까?
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      onClick={() => setConfirmMode(null)}
                    >
                      계속 편집
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      style={{ background: 'var(--err-fg)', color: '#fff', borderColor: 'var(--err-fg)' }}
                      onClick={onClose}
                    >
                      저장 안 하고 닫기
                    </button>
                  </div>
                </>
              )}

              {confirmMode === 'save' && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 14 }}>
                    <Save size={16} style={{ color: 'var(--primary)' }} />
                    음성 변경사항 저장 확인
                  </div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.55, color: 'var(--muted)' }}>
                    {changeSummary.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                  <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                    적용하려면 아래 입력창에 <strong style={{ color: 'var(--primary)' }}>수정한다</strong>를 입력하세요.
                  </div>
                  <input
                    type="text"
                    autoFocus
                    className="studio-input"
                    placeholder="수정한다"
                    value={confirmInput}
                    onChange={(e) => setConfirmInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && confirmInput.trim() === '수정한다' && !submitting) {
                        handleConfirmSave();
                      }
                    }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      disabled={submitting}
                      onClick={() => {
                        setConfirmMode(null);
                        setConfirmInput('');
                      }}
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm is-primary"
                      disabled={submitting || confirmInput.trim() !== '수정한다'}
                      onClick={handleConfirmSave}
                    >
                      <Check size={13} />
                      {submitting ? '저장 중...' : '확인 · 저장'}
                    </button>
                  </div>
                </>
              )}

              {confirmMode === 'delete' && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 14, color: 'var(--err-fg)' }}>
                    <AlertTriangle size={17} />
                    음성 파일 삭제 확인
                  </div>
                  {voice.usage_count > 0 && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--warn-bg)',
                        border: '1px solid var(--warn-border)',
                        fontSize: 12,
                        color: 'var(--warn-fg)',
                        fontWeight: 600,
                      }}
                    >
                      주의: 현재 <strong>{voice.usage_count}개</strong> 시나리오 노드에서 참조 중인 음성입니다!
                    </div>
                  )}
                  <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                    <span className="mono" style={{ fontWeight: 700 }}>{voice.file_path}</span> 항목을 삭제하려면 아래에{' '}
                    <strong style={{ color: 'var(--err-fg)' }}>삭제한다</strong>를 입력하세요.
                  </div>
                  <input
                    type="text"
                    autoFocus
                    className="studio-input"
                    placeholder="삭제한다"
                    value={confirmInput}
                    onChange={(e) => setConfirmInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && confirmInput.trim() === '삭제한다' && !submitting) {
                        handleConfirmDelete();
                      }
                    }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      disabled={submitting}
                      onClick={() => {
                        setConfirmMode(null);
                        setConfirmInput('');
                      }}
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      style={{
                        background: confirmInput.trim() === '삭제한다' ? 'var(--err-fg)' : undefined,
                        color: confirmInput.trim() === '삭제한다' ? '#fff' : undefined,
                        borderColor: confirmInput.trim() === '삭제한다' ? 'var(--err-fg)' : undefined,
                      }}
                      disabled={submitting || confirmInput.trim() !== '삭제한다'}
                      onClick={handleConfirmDelete}
                    >
                      <Trash2 size={13} />
                      {submitting ? '삭제 중...' : '확인 · 삭제'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
