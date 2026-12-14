import React, { useMemo, useState } from 'react';
import { CopyPlus, FilePlus2, FolderPlus, Info, Save, X } from 'lucide-react';
import { api } from '../../api/client';
import {
  ScenarioDetailDto,
  ScenarioPresetDto,
  ScenarioTreeGroup,
  ScenarioTreeItem,
  ScenarioTreeResponse,
  ScenarioTreeSite,
} from '../../types/studio';

function suggestNextScenarioCode(tree: ScenarioTreeResponse | null, siteCode: number): number {
  const site = tree?.sites.find((s) => s.site_code === siteCode);
  if (!site) return 1;
  let maxCode = 0;
  for (const g of site.groups) {
    for (const sc of g.scenarios) {
      if (sc.scenario_code > maxCode) maxCode = sc.scenario_code;
    }
  }
  return maxCode + 1;
}

// =====================================================================
// 1. Create New Local Scenario Modal
// =====================================================================

interface CreateScenarioModalProps {
  tree: ScenarioTreeResponse | null;
  presets: ScenarioPresetDto[];
  initialSite?: ScenarioTreeSite;
  initialGroup?: ScenarioTreeGroup;
  onCreated: (detail: ScenarioDetailDto, chosenPreset: ScenarioPresetDto | null) => void;
  onClose: () => void;
}

