import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Play, Search, Volume2, X } from 'lucide-react';
import { VoiceCatalogItem, VoiceRefDto } from '../../types/studio';
import { SegmentedTabs } from '../SegmentedTabs';
import { MasterVariableItem, VariableInput } from './VariableInput';

interface VoicePickerModalProps {
  siteCode: number;
  siteName?: string;
  voicesCatalog: VoiceCatalogItem[];
  variables: string[];
  variableItems?: MasterVariableItem[];
  sourceField: string;
  onSelect: (voice: VoiceRefDto) => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onClose: () => void;
}

type PickerTab = 'file' | 'tts';

export const VoicePickerModal: React.FC<VoicePickerModalProps> = ({
  siteCode,
  siteName,
  voicesCatalog,
  variables,
  variableItems,
  sourceField,
  onSelect,
  onPlayVoice,
  onClose,
}) => {
  const resolvedVars = useMemo<MasterVariableItem[]>(
    () => (variableItems && variableItems.length > 0 ? variableItems : variables.map((name) => ({ name }))),
    [variableItems, variables]
  );
  const [tab, setTab] = useState<PickerTab>('file');
  const [query, setQuery] = useState('');
  const [onlySite, setOnlySite] = useState(true);

  // TTS / Variable state
  const [ttsMode, setTtsMode] = useState<'VARIABLE' | 'TTS' | 'VOC_VAR'>('VARIABLE');
  const [varName, setVarName] = useState('');
  const [sayasClass, setSayasClass] = useState('text');
  const [backText, setBackText] = useState('');
  const [literalText, setLiteralText] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return voicesCatalog
      .filter((item) => {
        if (onlySite && item.site_code != null && item.site_code !== siteCode) return false;
        if (!q) return true;
        return (
          item.file_path.toLowerCase().includes(q) ||
          item.file_name.toLowerCase().includes(q) ||
          (item.script_text || '').toLowerCase().includes(q) ||
          String(item.record_file_code ?? '').includes(q)
        );
      })
      .slice(0, 80);
  }, [voicesCatalog, onlySite, siteCode, query]);

  const handleConfirmTts = () => {
    if (ttsMode === 'TTS') {
      if (!literalText.trim()) return;
      onSelect({
        record_file_code: null,
        seq: 1,
        kind: sayasClass,
        subkind: 'TTS',
        file_path: literalText,
        var_name: '',
        source_field: sourceField,
        script_text: null,
      });
      onClose();
      return;
    }
    if (!varName.trim()) return;
    onSelect({
      record_file_code: null,
      seq: 1,
      kind: sayasClass,
      subkind: ttsMode,
      file_path: ttsMode === 'VOC_VAR' ? `${varName.trim()}--` : `${varName.trim()}--${backText}`,
      var_name: varName.trim(),
      front: '',
      back: ttsMode === 'VARIABLE' ? backText : '',
      source_field: sourceField,
      script_text: null,
    });
    onClose();
  };

  return createPortal(
    <div
      className="modal-backdrop"
      style={{ zIndex: 1100 }}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680 }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <Volume2 size={16} style={{ color: 'var(--primary)' }} />
            음성 · TTS 추가
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <SegmentedTabs
              value={tab}
              onChange={setTab}
              items={[
                { value: 'file', label: '음성 파일 (.vce)' },
                { value: 'tts', label: 'TTS 변수 · 직접 입력' },
              ]}
            />
            {tab === 'file' && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input type="checkbox" checked={onlySite} onChange={(e) => setOnlySite(e.target.checked)} />
                현재 사이트(#{siteCode}) 우선
              </label>
            )}
          </div>

          {tab === 'file' ? (
            <>
              <div style={{ position: 'relative' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--muted)' }} />
                <input
                  type="text"
                  autoFocus
                  className="studio-input"
                  style={{ width: '100%', paddingLeft: 32 }}
                  placeholder="파일명, 대본 문구, 코드 검색..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <div className="studio-table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th style={{ width: 64 }}>코드</th>
                      <th>대본 / 파일 경로</th>
                      <th style={{ width: 112 }}>동작</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.length === 0 && (
                      <tr>
                        <td colSpan={3} style={{ textAlign: 'center', color: 'var(--muted)', padding: 20 }}>
                          일치하는 음성이 없습니다.
                        </td>
                      </tr>
                    )}
                    {filtered.map((item) => (
                      <tr key={`${item.site_code}-${item.record_file_code}-${item.file_path}`}>
                        <td className="mono" style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                          {item.record_file_code != null ? `@${item.record_file_code}` : '-'}
                        </td>
                        <td>
                          {item.script_text && (
                            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 2 }}>{item.script_text}</div>
                          )}
                          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', wordBreak: 'break-all' }}>
                            {item.file_path}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 5 }}>
                            <button
                              type="button"
                              className="studio-btn is-sm is-icon"
                              title="미리듣기"
                              onClick={() => onPlayVoice(item.file_path, item.script_text, item.record_file_code)}
                            >
                              <Play size={11} fill="currentColor" />
                            </button>
                            <button
                              type="button"
                              className="studio-btn is-sm is-primary"
                              onClick={() => {
                                onSelect({
                                  record_file_code: item.record_file_code,
                                  seq: 1,
                                  kind: 'File',
                                  subkind: 'VOICE_FILE',
                                  file_path: item.file_path,
                                  var_name: '',
                                  source_field: sourceField,
                                  script_text: item.script_text || null,
                                });
                                onClose();
                              }}
                            >
                              추가
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                {[
                  { v: 'VARIABLE' as const, label: 'TTS 변수 읽기' },
                  { v: 'TTS' as const, label: 'TTS 텍스트 직접 입력' },
                  { v: 'VOC_VAR' as const, label: '동적 음성파일 변수(VOC_VAR)' },
                ].map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    className={`studio-btn is-sm ${ttsMode === opt.v ? 'is-primary' : ''}`}
                    onClick={() => setTtsMode(opt.v)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {ttsMode === 'TTS' ? (
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
                    읽을 문구
                  </label>
                  <textarea
                    className="studio-input"
                    rows={3}
                    style={{ width: '100%', height: 'auto', padding: 9 }}
                    value={literalText}
                    onChange={(e) => setLiteralText(e.target.value)}
                    placeholder="고객에게 안내할 문구를 입력하세요."
                  />
                </div>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
                        변수명
                      </label>
                      <VariableInput
                        mode="identifier"
                        variables={resolvedVars}
                        siteName={siteName}
                        value={varName}
                        onChange={setVarName}
                        placeholder="예: input_ani12"
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
                        읽기 형식
                      </label>
                      <select
                        className="studio-select"
                        style={{ width: '100%' }}
                        value={sayasClass}
                        onChange={(e) => setSayasClass(e.target.value)}
                      >
                        <option value="text">text</option>
                        <option value="number">number</option>
                        <option value="phone">phone</option>
                        <option value="date">date</option>
                        <option value="currency">currency</option>
                      </select>
                    </div>
                  </div>
                  {ttsMode === 'VARIABLE' && (
                    <div>
                      <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 5 }}>
                        뒤에 붙일 단어 (선택 · 예: 박스, 은 1번)
                      </label>
                      <input
                        type="text"
                        className="studio-input"
                        style={{ width: '100%' }}
                        value={backText}
                        onChange={(e) => setBackText(e.target.value)}
                        placeholder="선택 입력"
                      />
                    </div>
                  )}
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button type="button" className="studio-btn" onClick={onClose}>
                  취소
                </button>
                <button type="button" className="studio-btn is-primary" onClick={handleConfirmTts}>
                  추가
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
