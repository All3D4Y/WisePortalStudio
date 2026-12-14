import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  ScenarioEdgeDto,
  ScenarioNodeDto,
  ValidationWarningDto,
  VoiceCatalogItem,
  VoiceFolderItem,
  VoiceRefDto,
} from '../../types/studio';
import { InlineTtsVoiceCreator } from './InlineTtsVoiceCreator';
import { MasterVariableItem, VariableInput } from './VariableInput';
import { VoicePickerModal } from './VoicePickerModal';

export interface EditorMasterPickers {
  voices: VoiceCatalogItem[];
  voiceFolders?: VoiceFolderItem[];
  siteName?: string;
  onVoiceCreated?: (item: VoiceCatalogItem) => void;
  variables: string[];
  variableItems?: MasterVariableItem[];
  uuis: Array<{ code: string; name: string }>;
  packets: Array<{ code: string; name: string }>;
  serviceCodes: Array<{ code: string; name: string }>;
  scenarioFiles: Array<{ file: string; label: string }>;
}

interface NodeInspectorProps {
  siteCode: number;
  node: ScenarioNodeDto;
  outgoingEdges: ScenarioEdgeDto[];
  warnings: ValidationWarningDto[];
  compiledFormVxml: string | null;
  masters: EditorMasterPickers;
  readOnly?: boolean;
  width?: number;
  onResizeStart?: (e: React.MouseEvent) => void;
  onResizeReset?: () => void;
  groupBackBanner?: { groupName: string; onBack: () => void };
  onUpdateNode: (nodeKey: string, nextNode: ScenarioNodeDto, label?: string) => void;
  onDuplicateNode: (nodeKey: string) => void;
  onDeleteNode: (nodeKey: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onAddQuickHolidayBranch?: (node: ScenarioNodeDto) => void;
  onClose: () => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onFocusNode: (nodeKey: string) => void;
  onJumpScenario: (fileName: string) => void;
}

const AccordionSection: React.FC<{
  title: string;
  badge?: string;
  children: React.ReactNode;
}> = ({ title, badge, children }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="inspector-accordion">
      <button type="button" className="inspector-accordion-trigger" onClick={() => setOpen((v) => !v)}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {title}
        </span>
        {badge && (
          <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '1px 6px' }}>
            {badge}
          </span>
        )}
      </button>
      {open && <div className="inspector-accordion-body">{children}</div>}
    </div>
  );
};

function cloneNode(n: ScenarioNodeDto): ScenarioNodeDto {
  return JSON.parse(JSON.stringify(n));
}

const VariableAssignRow: React.FC<{
  item: ScenarioNodeDto['variables'][number];
  readOnly: boolean;
  variables: MasterVariableItem[];
  siteName?: string;
  onChangeMode: (nextMode: 'assign' | 'append' | 'init') => void;
  onCommitName: (nextName: string) => void;
  onCommitExpr: (nextExpr: string) => void;
  onDelete: () => void;
}> = ({ item, readOnly, variables, siteName, onChangeMode, onCommitName, onCommitExpr, onDelete }) => {
  const mode: 'assign' | 'append' | 'init' =
    item.flag1 === 'initValueNew' ? 'init' : item.flag1 === 'append' ? 'append' : 'assign';
  const [nameDraft, setNameDraft] = useState(mode === 'init' ? item.expr : item.name);
  const [exprDraft, setExprDraft] = useState(item.expr);

  useEffect(() => {
    setNameDraft(mode === 'init' ? item.expr : item.name);
    setExprDraft(item.expr);
  }, [item.name, item.expr, item.flag1, mode]);

  return (
    <div
      style={{
        padding: 8,
        borderRadius: 9,
        background: 'var(--surface-alt)',
        border: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
        <select
          className="studio-select"
          style={{ height: 26, fontSize: 11.5, width: 96, flexShrink: 0 }}
          disabled={readOnly}
          value={mode}
          onChange={(e) => onChangeMode(e.target.value as 'assign' | 'append' | 'init')}
        >
          <option value="assign">할당(=)</option>
          <option value="append">이어붙임</option>
          <option value="init">초기화</option>
        </select>
        {!readOnly && (
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ height: 26, width: 26, color: 'var(--err-fg)', flexShrink: 0 }}
            onClick={onDelete}
            title="변수 행 삭제"
          >
            <Trash2 size={11} />
          </button>
        )}
      </div>
      <VariableInput
        mode="identifier"
        disabled={readOnly}
        variables={variables}
        siteName={siteName}
        value={nameDraft}
        onChange={setNameDraft}
        onCommit={(next) => {
          const val = next.trim();
          if ((mode === 'init' ? item.expr : item.name) !== val) onCommitName(val);
        }}
        placeholder="변수명"
        inputStyle={{ height: 30, fontSize: 12 }}
      />
      {mode !== 'init' && (
        <VariableInput
          mode="expression"
          disabled={readOnly}
          variables={variables}
          siteName={siteName}
          value={exprDraft}
          onChange={setExprDraft}
          onCommit={(next) => {
            const val = next.trim();
            if (item.expr !== val) onCommitExpr(val);
          }}
          placeholder="값 또는 수식 (예: 73001, ANI, TRIM(var))"
          inputStyle={{ height: 30, fontSize: 12 }}
        />
      )}
    </div>
  );
};

