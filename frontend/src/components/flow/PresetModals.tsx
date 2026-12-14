import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Network,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { ScenarioEdgeDto, ScenarioNodeDto, ScenarioPresetDto } from '../../types/studio';
import { EditorMasterPickers } from './NodeInspector';
import { PresetVisualEditorModal } from './PresetVisualEditorModal';

const PRESET_CATEGORIES = ['운영시간', '메뉴', '라우팅', '콜백', '사용자 정의'];

// =====================================================================
// 1. Save Selection / Group as Reusable Preset Modal
// =====================================================================

interface SavePresetModalProps {
  nodes: ScenarioNodeDto[];
  edges: ScenarioEdgeDto[];
  existingPresets: ScenarioPresetDto[];
  defaultName?: string;
  onSaved: (preset: ScenarioPresetDto) => void;
  onClose: () => void;
}

export const SavePresetModal: React.FC<SavePresetModalProps> = ({
  nodes,
  edges,
  existingPresets,
  defaultName = '',
  onSaved,
  onClose,
}) => {
  const [overwriteId, setOverwriteId] = useState<string>('');
  const [name, setName] = useState(defaultName);
  const [category, setCategory] = useState('사용자 정의');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelectOverwrite = (idStr: string) => {
    setOverwriteId(idStr);
    if (!idStr) return;
    const hit = existingPresets.find((p) => String(p.id) === idStr);
    if (hit) {
      setName(hit.name);
      setCategory(hit.category || '사용자 정의');
      setDescription(hit.description || '');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('프리셋 이름을 입력하세요.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Normalize coordinates relative to top-left (0, 0) for clean placement anywhere
      const minX = Math.min(...nodes.map((n) => n.x));
      const minY = Math.min(...nodes.map((n) => n.y));
      const normalizedNodes = nodes.map((n) => ({
        ...JSON.parse(JSON.stringify(n)),
        x: Math.round(n.x - minX),
        y: Math.round(n.y - minY),
        raw_xml: '',
      }));
      const keySet = new Set(nodes.map((n) => n.key));
      const internalEdges = edges
        .filter((ed) => keySet.has(ed.source) && keySet.has(ed.target))
        .map((ed) => ({ ...JSON.parse(JSON.stringify(ed)), points: [] }));

      const res = overwriteId
        ? await api.updatePreset(Number(overwriteId), {
            name: trimmed,
            description: description.trim(),
            category,
            nodes: normalizedNodes,
            edges: internalEdges,
          })
        : await api.createPreset({
            name: trimmed,
            description: description.trim(),
            category,
            nodes: normalizedNodes,
            edges: internalEdges,
          });
      onSaved(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '프리셋 저장 실패');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <BookmarkPlus size={16} style={{ color: 'var(--primary)' }} />
            프리셋으로 저장
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="pill pill-chip mono">노드 {nodes.length}개</span>
              <span className="pill pill-muted mono">
                내부 연결 {edges.filter((ed) => nodes.some((n) => n.key === ed.source) && nodes.some((n) => n.key === ed.target)).length}개
              </span>
            </div>

            {existingPresets.length > 0 && (
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  저장 대상
                </label>
                <select
                  className="studio-select"
                  style={{ width: '100%' }}
                  value={overwriteId}
                  onChange={(e) => handleSelectOverwrite(e.target.value)}
                >
                  <option value="">새 프리셋으로 저장</option>
                  {existingPresets.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      덮어쓰기: {p.name} ({p.node_count}노드)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                프리셋 이름 *
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="예: 센터 운영시간 표준 흐름"
                autoFocus
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                카테고리
              </label>
              <select
                className="studio-select"
                style={{ width: '100%' }}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {PRESET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                설명
              </label>
              <textarea
                className="studio-input"
                rows={2}
                style={{ width: '100%', height: 'auto', padding: 8 }}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="이 프리셋의 용도나 흐름을 간단히 메모하세요."
              />
            </div>

            {error && <div className="pill pill-err" style={{ borderRadius: 8 }}>{error}</div>}
          </div>
          <div className="modal-footer">
            <button type="button" className="studio-btn" onClick={onClose}>
              취소
            </button>
            <button type="submit" className="studio-btn is-primary" disabled={saving}>
              <Save size={13} />
              {saving ? '저장 중...' : overwriteId ? '덮어쓰기 저장' : '프리셋 저장'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// =====================================================================
// 2. Preset Manager & Editor Modal
// =====================================================================

interface PresetManagerModalProps {
  presets: ScenarioPresetDto[];
  isEditMode: boolean;
  siteCode: number;
  masters: EditorMasterPickers;
  dnisList: string[];
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onRefresh: () => Promise<void>;
  onInsertPreset?: (preset: ScenarioPresetDto) => void;
  onClose: () => void;
}

export const PresetManagerModal: React.FC<PresetManagerModalProps> = ({
  presets,
  isEditMode,
  siteCode,
  masters,
  dnisList,
  onPlayVoice,
  onRefresh,
  onInsertPreset,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<number | null>(presets[0]?.id ?? null);
  const [visualEditorTarget, setVisualEditorTarget] = useState<{ mode: 'create' } | { mode: 'edit'; preset: ScenarioPresetDto } | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [catDraft, setCatDraft] = useState('사용자 정의');
  const [descDraft, setDescDraft] = useState('');
  const [nodesDraft, setNodesDraft] = useState<ScenarioNodeDto[]>([]);
  const [edgesDraft, setEdgesDraft] = useState<ScenarioEdgeDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const selected = presets.find((p) => p.id === selectedId) || presets[0] || null;

  useEffect(() => {
    if (!selected) {
      setNameDraft('');
      setDescDraft('');
      setNodesDraft([]);
      setEdgesDraft([]);
      return;
    }
    setSelectedId(selected.id);
    setNameDraft(selected.name);
    setCatDraft(selected.category || '사용자 정의');
    setDescDraft(selected.description || '');
    setNodesDraft(JSON.parse(JSON.stringify(selected.nodes || [])));
    setEdgesDraft(JSON.parse(JSON.stringify(selected.edges || [])));
    setMsg(null);
  }, [selected?.id, selected?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    if (!selected) return;
    if (!nameDraft.trim()) {
      setMsg({ tone: 'err', text: '프리셋 이름을 입력하세요.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api.updatePreset(selected.id, {
        name: nameDraft.trim(),
        category: catDraft,
        description: descDraft.trim(),
        nodes: nodesDraft,
        edges: edgesDraft,
      });
      await onRefresh();
      setMsg({ tone: 'ok', text: '프리셋이 저장되었습니다.' });
    } catch (err) {
      setMsg({ tone: 'err', text: err instanceof Error ? err.message : '저장 실패' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!selected) return;
    if (!window.confirm(`프리셋 "${selected.name}"을(를) 삭제할까요?`)) return;
    setBusy(true);
    try {
      await api.deletePreset(selected.id);
      await onRefresh();
      setSelectedId(null);
    } catch (err) {
      setMsg({ tone: 'err', text: err instanceof Error ? err.message : '삭제 실패' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card is-wide" style={{ maxWidth: 860, height: 'min(78vh, 640px)' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <Sparkles size={16} style={{ color: 'var(--primary)' }} />
            프리셋 관리 · 편집 ({presets.length}개)
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          {/* Left Preset List */}
          <div
            style={{
              width: 248,
              flexShrink: 0,
              borderRight: '1px solid var(--border)',
              background: 'var(--surface-alt)',
              overflowY: 'auto',
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <button
              type="button"
              className="studio-btn is-sm is-primary"
              style={{ width: '100%', justifyContent: 'center', height: 32, fontWeight: 700 }}
              onClick={() => setVisualEditorTarget({ mode: 'create' })}
            >
              <Plus size={13} />
              새 커스텀 프리셋 만들기
            </button>

            {presets.length === 0 && (
              <div style={{ padding: 14, fontSize: 12, color: 'var(--muted)', textAlign: 'center' }}>
                저장된 프리셋이 없습니다.
              </div>
            )}
            {presets.map((p) => {
              const active = selected?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: active ? '1px solid var(--primary)' : '1px solid transparent',
                    background: active ? 'var(--chip-bg)' : 'var(--surface)',
                    color: active ? 'var(--chip-fg)' : 'var(--text)',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}
                    </span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--muted)', flexShrink: 0 }}>
                      {p.node_count}노드
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3 }}>
                    <span className="pill pill-muted" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                      {p.category}
                    </span>
                    {p.is_builtin && (
                      <span className="pill pill-chip" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                        기본
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Preset Detail Editor */}
          <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {!selected ? (
              <div style={{ color: 'var(--muted)', textAlign: 'center', padding: 32 }}>
                좌측에서 편집할 프리셋을 선택하세요.
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                      프리셋 이름
                    </label>
                    <input
                      type="text"
                      className="studio-input"
                      style={{ width: '100%' }}
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                      카테고리
                    </label>
                    <select
                      className="studio-select"
                      style={{ width: '100%' }}
                      value={catDraft}
                      onChange={(e) => setCatDraft(e.target.value)}
                    >
                      {PRESET_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    설명
                  </label>
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%' }}
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value)}
                  />
                </div>

                {/* Preset Nodes inline editor */}
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                    포함 노드 ({nodesDraft.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {nodesDraft.map((n, idx) => (
                      <div
                        key={`${n.key}-${idx}`}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: n.tablekind === 6 ? '110px 1fr 96px' : '110px 1fr',
                          gap: 6,
                          alignItems: 'center',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--surface-alt)',
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <span className="pill pill-chip" style={{ fontSize: 10, padding: '1px 6px' }}>
                            {n.kind_label}
                          </span>
                        </div>
                        <input
                          type="text"
                          className="studio-input"
                          style={{ height: 28, fontSize: 12 }}
                          value={n.memo || ''}
                          placeholder="노드 메모"
                          onChange={(e) => {
                            const val = e.target.value;
                            setNodesDraft((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, memo: val } : item))
                            );
                          }}
                        />
                        {n.tablekind === 6 && (
                          <input
                            type="text"
                            className="studio-input mono"
                            style={{ height: 28, fontSize: 11.5 }}
                            value={n.transfer_info?.dn || ''}
                            placeholder="전환 DN"
                            onChange={(e) => {
                              const val = e.target.value;
                              setNodesDraft((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, transfer_info: { ...(item.transfer_info || {}), dn: val } }
                                    : item
                                )
                              );
                            }}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Preset Edges inline editor (e.g. Time ranges 09001800, 12001300) */}
                {edgesDraft.length > 0 && (
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                      내부 분기 ({edgesDraft.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {edgesDraft.map((ed, idx) => (
                        <div
                          key={`${ed.id}-${idx}`}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '92px 110px 1fr',
                            gap: 6,
                            alignItems: 'center',
                            padding: '5px 8px',
                            borderRadius: 8,
                            background: 'var(--surface-alt)',
                            border: '1px solid var(--border)',
                          }}
                        >
                          <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                            #{ed.source} → #{ed.target}
                          </span>
                          <input
                            type="text"
                            className="studio-input mono"
                            style={{ height: 26, fontSize: 11 }}
                            value={ed.tag_value || ''}
                            placeholder="값(예: 09001800)"
                            onChange={(e) => {
                              const val = e.target.value;
                              setEdgesDraft((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, tag_value: val } : item))
                              );
                            }}
                          />
                          <input
                            type="text"
                            className="studio-input"
                            style={{ height: 26, fontSize: 11.5 }}
                            value={ed.text || ed.label || ''}
                            placeholder="분기 라벨"
                            onChange={(e) => {
                              const val = e.target.value;
                              setEdgesDraft((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, text: val, label: val } : item))
                              );
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {msg && (
                  <div className={`pill ${msg.tone === 'ok' ? 'pill-ok' : 'pill-err'}`} style={{ borderRadius: 8 }}>
                    {msg.text}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div>
            {selected && (
              <button
                type="button"
                className="studio-btn"
                style={{ color: 'var(--err-fg)' }}
                disabled={busy}
                onClick={handleDelete}
              >
                <Trash2 size={13} />
                삭제
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {selected && (
              <button
                type="button"
                className="studio-btn"
                onClick={() =>
                  setVisualEditorTarget({
                    mode: 'edit',
                    preset: {
                      ...selected,
                      name: nameDraft.trim() || selected.name,
                      category: catDraft,
                      description: descDraft.trim(),
                      nodes: nodesDraft,
                      edges: edgesDraft,
                    },
                  })
                }
              >
                <Network size={13} />
                비주얼 흐름 편집
              </button>
            )}
            {selected && isEditMode && onInsertPreset && (
              <button
                type="button"
                className="studio-btn"
                onClick={() => {
                  onInsertPreset({
                    ...selected,
                    name: nameDraft.trim() || selected.name,
                    nodes: nodesDraft,
                    edges: edgesDraft,
                  });
                  onClose();
                }}
              >
                <Plus size={13} />
                캔버스에 추가
              </button>
            )}
            {selected && (
              <button type="button" className="studio-btn is-primary" disabled={busy} onClick={handleSave}>
                <Save size={13} />
                {busy ? '저장 중...' : '변경 저장'}
              </button>
            )}
            <button type="button" className="studio-btn" onClick={onClose}>
              닫기
            </button>
          </div>
        </div>
      </div>

      {/* Embedded Visual Popup Editor for Creating / Editing Custom Presets */}
      {visualEditorTarget && (
        <PresetVisualEditorModal
          preset={visualEditorTarget.mode === 'edit' ? visualEditorTarget.preset : null}
          siteCode={siteCode}
          masters={masters}
          dnisList={dnisList}
          onPlayVoice={onPlayVoice}
          onSaved={async (saved) => {
            setVisualEditorTarget(null);
            setSelectedId(saved.id);
            setNameDraft(saved.name);
            setCatDraft(saved.category || '사용자 정의');
            setDescDraft(saved.description || '');
            setNodesDraft(JSON.parse(JSON.stringify(saved.nodes || [])));
            setEdgesDraft(JSON.parse(JSON.stringify(saved.edges || [])));
            await onRefresh();
            setMsg({ tone: 'ok', text: `프리셋 "${saved.name}" 저장 완료` });
          }}
          onClose={() => setVisualEditorTarget(null)}
        />
      )}
    </div>
  );
};

// =====================================================================
// 3. Group Ungroup Warning Confirmation Modal (Internal Connection Guard)
// =====================================================================

interface GroupUngroupConfirmModalProps {
  groupName: string;
  actionSummary: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const GroupUngroupConfirmModal: React.FC<GroupUngroupConfirmModalProps> = ({
  groupName,
  actionSummary,
  onConfirm,
  onCancel,
}) => (
  <div className="modal-backdrop" onClick={onCancel}>
    <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: 'var(--warn-fg)' }}>
          <AlertTriangle size={16} />
          그룹 해제 확인
        </div>
        <button type="button" className="studio-btn is-icon" onClick={onCancel}>
          <X size={15} />
        </button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, lineHeight: 1.55 }}>
        <div>
          그룹 <strong>"{groupName}"</strong> 내부의 연결 상태를 변경하면 <strong>그룹이 해제</strong>됩니다.
        </div>
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            background: 'var(--surface-alt)',
            border: '1px solid var(--border)',
            fontSize: 12,
            color: 'var(--muted)',
          }}
        >
          반영할 변경: <strong style={{ color: 'var(--text)' }}>{actionSummary}</strong>
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
          그룹을 해제하고 수정사항을 반영하시겠습니까?
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="studio-btn" onClick={onCancel}>
          취소
        </button>
        <button type="button" className="studio-btn is-primary" onClick={onConfirm}>
          확인 (그룹 해제 후 반영)
        </button>
      </div>
    </div>
  </div>
);
