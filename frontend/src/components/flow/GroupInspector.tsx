import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Link2,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react';
import {
  ScenarioEdgeDto,
  ScenarioGroupMeta,
  ScenarioNodeDto,
  ValidationWarningDto,
} from '../../types/studio';
import { EditorMasterPickers, NodeInspector } from './NodeInspector';

interface GroupInspectorProps {
  siteCode: number;
  group: ScenarioGroupMeta;
  allNodes: ScenarioNodeDto[];
  allEdges: ScenarioEdgeDto[];
  allWarnings: ValidationWarningDto[];
  compiledForms: Record<string, string>;
  masters: EditorMasterPickers;
  readOnly?: boolean;
  width?: number;
  onResizeStart?: (e: React.MouseEvent) => void;
  onResizeReset?: () => void;
  initialMemberKey?: string | null;
  onToggleCollapse?: (groupId: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onUngroup: (groupId: string) => void;
  onDuplicateGroup: (groupId: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onSaveAsPreset: (nodeKeys: string[], defaultName?: string) => void;
  onUpdateNode: (nodeKey: string, nextNode: ScenarioNodeDto, label?: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onToggleEdgeEnabled: (edge: ScenarioEdgeDto) => void;
  onDeleteEdge: (edgeId: string) => void;
  onAddInternalEdge: (sourceKey: string, targetKey: string) => void;
  onAddQuickHolidayBranch?: (node: ScenarioNodeDto) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onFocusNode: (nodeKey: string) => void;
  onJumpScenario: (fileName: string) => void;
  onClose: () => void;
}

export const GroupInspector: React.FC<GroupInspectorProps> = ({
  siteCode,
  group,
  allNodes,
  allEdges,
  allWarnings,
  compiledForms,
  masters,
  readOnly = false,
  width = 308,
  onResizeStart,
  onResizeReset,
  initialMemberKey = null,
  onToggleCollapse,
  onRenameGroup,
  onUngroup,
  onDuplicateGroup,
  onDeleteGroup,
  onSaveAsPreset,
  onUpdateNode,
  onSelectEdge,
  onToggleEdgeEnabled,
  onDeleteEdge,
  onAddInternalEdge,
  onAddQuickHolidayBranch,
  onPlayVoice,
  onFocusNode,
  onJumpScenario,
  onClose,
}) => {
  const [nameDraft, setNameDraft] = useState(group.name);
  const [activeMemberKey, setActiveMemberKey] = useState<string | null>(initialMemberKey);
  const [internalOpen, setInternalOpen] = useState(false);
  const [externalOpen, setExternalOpen] = useState(false);
  const [addSrcKey, setAddSrcKey] = useState('');
  const [addDstKey, setAddDstKey] = useState('');

  useEffect(() => {
    setNameDraft(group.name);
  }, [group.id, group.name]);

  useEffect(() => {
    setActiveMemberKey(initialMemberKey || null);
    setInternalOpen(false);
    setExternalOpen(false);
  }, [group.id, initialMemberKey]);

  const memberSet = useMemo(() => new Set(group.nodeKeys), [group.nodeKeys]);

  const members = useMemo(
    () =>
      group.nodeKeys
        .map((k) => allNodes.find((n) => n.key === k))
        .filter((n): n is ScenarioNodeDto => Boolean(n)),
    [group.nodeKeys, allNodes]
  );

  useEffect(() => {
    if (members.length >= 2) {
      setAddSrcKey((prev) => (memberSet.has(prev) ? prev : members[0].key));
      setAddDstKey((prev) => (memberSet.has(prev) ? prev : members[1].key));
    }
  }, [members, memberSet]);

  const internalEdges = useMemo(
    () => allEdges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target)),
    [allEdges, memberSet]
  );

  const externalEdges = useMemo(
    () =>
      allEdges.filter(
        (e) =>
          (memberSet.has(e.source) && !memberSet.has(e.target)) ||
          (!memberSet.has(e.source) && memberSet.has(e.target))
      ),
    [allEdges, memberSet]
  );

  const warningsByNode = useMemo(() => {
    const map: Record<string, ValidationWarningDto[]> = {};
    for (const w of allWarnings) {
      if (w.node_key && memberSet.has(w.node_key) && w.code !== 'ORPHAN_NODE') {
        map[w.node_key] = [...(map[w.node_key] || []), w];
      }
    }
    return map;
  }, [allWarnings, memberSet]);

  const activeMember = useMemo(
    () => (activeMemberKey ? members.find((m) => m.key === activeMemberKey) || null : null),
    [activeMemberKey, members]
  );

  // Drill-in view: edit any member node with full NodeInspector without ungrouping!
  if (activeMember) {
    const memberOutgoing = allEdges.filter((e) => e.source === activeMember.key);
    const memberWarnings = allWarnings.filter((w) => w.node_key === activeMember.key);
    return (
      <NodeInspector
        siteCode={siteCode}
        node={activeMember}
        outgoingEdges={memberOutgoing}
        warnings={memberWarnings}
        compiledFormVxml={compiledForms[activeMember.key] || null}
        masters={masters}
        readOnly={readOnly}
        width={width}
        onResizeStart={onResizeStart}
        onResizeReset={onResizeReset}
        groupBackBanner={{ groupName: group.name, onBack: () => setActiveMemberKey(null) }}
        onUpdateNode={onUpdateNode}
        onDuplicateNode={() => {}}
        onDeleteNode={() => {}}
        onSelectEdge={onSelectEdge}
        onAddQuickHolidayBranch={onAddQuickHolidayBranch}
        onClose={onClose}
        onPlayVoice={onPlayVoice}
        onFocusNode={(k) => {
          if (memberSet.has(k)) setActiveMemberKey(k);
          else onFocusNode(k);
        }}
        onJumpScenario={onJumpScenario}
      />
    );
  }

  return (
    <aside
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: `min(${width}px, 100%)`,
        zIndex: 25,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--surface)',
        borderLeft: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        overflow: 'visible',
      }}
    >
      {onResizeStart && (
        <div
          className="wise-resize-handle is-left"
          role="separator"
          aria-orientation="vertical"
          aria-label="속성창 너비 조절"
          title="드래그하여 너비 조절 (더블클릭으로 기본 폭 복원)"
          onMouseDown={onResizeStart}
          onDoubleClick={onResizeReset}
        />
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Header */}
      <div
        style={{
          padding: '11px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          background: 'var(--surface-alt)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className="pill pill-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Layers size={11} />
            그룹
          </span>
          <span className="mono" style={{ fontWeight: 800, fontSize: 13 }}>
            {members.length}노드
          </span>
          {readOnly && (
            <span className="pill pill-muted" style={{ fontSize: 10, padding: '1px 6px' }}>
              <Lock size={9} />
              조회
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {onToggleCollapse && (
            <button
              type="button"
              className="studio-btn is-icon"
              title={group.collapsed ? '그룹 펼치기' : '그룹 접기'}
              onClick={() => onToggleCollapse(group.id)}
            >
              {group.collapsed ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
            </button>
          )}
          {!readOnly && (
            <>
              <button
                type="button"
                className="studio-btn is-icon"
                title="프리셋으로 저장"
                onClick={() => onSaveAsPreset(group.nodeKeys, group.name)}
              >
                <BookmarkPlus size={14} />
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                title="그룹 해제"
                onClick={() => onUngroup(group.id)}
              >
                <Ungroup size={14} />
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                title="그룹 복제 (Ctrl+D)"
                onClick={() => onDuplicateGroup(group.id)}
              >
                <Copy size={14} />
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                style={{ color: 'var(--err-fg)' }}
                title="그룹 전체 삭제 (Del)"
                onClick={() => onDeleteGroup(group.id)}
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
          <button type="button" className="studio-btn is-icon" onClick={onClose} title="닫기 (Esc)">
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Group Name */}
        <section>
          <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
            그룹 이름
          </label>
          <input
            type="text"
            className="studio-input"
            style={{ width: '100%' }}
            value={nameDraft}
            disabled={readOnly}
            readOnly={readOnly}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              const trimmed = nameDraft.trim();
              if (!readOnly && trimmed && trimmed !== group.name) {
                onRenameGroup(group.id, trimmed);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
            }}
            placeholder="예: 센터 운영시간 확인"
          />
        </section>

        {/* Member Nodes (click any node to edit its full properties right here) */}
        <section>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              그룹 내 세부 노드 ({members.length})
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>클릭하여 세부 편집</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {members.map((m) => {
              const warns = warningsByNode[m.key] || [];
              const summary =
                m.memo ||
                m.voices.find((v) => v.script_text)?.script_text ||
                (m.transfer_info?.dn ? `DN ${m.transfer_info.dn}` : '') ||
                (m.link_scenario ? `→ ${m.link_scenario}` : '');
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setActiveMemberKey(m.key)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                    color: 'var(--text)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="pill pill-chip" style={{ fontSize: 10, padding: '1px 6px' }}>
                        {m.kind_label}
                      </span>
                      <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>
                        #{m.key}
                      </span>
                      {warns.length > 0 && <AlertTriangle size={12} style={{ color: 'var(--warn-fg)' }} />}
                    </div>
                    {summary && (
                      <div
                        style={{
                          marginTop: 3,
                          fontSize: 11.5,
                          color: 'var(--muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {summary}
                      </div>
                    )}
                  </div>
                  <ChevronRight size={14} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                </button>
              );
            })}
          </div>
        </section>

        {/* Internal Connections Accordion (Progressive Disclosure; editing triggers Ungroup Warning) */}
        <div className="inspector-accordion">
          <button
            type="button"
            className="inspector-accordion-trigger"
            onClick={() => setInternalOpen((v) => !v)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {internalOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              그룹 내부 연결
            </span>
            <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '1px 6px' }}>
              {internalEdges.length}건
            </span>
          </button>
          {internalOpen && (
            <div className="inspector-accordion-body">
              {!readOnly && (
                <div style={{ fontSize: 11, color: 'var(--warn-fg)', display: 'flex', alignItems: 'center', gap: 5 }}>
                  <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                  <span>내부 연결 추가·수정·삭제 시 그룹이 해제됩니다.</span>
                </div>
              )}

              {internalEdges.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', padding: '6px 0' }}>
                  내부 연결 없음
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {internalEdges.map((e) => (
                    <div
                      key={e.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '6px 8px',
                        borderRadius: 8,
                        background: 'var(--surface-alt)',
                        border: '1px solid var(--border)',
                        opacity: e.enabled ? 1 : 0.45,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectEdge(e.id)}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--text)',
                          textAlign: 'left',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        <div className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)' }}>
                          #{e.source} → #{e.target}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--muted)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {e.label}
                        </div>
                      </button>
                      {!readOnly && (
                        <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="studio-btn is-sm is-icon"
                            style={{ width: 24, height: 24 }}
                            title={e.enabled ? '비활성화 (그룹 해제)' : '활성화 (그룹 해제)'}
                            onClick={() => onToggleEdgeEnabled(e)}
                          >
                            {e.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                          </button>
                          <button
                            type="button"
                            className="studio-btn is-sm is-icon"
                            style={{ width: 24, height: 24, color: 'var(--err-fg)' }}
                            title="연결 삭제 (그룹 해제)"
                            onClick={() => onDeleteEdge(e.id)}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {!readOnly && members.length >= 2 && (
                <div
                  style={{
                    marginTop: 4,
                    paddingTop: 8,
                    borderTop: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>내부 연결 추가</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 5 }}>
                    <select
                      className="studio-select mono"
                      style={{ height: 28, fontSize: 11, padding: '0 6px' }}
                      value={addSrcKey}
                      onChange={(e) => setAddSrcKey(e.target.value)}
                    >
                      {members.map((m) => (
                        <option key={m.key} value={m.key}>
                          #{m.key} {m.kind_label}
                        </option>
                      ))}
                    </select>
                    <ArrowRight size={12} style={{ color: 'var(--muted)' }} />
                    <select
                      className="studio-select mono"
                      style={{ height: 28, fontSize: 11, padding: '0 6px' }}
                      value={addDstKey}
                      onChange={(e) => setAddDstKey(e.target.value)}
                    >
                      {members.map((m) => (
                        <option key={m.key} value={m.key}>
                          #{m.key} {m.kind_label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    disabled={!addSrcKey || !addDstKey || addSrcKey === addDstKey}
                    onClick={() => onAddInternalEdge(addSrcKey, addDstKey)}
                  >
                    <Plus size={12} />
                    연결 추가 (그룹 해제 후 반영)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* External Connections Accordion (freely editable without ungrouping) */}
        <div className="inspector-accordion">
          <button
            type="button"
            className="inspector-accordion-trigger"
            onClick={() => setExternalOpen((v) => !v)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {externalOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              외부 연결 (입구 · 출구)
            </span>
            <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '1px 6px' }}>
              {externalEdges.length}건
            </span>
          </button>
          {externalOpen && (
            <div className="inspector-accordion-body">
              {externalEdges.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', padding: '6px 0' }}>
                  외부 연결 없음
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {externalEdges.map((e) => {
                    const isIncoming = !memberSet.has(e.source);
                    return (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => onSelectEdge(e.id)}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--surface-alt)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span
                              className={`pill ${isIncoming ? 'pill-ok' : 'pill-chip'}`}
                              style={{ fontSize: 9.5, padding: '1px 5px' }}
                            >
                              {isIncoming ? '입구' : '출구'}
                            </span>
                            <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>
                              #{e.source} → #{e.target}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              marginTop: 2,
                            }}
                          >
                            {e.label}
                          </div>
                        </div>
                        <Link2 size={12} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
    </aside>
  );
};
