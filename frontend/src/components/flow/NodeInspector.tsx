import React, { useState } from 'react';
import { ExternalLink, Play, Volume2, X } from 'lucide-react';
import { ScenarioEdgeDto, ScenarioNodeDto, ValidationWarningDto } from '../../types/studio';
import { SegmentedTabs } from '../SegmentedTabs';

interface NodeInspectorProps {
  node: ScenarioNodeDto;
  outgoingEdges: ScenarioEdgeDto[];
  warnings: ValidationWarningDto[];
  compiledFormVxml: string | null;
  onClose: () => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onFocusNode: (nodeKey: string) => void;
  onJumpScenario: (fileName: string) => void;
}

type InspectorTab = 'props' | 'xml' | 'vxml';

export const NodeInspector: React.FC<NodeInspectorProps> = ({
  node,
  outgoingEdges,
  warnings,
  compiledFormVxml,
  onClose,
  onPlayVoice,
  onFocusNode,
  onJumpScenario,
}) => {
  const [tab, setTab] = useState<InspectorTab>('props');

  return (
    <aside
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: 'min(380px, 92%)',
        zIndex: 25,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--surface)',
        borderLeft: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '12px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          background: 'var(--surface-alt)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="pill pill-chip">{node.kind_label}</span>
            <span className="mono" style={{ fontWeight: 800, fontSize: 13.5 }}>
              [{node.key}]
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              kind={node.tablekind}
            </span>
          </div>
          {node.memo && (
            <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4, whiteSpace: 'pre-line' }}>
              {node.memo}
            </div>
          )}
        </div>
        <button type="button" className="studio-btn is-icon" onClick={onClose} aria-label="닫기">
          <X size={15} />
        </button>
      </div>

      {/* Mode Switch */}
      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          items={[
            { value: 'props', label: '속성' },
            { value: 'xml', label: '원본 XML' },
            { value: 'vxml', label: '컴파일 VXML' },
          ]}
        />
      </div>

      {/* Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {tab === 'props' && (
          <>
            {/* Warnings */}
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
              </div>
            )}

            {/* Link scenario */}
            {node.link_scenario && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>연결 시나리오</div>
                <button
                  type="button"
                  className="studio-btn is-primary"
                  style={{ width: '100%', justifyContent: 'space-between' }}
                  onClick={() => onJumpScenario(node.link_scenario!)}
                >
                  <span className="mono">{node.link_scenario}</span>
                  <ExternalLink size={14} />
                </button>
              </section>
            )}

            {/* Voices */}
            {node.voices.length > 0 && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  음성 · 멘트 ({node.voices.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {node.voices.map((v, i) => (
                    <div
                      key={i}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'var(--surface-alt)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <span className="pill pill-muted mono" style={{ fontSize: 10 }}>
                            {v.source_field}
                          </span>
                          {v.record_file_code != null && (
                            <span className="pill pill-chip mono" style={{ fontSize: 10 }}>
                              @{v.record_file_code}
                            </span>
                          )}
                        </div>
                        {v.kind.toLowerCase() === 'file' && v.file_path && (
                          <button
                            type="button"
                            className="studio-btn is-sm is-primary"
                            onClick={() => onPlayVoice(v.file_path, v.script_text, v.record_file_code)}
                          >
                            <Play size={11} fill="currentColor" />
                            재생
                          </button>
                        )}
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                        {v.file_path || v.var_name}
                      </div>
                      {v.script_text && (
                        <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.45, display: 'flex', gap: 5 }}>
                          <Volume2 size={13} style={{ flexShrink: 0, marginTop: 2, color: 'var(--primary)' }} />
                          <span>{v.script_text}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Transfer Info */}
            {node.transfer_info && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  콜전환 (CALLTANS)
                </div>
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <tbody>
                      {Object.entries(node.transfer_info).map(([k, val]) => (
                        <tr key={k}>
                          <td className="mono" style={{ fontWeight: 600, color: 'var(--muted)', width: 120 }}>
                            {k}
                          </td>
                          <td className="mono">{val || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Variables */}
            {node.variables.length > 0 && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  변수 할당 ({node.variables.length})
                </div>
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>변수</th>
                        <th>값 / 수식</th>
                      </tr>
                    </thead>
                    <tbody>
                      {node.variables.map((v, i) => (
                        <tr key={i}>
                          <td className="mono" style={{ fontWeight: 600 }}>
                            {v.flag1 === 'initValueNew' ? v.expr : v.name}
                          </td>
                          <td className="mono">{v.flag1 === 'initValueNew' ? '(빈값 초기화)' : v.expr}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Outgoing Branches */}
            {outgoingEdges.length > 0 && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  분기 연결 ({outgoingEdges.length})
                </div>
                <div className="studio-table-wrap">
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>조건 / 라벨</th>
                        <th>대상</th>
                      </tr>
                    </thead>
                    <tbody>
                      {outgoingEdges.map((e) => (
                        <tr key={e.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{e.label}</div>
                            {e.condition_expr && (
                              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                                {e.condition_expr}
                              </div>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="studio-btn is-sm mono"
                              onClick={() => onFocusNode(e.target)}
                            >
                              #{e.target}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Raw structured component properties */}
            {Object.keys(node.properties).length > 0 && (
              <section>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  컴포넌트 상세 속성
                </div>
                {Object.entries(node.properties).map(([secName, kv]) => {
                  const nonEmpty = Object.entries(kv).filter(([, val]) => val !== '');
                  if (nonEmpty.length === 0) return null;
                  return (
                    <div key={secName} style={{ marginBottom: 8 }}>
                      <div className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)', marginBottom: 4 }}>
                        &lt;{secName}&gt;
                      </div>
                      <div className="studio-table-wrap">
                        <table className="studio-table">
                          <tbody>
                            {nonEmpty.map(([k, val]) => (
                              <tr key={k}>
                                <td className="mono" style={{ color: 'var(--muted)', width: 130, fontSize: 11.5 }}>
                                  {k}
                                </td>
                                <td className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                                  {val}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </>
        )}

        {tab === 'xml' && <pre className="code-console">{node.raw_xml}</pre>}

        {tab === 'vxml' && (
          <pre className="code-console">
            {compiledFormVxml ||
              (node.is_orphan
                ? '<!-- 고아 노드: VXML 컴파일 시 자동 제외 -->'
                : node.is_memo
                ? '<!-- 메모 노드: VXML 미생성 -->'
                : '<!-- 시작/비실행 노드 -->')}
          </pre>
        )}
      </div>
    </aside>
  );
};