export const CreateScenarioModal: React.FC<CreateScenarioModalProps> = ({
  tree,
  presets,
  initialSite,
  initialGroup,
  onCreated,
  onClose,
}) => {
  const defaultSite = initialSite || tree?.sites[0];
  const [siteCode, setSiteCode] = useState<number>(defaultSite?.site_code ?? 1);
  const [groupName, setGroupName] = useState<string>(initialGroup?.group_name || defaultSite?.groups[0]?.group_name || '로컬 시나리오');
  const [scenarioCode, setScenarioCode] = useState<string>(String(suggestNextScenarioCode(tree, defaultSite?.site_code ?? 1)));
  const [scenarioName, setScenarioName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [presetId, setPresetId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSiteObj = useMemo(
    () => tree?.sites.find((s) => s.site_code === siteCode) || null,
    [tree, siteCode]
  );

  const handleSiteChange = (nextSite: number) => {
    setSiteCode(nextSite);
    setScenarioCode(String(suggestNextScenarioCode(tree, nextSite)));
    const sObj = tree?.sites.find((s) => s.site_code === nextSite);
    if (sObj?.groups[0]) setGroupName(sObj.groups[0].group_name);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numCode = Number(scenarioCode);
    if (!Number.isInteger(numCode) || numCode <= 0) {
      setError('유효한 시나리오 번호(양의 정수)를 입력하세요.');
      return;
    }
    if (!scenarioName.trim()) {
      setError('시나리오 이름을 입력하세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const grpObj = selectedSiteObj?.groups.find((g) => g.group_name === groupName.trim());
      const created = await api.createLocalScenario({
        site_code: siteCode,
        scenario_code: numCode,
        scenario_name: scenarioName.trim(),
        description: description.trim(),
        group_code: grpObj?.group_code ?? 0,
        group_name: groupName.trim() || '로컬 시나리오',
        site_name: selectedSiteObj?.site_name || `사이트 ${siteCode}`,
      });
      const chosenPreset = presetId ? presets.find((p) => String(p.id) === presetId) || null : null;
      onCreated(created, chosenPreset);
    } catch (err) {
      setError(err instanceof Error ? err.message : '시나리오 생성 실패');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <FilePlus2 size={16} style={{ color: 'var(--primary)' }} />
            새 시나리오 생성
          </div>
          <button type="button" className="studio-btn is-icon" disabled={busy} onClick={() => !busy && onClose()}>
            <X size={15} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  사이트
                </label>
                <select
                  className="studio-select"
                  style={{ width: '100%' }}
                  value={siteCode}
                  onChange={(e) => handleSiteChange(Number(e.target.value))}
                >
                  {(tree?.sites || []).map((s) => (
                    <option key={s.site_code} value={s.site_code}>
                      [{s.site_code}] {s.site_name}
                    </option>
                  ))}
                  {(!tree || tree.sites.length === 0) && <option value={1}>[1] 기본 사이트</option>}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  시나리오 번호 *
                </label>
                <input
                  type="number"
                  min={1}
                  className="studio-input mono"
                  style={{ width: '100%' }}
                  value={scenarioCode}
                  onChange={(e) => setScenarioCode(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                파일명 미리보기
              </label>
              <div className="pill pill-chip mono" style={{ fontSize: 12 }}>
                {siteCode}-{scenarioCode || '?'}.xml
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                시나리오 이름 *
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={scenarioName}
                onChange={(e) => setScenarioName(e.target.value)}
                placeholder="예: 신규 센터 대표 인입 시나리오"
                autoFocus
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                그룹명
              </label>
              <input
                type="text"
                list="wise-create-groups"
                className="studio-input"
                style={{ width: '100%' }}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
              />
              <datalist id="wise-create-groups">
                {(selectedSiteObj?.groups || []).map((g) => (
                  <option key={g.group_code} value={g.group_name} />
                ))}
              </datalist>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                시작 프리셋 (선택)
              </label>
              <select
                className="studio-select"
                style={{ width: '100%' }}
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
              >
                <option value="">빈 시나리오 (시작 노드만)</option>
                {presets.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name} ({p.node_count}노드)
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
                placeholder="시나리오 용도·변경 이력 등 메모"
              />
            </div>

            {error && <div className="pill pill-err" style={{ borderRadius: 8 }}>{error}</div>}
          </div>
          <div className="modal-footer">
            <button type="button" className="studio-btn" disabled={busy} onClick={() => !busy && onClose()}>
              취소
            </button>
            <button type="submit" className="studio-btn is-primary" disabled={busy}>
              <FilePlus2 size={13} />
              {busy ? '생성 중...' : '생성 후 편집'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// =====================================================================
// 2. Copy (Duplicate) Scenario Modal
// =====================================================================

interface CopyScenarioModalProps {
  tree: ScenarioTreeResponse | null;
  sourceSite: ScenarioTreeSite;
  sourceGroup: ScenarioTreeGroup;
  sourceItem: ScenarioTreeItem;
  serverCode: number;
  onCopied: (detail: ScenarioDetailDto) => void;
  onClose: () => void;
}

export const CopyScenarioModal: React.FC<CopyScenarioModalProps> = ({
  tree,
  sourceSite,
  sourceGroup,
  sourceItem,
  serverCode,
  onCopied,
  onClose,
}) => {
  const [targetSite, setTargetSite] = useState<number>(sourceItem.site_code);
  const [targetCode, setTargetCode] = useState<string>(String(suggestNextScenarioCode(tree, sourceItem.site_code)));
  const [groupName, setGroupName] = useState<string>(sourceGroup.group_name);
  const [scenarioName, setScenarioName] = useState<string>(`${sourceItem.scenario_name} (복사본)`);
  const [description, setDescription] = useState<string>(
    sourceItem.description || `${sourceItem.site_code}-${sourceItem.scenario_code}.xml 에서 복제됨`
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSiteObj = useMemo(
    () => tree?.sites.find((s) => s.site_code === targetSite) || sourceSite,
    [tree, targetSite, sourceSite]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numCode = Number(targetCode);
    if (!Number.isInteger(numCode) || numCode <= 0) {
      setError('유효한 대상 시나리오 번호를 입력하세요.');
      return;
    }
    if (!scenarioName.trim()) {
      setError('시나리오 이름을 입력하세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const grpObj = selectedSiteObj?.groups.find((g) => g.group_name === groupName.trim());
      const resolvedGroupCode =
        grpObj?.group_code ??
        (targetSite === sourceItem.site_code
          ? sourceGroup.group_code
          : selectedSiteObj?.groups?.[0]?.group_code ?? 0);
      const resolvedGroupName =
        groupName.trim() ||
        (targetSite === sourceItem.site_code
          ? sourceGroup.group_name
          : selectedSiteObj?.groups?.[0]?.group_name || '기본 그룹');
      const created = await api.copyLocalScenario({
        source_site_code: sourceItem.site_code,
        source_scenario_code: sourceItem.scenario_code,
        target_site_code: targetSite,
        target_scenario_code: numCode,
        scenario_name: scenarioName.trim(),
        description: description.trim(),
        group_code: resolvedGroupCode,
        group_name: resolvedGroupName,
        server_code: serverCode,
      });
      onCopied(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : '시나리오 복제 실패');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <CopyPlus size={16} style={{ color: 'var(--primary)' }} />
            시나리오 복제
          </div>
          <button type="button" className="studio-btn is-icon" disabled={busy} onClick={() => !busy && onClose()}>
            <X size={15} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 9,
                background: 'var(--surface-alt)',
                border: '1px solid var(--border)',
                fontSize: 12,
              }}
            >
              원본: <strong className="mono">{sourceItem.site_code}-{sourceItem.scenario_code}.xml</strong> · {sourceItem.scenario_name}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  대상 사이트
                </label>
                <select
                  className="studio-select"
                  style={{ width: '100%' }}
                  value={targetSite}
                  onChange={(e) => {
                    const ns = Number(e.target.value);
                    setTargetSite(ns);
                    setTargetCode(String(suggestNextScenarioCode(tree, ns)));
                    const nextSiteObj = tree?.sites.find((s) => s.site_code === ns);
                    if (ns === sourceItem.site_code) {
                      setGroupName(sourceGroup.group_name);
                    } else {
                      setGroupName(nextSiteObj?.groups?.[0]?.group_name || '기본 그룹');
                    }
                  }}
                >
                  {(tree?.sites || [sourceSite]).map((s) => (
                    <option key={s.site_code} value={s.site_code}>
                      [{s.site_code}] {s.site_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  새 번호 *
                </label>
                <input
                  type="number"
                  min={1}
                  className="studio-input mono"
                  style={{ width: '100%' }}
                  value={targetCode}
                  onChange={(e) => setTargetCode(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                시나리오 이름 *
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={scenarioName}
                onChange={(e) => setScenarioName(e.target.value)}
                autoFocus
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                그룹명
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
              />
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
              />
            </div>

            {error && <div className="pill pill-err" style={{ borderRadius: 8 }}>{error}</div>}
          </div>
          <div className="modal-footer">
            <button type="button" className="studio-btn" disabled={busy} onClick={() => !busy && onClose()}>
              취소
            </button>
            <button type="submit" className="studio-btn is-primary" disabled={busy}>
              <CopyPlus size={13} />
              {busy ? '복제 중...' : '복제본 생성'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// =====================================================================
// 3. Scenario Properties Modal (View & Edit Name / Group / Description)
// =====================================================================

interface ScenarioPropertiesModalProps {
  siteName: string;
  groupName: string;
  item: {
    site_code: number;
    scenario_code: number;
    file_name: string;
    scenario_name: string;
    description?: string;
    is_local_draft?: boolean;
    has_local_draft?: boolean;
    node_count?: number;
    edge_count?: number;
  };
  readOnly?: boolean;
  onSaved: (updated: { scenario_name: string; description: string; group_name: string }) => void;
  onClose: () => void;
}

export const ScenarioPropertiesModal: React.FC<ScenarioPropertiesModalProps> = ({
  siteName,
  groupName,
  item,
  readOnly = false,
  onSaved,
  onClose,
}) => {
  const [name, setName] = useState(item.scenario_name || '');
  const [grpName, setGrpName] = useState(groupName || '');
  const [desc, setDesc] = useState(item.description || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (!name.trim()) {
      setError('시나리오 이름을 입력하세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateLocalProperties(item.site_code, item.scenario_code, {
        scenario_name: name.trim(),
        description: desc.trim(),
        group_name: grpName.trim() || groupName,
      });
      onSaved({
        scenario_name: res.scenario_name,
        description: res.description,
        group_name: res.group_name,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '프로퍼티 저장 실패');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <Info size={16} style={{ color: 'var(--primary)' }} />
            시나리오 프로퍼티 · <span className="mono">{item.file_name}</span>
          </div>
          <button type="button" className="studio-btn is-icon" disabled={busy} onClick={() => !busy && onClose()}>
            <X size={15} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <span className="pill pill-chip mono">{item.file_name}</span>
              <span className="pill pill-muted">{siteName}</span>
              <span className={`pill ${item.is_local_draft || item.has_local_draft ? 'pill-warn' : 'pill-ok'}`}>
                {item.is_local_draft ? '로컬 신규' : item.has_local_draft ? '로컬 초안 보유' : 'DS 원본'}
              </span>
              {item.node_count != null && (
                <span className="pill pill-muted mono">
                  노드 {item.node_count}
                  {item.edge_count != null ? ` · 분기 ${item.edge_count}` : ''}
                </span>
              )}
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                시나리오 이름 *
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={readOnly}
                autoFocus={!readOnly}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                그룹명
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={grpName}
                onChange={(e) => setGrpName(e.target.value)}
                disabled={readOnly}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                설명
              </label>
              <textarea
                className="studio-input"
                rows={3}
                style={{ width: '100%', height: 'auto', padding: 8 }}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                disabled={readOnly}
                placeholder="시나리오 설명 또는 운영 메모를 입력하세요."
              />
            </div>

            {error && <div className="pill pill-err" style={{ borderRadius: 8 }}>{error}</div>}
          </div>
          <div className="modal-footer">
            <button type="button" className="studio-btn" disabled={busy} onClick={() => !busy && onClose()}>
              {readOnly ? '닫기' : '취소'}
            </button>
            {!readOnly && (
              <button type="submit" className="studio-btn is-primary" disabled={busy}>
                <Save size={13} />
                {busy ? '저장 중...' : '저장'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

// =====================================================================
// 4. Create / Rename Local Scenario Group Modal (#2)
// =====================================================================

interface ScenarioGroupModalProps {
  tree: ScenarioTreeResponse | null;
  initialSite?: ScenarioTreeSite;
  editingGroup?: { site: ScenarioTreeSite; group: ScenarioTreeGroup } | null;
  onSaved: (res: { site_code: number; group_code: number; group_name: string }) => void;
  onClose: () => void;
}

export const ScenarioGroupModal: React.FC<ScenarioGroupModalProps> = ({
  tree,
  initialSite,
  editingGroup = null,
  onSaved,
  onClose,
}) => {
  const defaultSite = editingGroup?.site || initialSite || tree?.sites[0];
  const [siteCode, setSiteCode] = useState<number>(defaultSite?.site_code ?? 1);
  const [groupName, setGroupName] = useState<string>(editingGroup?.group.group_name || '');
  const [description, setDescription] = useState<string>(editingGroup?.group.description || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = groupName.trim();
    if (!trimmed) {
      setError('그룹 이름을 입력하세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (editingGroup) {
        const res = await api.renameLocalGroup(
          editingGroup.site.site_code,
          editingGroup.group.group_code,
          { group_name: trimmed, description: description.trim() }
        );
        onSaved(res);
      } else {
        const siteObj = tree?.sites.find((s) => s.site_code === siteCode);
        const res = await api.createLocalGroup({
          site_code: siteCode,
          group_name: trimmed,
          site_name: siteObj?.site_name || `사이트 ${siteCode}`,
          description: description.trim(),
        });
        onSaved(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '그룹 저장 실패');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <FolderPlus size={16} style={{ color: 'var(--primary)' }} />
            {editingGroup ? '시나리오 그룹 수정' : '새 시나리오 그룹 생성'}
          </div>
          <button type="button" className="studio-btn is-icon" disabled={busy} onClick={() => !busy && onClose()}>
            <X size={15} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                소속 사이트
              </label>
              <select
                className="studio-select"
                style={{ width: '100%' }}
                disabled={Boolean(editingGroup)}
                value={siteCode}
                onChange={(e) => setSiteCode(Number(e.target.value))}
              >
                {(tree?.sites || []).map((s) => (
                  <option key={s.site_code} value={s.site_code}>
                    [{s.site_code}] {s.site_name}
                  </option>
                ))}
                {(!tree || tree.sites.length === 0) && <option value={1}>[1] 기본 사이트</option>}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                그룹 이름 *
              </label>
              <input
                type="text"
                className="studio-input"
                style={{ width: '100%' }}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="예: 테스트 시나리오, 신규 캠페인"
                autoFocus
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                설명 (선택)
              </label>
              <textarea
                className="studio-input"
                rows={2}
                style={{ width: '100%', height: 'auto', padding: 8 }}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="그룹 용도 메모"
              />
            </div>

            {error && <div className="pill pill-err" style={{ borderRadius: 8 }}>{error}</div>}
          </div>
          <div className="modal-footer">
            <button type="button" className="studio-btn" disabled={busy} onClick={() => !busy && onClose()}>
              취소
            </button>
            <button type="submit" className="studio-btn is-primary" disabled={busy}>
              <FolderPlus size={13} />
              {busy ? '저장 중...' : editingGroup ? '변경 저장' : '그룹 생성'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