export const NodeInspector: React.FC<NodeInspectorProps> = ({
  siteCode,
  node,
  outgoingEdges,
  warnings,
  compiledFormVxml,
  masters,
  readOnly = false,
  width = 308,
  onResizeStart,
  onResizeReset,
  groupBackBanner,
  onUpdateNode,
  onDuplicateNode,
  onDeleteNode,
  onSelectEdge,
  onAddQuickHolidayBranch,
  onClose,
  onPlayVoice,
  onFocusNode,
  onJumpScenario,
}) => {
  const [memoDraft, setMemoDraft] = useState(node.memo || '');
  const [voicePickerField, setVoicePickerField] = useState<string | null>(null);
  const [ttsCreatorField, setTtsCreatorField] = useState<string | null>(null);
  const [rawOverrideDraft, setRawOverrideDraft] = useState(node.raw_xml_override || node.raw_xml || '');

  // Local text drafts for fields where we want 1 clean Undo step on blur
  const [dnDraft, setDnDraft] = useState(node.transfer_info?.dn || '');
  const [acdDraft, setAcdDraft] = useState(node.transfer_info?.acd || '');
  const [linkFileDraft, setLinkFileDraft] = useState(node.link_scenario || '');
  const [linkCompFileDraft, setLinkCompFileDraft] = useState(node.link_component?.scenario_file || '');
  const [linkCompIdxDraft, setLinkCompIdxDraft] = useState(node.link_component?.component_index || '');
  const [varNameDraft, setVarNameDraft] = useState(
    node.properties.INPUTDTMF?.VarName || node.properties.FLOWDTMF?.VarName || ''
  );
  const [varLenDraft, setVarLenDraft] = useState(node.properties.INPUTDTMF?.VarLength || '');
  const [endDigitsDraft, setEndDigitsDraft] = useState(node.properties.INPUTDTMF?.EndDigits || '');
  const [mobileTplDraft, setMobileTplDraft] = useState(node.mobile_play?.template_file || '');
  const [userVxmlDraft, setUserVxmlDraft] = useState(node.user_vxml || '');
  const [svcCodeDraft, setSvcCodeDraft] = useState(node.common.itemservicecode || '');
  const [svcNameDraft, setSvcNameDraft] = useState(node.common.itemservicename || '');
  const [errTimeDraft, setErrTimeDraft] = useState(node.properties.ERR?.ErrMaxTime ?? '5');
  const [errCountDraft, setErrCountDraft] = useState(node.properties.ERR?.ErrMaxCount ?? '3');
  const [uuiTokenDraft, setUuiTokenDraft] = useState(node.transfer_info?.uui_token ?? '|');
  const [srvTimeoutDraft, setSrvTimeoutDraft] = useState(String((node.server_comm as Record<string, any>)?.timeout ?? '15'));

  useEffect(() => {
    setTtsCreatorField(null);
  }, [node.key]);

  useEffect(() => {
    setMemoDraft(node.memo || '');
    setRawOverrideDraft(node.raw_xml_override || node.raw_xml || '');
    setDnDraft(node.transfer_info?.dn || '');
    setAcdDraft(node.transfer_info?.acd || '');
    setLinkFileDraft(node.link_scenario || '');
    setLinkCompFileDraft(node.link_component?.scenario_file || '');
    setLinkCompIdxDraft(node.link_component?.component_index || '');
    setVarNameDraft(node.properties.INPUTDTMF?.VarName || node.properties.FLOWDTMF?.VarName || '');
    setVarLenDraft(node.properties.INPUTDTMF?.VarLength || '');
    setEndDigitsDraft(node.properties.INPUTDTMF?.EndDigits || '');
    setMobileTplDraft(node.mobile_play?.template_file || '');
    setUserVxmlDraft(node.user_vxml || '');
    setSvcCodeDraft(node.common.itemservicecode || '');
    setSvcNameDraft(node.common.itemservicename || '');
    setErrTimeDraft(node.properties.ERR?.ErrMaxTime ?? '5');
    setErrCountDraft(node.properties.ERR?.ErrMaxCount ?? '3');
    setUuiTokenDraft(node.transfer_info?.uui_token ?? '|');
    setSrvTimeoutDraft(String((node.server_comm as Record<string, any>)?.timeout ?? '15'));
  }, [node]);

  const commit = (mutator: (draft: ScenarioNodeDto) => void, label?: string, keepRawOverride = false) => {
    if (readOnly) return;
    const next = cloneNode(node);
    if (!keepRawOverride) {
      delete next.raw_xml_override;
    }
    mutator(next);
    onUpdateNode(node.key, next, label);
  };

  const tk = node.tablekind;
  const hasVoiceSection = [1, 2, 3, 5, 6, 45].includes(tk);
  const resolvedVariables = useMemo<MasterVariableItem[]>(
    () =>
      masters.variableItems && masters.variableItems.length > 0
        ? masters.variableItems
        : masters.variables.map((name) => ({ name })),
    [masters.variableItems, masters.variables]
  );
  const selectVoices = node.voices.filter((v) => v.source_field === 'SelectVoice');
  const missingHoliday = warnings.some((w) => w.code === 'MISSING_HOLIDAY_BRANCH');

  const updateVoicesForField = (field: string, nextFieldVoices: VoiceRefDto[], label: string) => {
    commit((d) => {
      const others = d.voices.filter((v) => v.source_field !== field);
      const renumbered = nextFieldVoices.map((v, i) => ({ ...v, seq: i + 1, source_field: field }));
      d.voices = [...others, ...renumbered];
    }, label);
  };

  const moveSelectVoice = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= selectVoices.length) return;
    const copy = [...selectVoices];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    updateVoicesForField('SelectVoice', copy, `[${node.key}] 음성 순서 변경`);
  };

  const renderVoiceList = (field: string, title: string, items: VoiceRefDto[]) => (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
          {title} ({items.length})
        </span>
        {!readOnly && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={`studio-btn is-sm ${ttsCreatorField === field ? 'is-primary' : ''}`}
              style={{ height: 24, padding: '0 7px', fontSize: 11 }}
              title="멘트를 타이핑해 8kHz .vce 생성 · 저장 · 노드 적용까지 한 번에 실행"
              onClick={() => setTtsCreatorField((cur) => (cur === field ? null : field))}
            >
              <Sparkles size={11} />
              TTS 생성
            </button>
            <button
              type="button"
              className="studio-btn is-sm is-primary"
              style={{ height: 24, padding: '0 7px', fontSize: 11 }}
              onClick={() => setVoicePickerField(field)}
            >
              <Plus size={12} />
              추가
            </button>
          </div>
        )}
      </div>

      {/* Inline 1-Shot TTS Creator (Synthesize -> Save to Voice Catalog -> Attach to Node) */}
      {!readOnly && ttsCreatorField === field && (
        <InlineTtsVoiceCreator
          siteCode={siteCode}
          siteName={masters.siteName}
          sourceField={field}
          voicesCatalog={masters.voices}
          voiceFolders={masters.voiceFolders}
          onClose={() => setTtsCreatorField(null)}
          onApplied={(newVoiceRef, createdItem) => {
            masters.onVoiceCreated?.(createdItem);
            updateVoicesForField(field, [...items, newVoiceRef], `[${node.key}] TTS 음성 생성·적용`);
          }}
        />
      )}

      {items.length === 0 ? (
        ttsCreatorField !== field ? (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: '1px dashed var(--border)',
              color: 'var(--muted)',
              fontSize: 12,
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>설정된 음성 없음</span>
            {!readOnly && (
              <button
                type="button"
                className="studio-btn is-sm"
                style={{ height: 25, fontSize: 11 }}
                onClick={() => setTtsCreatorField(field)}
              >
                <Sparkles size={11} />
                멘트 입력해서 TTS 바로 생성 · 적용
              </button>
            )}
          </div>
        ) : null
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((v, idx) => (
            <div
              key={`${v.source_field}-${idx}-${v.file_path}`}
              style={{
                padding: '7px 9px',
                borderRadius: 9,
                background: 'var(--surface-alt)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <span className="pill pill-chip mono" style={{ fontSize: 10 }}>
                    {v.subkind === 'VOICE_FILE' || v.kind.toLowerCase() === 'file'
                      ? v.record_file_code != null
                        ? `@${v.record_file_code}`
                        : 'FILE'
                      : v.subkind || 'TTS'}
                  </span>
                  {v.back && (
                    <span className="pill pill-muted" style={{ fontSize: 10 }}>
                      +{v.back}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                  {v.kind.toLowerCase() === 'file' && v.file_path && (
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ height: 24, width: 24 }}
                      title="재생"
                      onClick={() => onPlayVoice(v.file_path, v.script_text, v.record_file_code)}
                    >
                      <Play size={10} fill="currentColor" />
                    </button>
                  )}
                  {!readOnly && field === 'SelectVoice' && items.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="studio-btn is-sm is-icon"
                        style={{ height: 24, width: 24 }}
                        disabled={idx === 0}
                        onClick={() => moveSelectVoice(idx, -1)}
                        title="위로"
                      >
                        <ArrowUp size={11} />
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm is-icon"
                        style={{ height: 24, width: 24 }}
                        disabled={idx === items.length - 1}
                        onClick={() => moveSelectVoice(idx, 1)}
                        title="아래로"
                      >
                        <ArrowDown size={11} />
                      </button>
                    </>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      className="studio-btn is-sm is-icon"
                      style={{ height: 24, width: 24, color: 'var(--err-fg)' }}
                      title="삭제"
                      onClick={() => {
                        const next = items.filter((_, i) => i !== idx);
                        updateVoicesForField(field, next, `[${node.key}] 음성 삭제`);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>
              {v.script_text && (
                <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.4, display: 'flex', gap: 5 }}>
                  <Volume2 size={12} style={{ flexShrink: 0, marginTop: 3, color: 'var(--primary)' }} />
                  <span>{v.script_text}</span>
                </div>
              )}
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', wordBreak: 'break-all' }}>
                {v.file_path || v.var_name}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );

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
      {/* Optional Group Drill-In Back Bar */}
      {groupBackBanner && (
        <div
          style={{
            padding: '7px 12px',
            borderBottom: '1px solid var(--border)',
            background: 'color-mix(in srgb, var(--primary) 8%, var(--surface-alt))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <button
            type="button"
            className="studio-btn is-sm"
            style={{ height: 24, padding: '0 8px' }}
            onClick={groupBackBanner.onBack}
          >
            <ArrowLeft size={12} />
            그룹으로 ({groupBackBanner.groupName})
          </button>
          <span style={{ fontSize: 10.5, color: 'var(--muted)', fontWeight: 600 }}>그룹 세부 편집</span>
        </div>
      )}

      {/* Compact Header */}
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
          <span className="pill pill-chip">{node.kind_label}</span>
          <span className="mono" style={{ fontWeight: 800, fontSize: 13.5 }}>
            #{node.key}
          </span>
          {readOnly && (
            <span className="pill pill-muted" style={{ fontSize: 10, padding: '1px 6px' }}>
              <Lock size={9} />
              조회
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {!readOnly && !groupBackBanner && tk !== 0 && (
            <>
              <button
                type="button"
                className="studio-btn is-icon"
                title="노드 복제 (Ctrl+D)"
                onClick={() => onDuplicateNode(node.key)}
              >
                <Copy size={14} />
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                style={{ color: 'var(--err-fg)' }}
                title="노드 삭제 (Del)"
                onClick={() => onDeleteNode(node.key)}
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

      {/* Progressive Disclosure Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Warnings (only when present) */}
        {warnings.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {warnings.map((w, i) => (
              <div
                key={i}
                className={`pill ${w.severity === 'error' ? 'pill-err' : w.severity === 'warn' ? 'pill-warn' : 'pill-muted'}`}
                style={{ borderRadius: 9, padding: '7px 10px', whiteSpace: 'normal', lineHeight: 1.4 }}
              >
                {w.message}
              </div>
            ))}
            {!readOnly && missingHoliday && onAddQuickHolidayBranch && (
              <button
                type="button"
                className="studio-btn is-sm is-primary"
                style={{ justifyContent: 'center' }}
                onClick={() => onAddQuickHolidayBranch(node)}
              >
                <Sparkles size={13} />
                공휴일(holiday) 분기 바로 추가
              </button>
            )}
          </div>
        )}

        {/* Memo (Universal) */}
        <section>
          <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
            {tk === 40 ? '메모 내용' : '노드 설명 (메모)'}
          </label>
          {tk === 40 ? (
            <textarea
              className="studio-input"
              rows={4}
              style={{ width: '100%', height: 'auto', padding: 9 }}
              value={memoDraft}
              disabled={readOnly}
              readOnly={readOnly}
              onChange={(e) => setMemoDraft(e.target.value)}
              onBlur={() => {
                if (!readOnly && memoDraft.trim() !== node.memo) {
                  commit((d) => {
                    d.memo = memoDraft.trim();
                  }, `[${node.key}] 메모 수정`);
                }
              }}
              placeholder="메모 내용 입력"
            />
          ) : (
            <input
              type="text"
              className="studio-input"
              style={{ width: '100%' }}
              value={memoDraft}
              disabled={readOnly}
              readOnly={readOnly}
              onChange={(e) => setMemoDraft(e.target.value)}
              onBlur={() => {
                if (!readOnly && memoDraft.trim() !== node.memo) {
                  commit((d) => {
                    d.memo = memoDraft.trim();
                  }, `[${node.key}] 설명 수정`);
                }
              }}
              placeholder="간략 설명 (선택)"
            />
          )}
        </section>

        {/* === NODE-TYPE SPECIFIC ESSENTIALS === */}

        {/* START4 (0): Global ERR defaults */}
        {tk === 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  기본 입력 대기(초)
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={errTimeDraft}
                  onChange={(e) => setErrTimeDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = errTimeDraft.trim() || '5';
                    setErrTimeDraft(nextVal);
                    if (nextVal !== (node.properties.ERR?.ErrMaxTime ?? '5')) {
                      commit((d) => {
                        d.properties.ERR = { ...(d.properties.ERR || {}), ErrMaxTime: nextVal };
                      }, '기본 입력 대기시간 수정');
                    }
                  }}
                />
              </div>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  기본 재시도 횟수
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={errCountDraft}
                  onChange={(e) => setErrCountDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = errCountDraft.trim() || '3';
                    setErrCountDraft(nextVal);
                    if (nextVal !== (node.properties.ERR?.ErrMaxCount ?? '3')) {
                      commit((d) => {
                        d.properties.ERR = { ...(d.properties.ERR || {}), ErrMaxCount: nextVal };
                      }, '기본 재시도 횟수 수정');
                    }
                  }}
                />
              </div>
            </div>
            {renderVoiceList('ErrInput', '전역 오입력 안내', node.voices.filter((v) => v.source_field === 'ErrInput'))}
            {renderVoiceList('ErrTimeOver', '전역 미입력 안내', node.voices.filter((v) => v.source_field === 'ErrTimeOver'))}
            {renderVoiceList('ErrCountOver', '전역 횟수초과 안내', node.voices.filter((v) => v.source_field === 'ErrCountOver'))}
          </section>
        )}

        {/* Voice list (PLAYVOICE, FLOWDTMF, INPUTDTMF, CALLEND, CALLTRANS, PLAYMOBILE) */}
        {hasVoiceSection && renderVoiceList('SelectVoice', '안내 음성', selectVoices)}

        {/* INPUTDTMF (3) Essentials */}
        {tk === 3 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                입력 저장 변수
              </label>
              <VariableInput
                mode="identifier"
                disabled={readOnly}
                variables={resolvedVariables}
                siteName={masters.siteName}
                value={varNameDraft}
                onChange={setVarNameDraft}
                onCommit={(next) => {
                  const val = next.trim();
                  if (val !== (node.properties.INPUTDTMF?.VarName || '')) {
                    commit((d) => {
                      d.properties.INPUTDTMF = { ...(d.properties.INPUTDTMF || {}), VarName: val };
                    }, `[${node.key}] 입력 변수 수정`);
                  }
                }}
                placeholder="예: input_jumin"
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  자리수 (VarLength)
                </label>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={varLenDraft}
                  onChange={(e) => setVarLenDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = varLenDraft.trim();
                    if (nextVal !== (node.properties.INPUTDTMF?.VarLength || '')) {
                      commit((d) => {
                        d.properties.INPUTDTMF = { ...(d.properties.INPUTDTMF || {}), VarLength: nextVal };
                      }, `[${node.key}] 자리수 수정`);
                    }
                  }}
                  placeholder="예: 10 또는 11|12"
                />
              </div>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  종료키 (EndDigits)
                </label>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={endDigitsDraft}
                  onChange={(e) => setEndDigitsDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = endDigitsDraft.trim();
                    if (nextVal !== (node.properties.INPUTDTMF?.EndDigits || '')) {
                      commit((d) => {
                        d.properties.INPUTDTMF = { ...(d.properties.INPUTDTMF || {}), EndDigits: nextVal };
                      }, `[${node.key}] 종료키 수정`);
                    }
                  }}
                  placeholder="예: #"
                />
              </div>
            </div>
          </section>
        )}

        {/* CALLTRANS (6) Essentials */}
        {tk === 6 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  전환 번호 (DN / RSI)
                </label>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={dnDraft}
                  onChange={(e) => setDnDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = dnDraft.trim();
                    if (nextVal !== (node.transfer_info?.dn || '')) {
                      commit((d) => {
                        d.transfer_info = { ...(d.transfer_info || {}), dn: nextVal };
                      }, `[${node.key}] 전환 번호 수정`);
                    }
                  }}
                  placeholder="예: 61551"
                />
              </div>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                  오류 전환 (ACD)
                </label>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0 }}
                  disabled={readOnly}
                  value={acdDraft}
                  onChange={(e) => setAcdDraft(e.target.value)}
                  onBlur={() => {
                    const nextVal = acdDraft.trim();
                    if (nextVal !== (node.transfer_info?.acd || '')) {
                      commit((d) => {
                        d.transfer_info = { ...(d.transfer_info || {}), acd: nextVal };
                      }, `[${node.key}] ACD 수정`);
                    }
                  }}
                  placeholder="예: 61551"
                />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                UUI 코드 (PopData)
              </label>
              <select
                className="studio-select mono"
                style={{ width: '100%' }}
                disabled={readOnly}
                value={node.transfer_info?.pop_data || ''}
                onChange={(e) =>
                  commit((d) => {
                    d.transfer_info = { ...(d.transfer_info || {}), pop_data: e.target.value };
                  }, `[${node.key}] UUI 코드 변경`)
                }
              >
                <option value="">(UUI 미전송)</option>
                {masters.uuis.map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.code} · {u.name}
                  </option>
                ))}
                {node.transfer_info?.pop_data &&
                  !masters.uuis.some((u) => u.code === node.transfer_info?.pop_data) && (
                    <option value={node.transfer_info.pop_data}>{node.transfer_info.pop_data} (현재값)</option>
                  )}
              </select>
            </div>
          </section>
        )}

        {/* LINKSCENARIO (10) Essentials */}
        {tk === 10 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>연결 대상 시나리오 (.vxml)</label>
            <input
              type="text"
              list="wise-scenario-files"
              className="studio-input mono"
              style={{ width: '100%' }}
              disabled={readOnly}
              value={linkFileDraft}
              onChange={(e) => setLinkFileDraft(e.target.value)}
              onBlur={() => {
                const nextVal = linkFileDraft.trim();
                if (nextVal !== (node.link_scenario || '')) {
                  commit((d) => {
                    d.link_scenario = nextVal;
                  }, `[${node.key}] 연결 시나리오 수정`);
                }
              }}
              placeholder="예: 1-2.vxml"
            />
            <datalist id="wise-scenario-files">
              {masters.scenarioFiles.map((sf) => (
                <option key={sf.file} value={sf.file}>
                  {sf.label}
                </option>
              ))}
            </datalist>
            {node.link_scenario && (
              <button
                type="button"
                className="studio-btn is-sm"
                style={{ justifyContent: 'space-between' }}
                onClick={() => onJumpScenario(node.link_scenario!)}
              >
                <span className="mono">{node.link_scenario} 열기</span>
                <ExternalLink size={13} />
              </button>
            )}
          </section>
        )}

        {/* INPUTVARIABLE (15) Essentials */}
        {tk === 15 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                변수 할당 ({node.variables.length})
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="studio-btn is-sm is-primary"
                  onClick={() =>
                    commit((d) => {
                      d.variables = [
                        ...d.variables,
                        {
                          seq: String(d.variables.length + 1),
                          name: '',
                          expr: '',
                          flag1: '1',
                          flag2: '1',
                          desc: '값입력',
                        },
                      ];
                    }, `[${node.key}] 변수 행 추가`)
                  }
                >
                  <Plus size={12} />
                  행 추가
                </button>
              )}
            </div>
            {node.variables.length === 0 ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  border: '1px dashed var(--border)',
                  color: 'var(--muted)',
                  fontSize: 12,
                  textAlign: 'center',
                }}
              >
                할당된 변수 없음
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {node.variables.map((v, idx) => (
                  <VariableAssignRow
                    key={idx}
                    item={v}
                    readOnly={readOnly}
                    variables={resolvedVariables}
                    siteName={masters.siteName}
                    onChangeMode={(m) =>
                      commit((d) => {
                        const row = { ...d.variables[idx] };
                        const wasInit = row.flag1 === 'initValueNew';
                        if (m === 'init') {
                          row.expr = row.name || row.expr;
                          row.name = '';
                          row.flag1 = 'initValueNew';
                        } else {
                          if (wasInit) {
                            row.name = row.expr || row.name;
                            row.expr = '';
                          }
                          if (m === 'append') {
                            row.flag1 = 'append';
                            row.flag2 = '0';
                          } else {
                            row.flag1 = '0';
                          }
                        }
                        d.variables[idx] = row;
                      }, `[${node.key}] 변수 연산 변경`)
                    }
                    onCommitName={(val) => {
                      const prevRow = node.variables[idx];
                      const curName = prevRow?.flag1 === 'initValueNew' ? prevRow?.expr || '' : prevRow?.name || '';
                      if (val === curName) return;
                      commit((d) => {
                        const row = { ...d.variables[idx] };
                        if (row.flag1 === 'initValueNew') row.expr = val;
                        else row.name = val;
                        d.variables[idx] = row;
                      }, `[${node.key}] 변수명 수정`);
                    }}
                    onCommitExpr={(val) => {
                      if (val === (node.variables[idx]?.expr || '')) return;
                      commit((d) => {
                        d.variables[idx] = { ...d.variables[idx], expr: val };
                      }, `[${node.key}] 변수 값 수정`);
                    }}
                    onDelete={() =>
                      commit((d) => {
                        d.variables = d.variables.filter((_, i) => i !== idx);
                      }, `[${node.key}] 변수 행 삭제`)
                    }
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* SERVERTCPIP (13) Essentials */}
        {tk === 13 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(['send_packet', 'recv_packet'] as const).map((pField) => {
              const sc = (node.server_comm || {}) as Record<string, any>;
              const curCode = sc[pField]?.packet_code || '';
              return (
                <div key={pField}>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                    {pField === 'send_packet' ? '송신 패킷' : '수신 패킷'}
                  </label>
                  <select
                    className="studio-select mono"
                    style={{ width: '100%' }}
                    disabled={readOnly}
                    value={curCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      const found = masters.packets.find((p) => p.code === code);
                      commit((d) => {
                        const prevSc = (d.server_comm || {}) as Record<string, any>;
                        d.server_comm = {
                          ...prevSc,
                          [pField]: code ? { packet_code: code, name: found?.name || code, id: code } : null,
                        };
                      }, `[${node.key}] 패킷 변경`);
                    }}
                  >
                    <option value="">(미선택)</option>
                    {masters.packets.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.code} · {p.name}
                      </option>
                    ))}
                    {curCode && !masters.packets.some((p) => p.code === curCode) && (
                      <option value={curCode}>{curCode} (현재값)</option>
                    )}
                  </select>
                </div>
              );
            })}
          </section>
        )}

        {/* LINKCOMPONENT (14) Essentials */}
        {tk === 14 && (
          <section style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 90px', gap: 8 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                대상 시나리오
              </label>
              <input
                type="text"
                className="studio-input mono"
                style={{ width: '100%' }}
                disabled={readOnly}
                value={linkCompFileDraft}
                onChange={(e) => setLinkCompFileDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = linkCompFileDraft.trim();
                  if (trimmed !== (node.link_component?.scenario_file || '')) {
                    commit((d) => {
                      d.link_component = { ...(d.link_component || {}), scenario_file: trimmed };
                    }, `[${node.key}] 컴포넌트 대상 수정`);
                  }
                }}
                placeholder="2-8.vxml"
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                노드 ID
              </label>
              <input
                type="text"
                className="studio-input mono"
                style={{ width: '100%' }}
                disabled={readOnly}
                value={linkCompIdxDraft}
                onChange={(e) => setLinkCompIdxDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = linkCompIdxDraft.trim();
                  if (trimmed !== (node.link_component?.component_index || '')) {
                    commit((d) => {
                      d.link_component = { ...(d.link_component || {}), component_index: trimmed };
                    }, `[${node.key}] 컴포넌트 인덱스 수정`);
                  }
                }}
                placeholder="12"
              />
            </div>
          </section>
        )}

        {/* INPUTVXML (38) Essentials */}
        {tk === 38 && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
              사용자 VXML 코드
            </label>
            <textarea
              className="code-console"
              rows={7}
              style={{ width: '100%', resize: 'vertical' }}
              readOnly={readOnly}
              value={userVxmlDraft}
              onChange={(e) => setUserVxmlDraft(e.target.value)}
              onBlur={() => {
                if (userVxmlDraft !== (node.user_vxml || '')) {
                  commit((d) => {
                    d.user_vxml = userVxmlDraft;
                  }, `[${node.key}] 유저 VXML 수정`);
                }
              }}
            />
          </section>
        )}

        {/* PLAYMOBILE (45) Essentials */}
        {tk === 45 && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
              보이는ARS 화면 경로
            </label>
            <input
              type="text"
              className="studio-input mono"
              style={{ width: '100%' }}
              disabled={readOnly}
              value={mobileTplDraft}
              onChange={(e) => setMobileTplDraft(e.target.value)}
              onBlur={() => {
                const nextVal = mobileTplDraft.trim();
                if (nextVal !== (node.mobile_play?.template_file || '')) {
                  commit((d) => {
                    d.mobile_play = { ...(d.mobile_play || {}), template_file: nextVal };
                  }, `[${node.key}] 모바일 경로 수정`);
                }
              }}
              placeholder="#/index"
            />
          </section>
        )}

        {/* SERVERMOBILE (46) Essentials */}
        {tk === 46 && (
          <section>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
              모바일 수신 패킷
            </label>
            <select
              className="studio-select mono"
              style={{ width: '100%' }}
              disabled={readOnly}
              value={((node.mobile_server || {}) as Record<string, any>).recv_packet?.packet_code || ''}
              onChange={(e) => {
                const code = e.target.value;
                const found = masters.packets.find((p) => p.code === code);
                commit((d) => {
                  const prev = (d.mobile_server || {}) as Record<string, any>;
                  d.mobile_server = {
                    ...prev,
                    recv_packet: code ? { packet_code: code, name: found?.name || code, id: code } : null,
                  };
                }, `[${node.key}] 모바일 패킷 변경`);
              }}
            >
              <option value="">(미선택)</option>
              {masters.packets.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.code} · {p.name}
                </option>
              ))}
              {(() => {
                const curCode = ((node.mobile_server || {}) as Record<string, any>).recv_packet?.packet_code || '';
                return curCode && !masters.packets.some((p) => p.code === curCode) ? (
                  <option value={curCode}>{curCode} (현재값)</option>
                ) : null;
              })()}
            </select>
          </section>
        )}

        {/* Outgoing Branches (clickable to edit directly in EdgeInspector) */}
        {outgoingEdges.length > 0 && (
          <section>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
              나가는 분기 ({outgoingEdges.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {outgoingEdges.map((e) => (
                <div
                  key={e.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '6px 9px',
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
                    <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {e.label}
                    </div>
                    {e.condition_expr && (
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {e.condition_expr}
                      </div>
                    )}
                  </button>
                  <button
                    type="button"
                    className="studio-btn is-sm mono"
                    style={{ height: 24, padding: '0 7px' }}
                    onClick={() => onFocusNode(e.target)}
                  >
                    #{e.target}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* === PROGRESSIVE DISCLOSURE ACCORDIONS (ALL COLLAPSED BY DEFAULT) === */}

        {/* 1. Playback / ERR / Transfer / Server fine-grained options */}
        {(hasVoiceSection || tk === 13) && (
          <AccordionSection title="세부 옵션">
            {hasVoiceSection && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {[
                  { key: 'ClearDTMF', label: '버퍼 초기화(Clear)' },
                  { key: 'BargeinDTMF', label: '키 끼어들기(Bargein)' },
                  { key: 'BargeinSwitch', label: '스위치 끼어들기' },
                  { key: 'Async', label: '비동기 재생(Async)' },
                ].map((opt) => {
                  const checked = (node.properties.PLAYVOICE?.[opt.key] || '0') === '1';
                  return (
                    <label key={opt.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        disabled={readOnly}
                        checked={checked}
                        onChange={(e) =>
                          commit((d) => {
                            d.properties.PLAYVOICE = {
                              ...(d.properties.PLAYVOICE || {}),
                              [opt.key]: e.target.checked ? '1' : '0',
                            };
                          }, `[${node.key}] ${opt.key} 변경`)
                        }
                      />
                      {opt.label}
                    </label>
                  );
                })}
              </div>
            )}

            {(tk === 2 || tk === 3) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    대기시간(초)
                  </label>
                  <input
                    type="number"
                    className="studio-input mono"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={errTimeDraft}
                    onChange={(e) => setErrTimeDraft(e.target.value)}
                    onBlur={() => {
                      const nextVal = errTimeDraft.trim() || '5';
                      setErrTimeDraft(nextVal);
                      if (nextVal !== (node.properties.ERR?.ErrMaxTime ?? '5')) {
                        commit((d) => {
                          d.properties.ERR = { ...(d.properties.ERR || {}), ErrMaxTime: nextVal };
                        }, `[${node.key}] 대기시간 수정`);
                      }
                    }}
                  />
                </div>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    재시도 횟수
                  </label>
                  <input
                    type="number"
                    className="studio-input mono"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={errCountDraft}
                    onChange={(e) => setErrCountDraft(e.target.value)}
                    onBlur={() => {
                      const nextVal = errCountDraft.trim() || '3';
                      setErrCountDraft(nextVal);
                      if (nextVal !== (node.properties.ERR?.ErrMaxCount ?? '3')) {
                        commit((d) => {
                          d.properties.ERR = { ...(d.properties.ERR || {}), ErrMaxCount: nextVal };
                        }, `[${node.key}] 재시도 횟수 수정`);
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {tk === 6 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    전환 방식
                  </label>
                  <select
                    className="studio-select"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={node.transfer_info?.transfer_mode || '1'}
                    onChange={(e) =>
                      commit((d) => {
                        d.transfer_info = { ...(d.transfer_info || {}), transfer_mode: e.target.value };
                      }, `[${node.key}] 전환 방식 수정`)
                    }
                  >
                    <option value="1">blind</option>
                    <option value="0">bridge</option>
                    <option value="2">consultation</option>
                  </select>
                </div>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    UUI 구분자
                  </label>
                  <input
                    type="text"
                    className="studio-input mono"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={uuiTokenDraft}
                    onChange={(e) => setUuiTokenDraft(e.target.value)}
                    onBlur={() => {
                      const nextVal = uuiTokenDraft || '|';
                      setUuiTokenDraft(nextVal);
                      if (nextVal !== (node.transfer_info?.uui_token ?? '|')) {
                        commit((d) => {
                          d.transfer_info = { ...(d.transfer_info || {}), uui_token: nextVal };
                        }, `[${node.key}] UUI 토큰 수정`);
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {tk === 13 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    타임아웃(초)
                  </label>
                  <input
                    type="number"
                    className="studio-input mono"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={srvTimeoutDraft}
                    onChange={(e) => setSrvTimeoutDraft(e.target.value)}
                    onBlur={() => {
                      const nextVal = srvTimeoutDraft.trim() || '15';
                      setSrvTimeoutDraft(nextVal);
                      if (nextVal !== String((node.server_comm as Record<string, any>)?.timeout ?? '15')) {
                        commit((d) => {
                          d.server_comm = { ...(d.server_comm || {}), timeout: nextVal };
                        }, `[${node.key}] 타임아웃 수정`);
                      }
                    }}
                  />
                </div>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                    수신 길이 타입
                  </label>
                  <select
                    className="studio-select mono"
                    style={{ width: '100%', minWidth: 0, height: 30 }}
                    disabled={readOnly}
                    value={String((node.server_comm as Record<string, any>)?.recv_length_type || '1')}
                    onChange={(e) =>
                      commit((d) => {
                        d.server_comm = { ...(d.server_comm || {}), recv_length_type: e.target.value };
                      }, `[${node.key}] 수신 타입 수정`)
                    }
                  >
                    <option value="1">STR</option>
                    <option value="2">FIX</option>
                  </select>
                </div>
              </div>
            )}
          </AccordionSection>
        )}

        {/* 2. Service Code & CTI Trace (only when non-table-only) */}
        {![4, 8, 9, 40].includes(tk) && (
          <AccordionSection title="서비스코드 · CTI" badge={node.common.itemservicecode || undefined}>
            <div style={{ display: 'grid', gridTemplateColumns: '104px minmax(0, 1fr)', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                  서비스코드
                </label>
                <input
                  type="text"
                  list="wise-service-codes"
                  className="studio-input mono"
                  style={{ width: '100%', minWidth: 0, height: 30 }}
                  disabled={readOnly}
                  value={svcCodeDraft}
                  onChange={(e) => {
                    const code = e.target.value;
                    setSvcCodeDraft(code);
                    const hit = masters.serviceCodes.find((s) => s.code === code.trim());
                    if (hit) setSvcNameDraft(hit.name);
                  }}
                  onBlur={() => {
                    const nextCode = svcCodeDraft.trim();
                    const nextName = svcNameDraft.trim();
                    if (
                      nextCode === (node.common.itemservicecode || '') &&
                      nextName === (node.common.itemservicename || '')
                    ) {
                      return;
                    }
                    commit((d) => {
                      d.common = {
                        ...d.common,
                        itemservicecode: nextCode,
                        itemservicename: nextName,
                      };
                    }, `[${node.key}] 서비스코드 수정`);
                  }}
                  placeholder="예: 73001"
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--muted)', marginBottom: 3 }}>
                  서비스명
                </label>
                <input
                  type="text"
                  className="studio-input"
                  style={{ width: '100%', height: 30 }}
                  disabled={readOnly}
                  value={svcNameDraft}
                  onChange={(e) => setSvcNameDraft(e.target.value)}
                  onBlur={() =>
                    commit((d) => {
                      d.common = {
                        ...d.common,
                        itemservicecode: svcCodeDraft.trim(),
                        itemservicename: svcNameDraft.trim(),
                      };
                    }, `[${node.key}] 서비스명 수정`)
                  }
                />
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={node.common.itemLocationMemory === '1'}
                onChange={(e) =>
                  commit((d) => {
                    d.common = { ...d.common, itemLocationMemory: e.target.checked ? '1' : '0' };
                  }, `[${node.key}] 위치 기억 변경`)
                }
              />
              이전 위치 기억 (memory="true")
            </label>
            <datalist id="wise-service-codes">
              {masters.serviceCodes.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </datalist>
          </AccordionSection>
        )}

        {/* 3. Compiled VXML & Raw XML Escape Hatch */}
        <AccordionSection title="고급 · VXML / 원본 XML">
          {compiledFormVxml && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>컴파일 VXML</div>
              <pre className="code-console" style={{ maxHeight: 190, margin: 0 }}>
                {compiledFormVxml}
              </pre>
            </div>
          )}
          {![4, 8, 9].includes(tk) && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
                원본 컴포넌트 XML (직접 편집)
              </div>
              <textarea
                className="code-console"
                rows={6}
                style={{ width: '100%', resize: 'vertical' }}
                readOnly={readOnly}
                value={rawOverrideDraft}
                onChange={(e) => setRawOverrideDraft(e.target.value)}
              />
              {!readOnly && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    onClick={() =>
                      commit(
                        (d) => {
                          d.raw_xml_override = rawOverrideDraft;
                        },
                        `[${node.key}] Raw XML 직접 적용`,
                        true
                      )
                    }
                  >
                    Raw XML 적용
                  </button>
                </div>
              )}
            </div>
          )}
        </AccordionSection>
      </div>

      {/* Voice / TTS Picker Modal */}
      {voicePickerField && (
        <VoicePickerModal
          siteCode={siteCode}
          siteName={masters.siteName}
          voicesCatalog={masters.voices}
          variables={masters.variables}
          variableItems={resolvedVariables}
          sourceField={voicePickerField}
          onPlayVoice={onPlayVoice}
          onClose={() => setVoicePickerField(null)}
          onSelect={(newVoice) => {
            const cur = node.voices.filter((v) => v.source_field === voicePickerField);
            updateVoicesForField(voicePickerField, [...cur, newVoice], `[${node.key}] 음성 추가`);
          }}
        />
      )}
      </div>
    </aside>
  );
};
