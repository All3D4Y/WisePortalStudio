import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import {
  AlertTriangle,
  Calendar,
  Clock,
  ExternalLink,
  GitBranch,
  PhoneForwarded,
  PhoneOff,
  Play,
  Server,
  StickyNote,
  Terminal,
  Volume2,
} from 'lucide-react';
import { ScenarioNodeDto } from '../../types/studio';

export interface WiseFlowNodeData extends Record<string, unknown> {
  node: ScenarioNodeDto;
  hasWarning: boolean;
  warningMsg?: string;
  isHighlighted?: boolean;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario?: (fileName: string) => void;
  __origPos: { x: number; y: number };
}

function accentForCategory(cat: string): string {
  switch (cat) {
    case 'voice':
      return 'var(--primary)';
    case 'schedule':
      return 'var(--warn-fg)';
    case 'call':
      return 'var(--err-fg)';
    case 'server':
      return 'var(--oxe)';
    case 'branch':
      return 'var(--primary-2)';
    case 'memo':
      return 'var(--muted)';
    default:
      return 'var(--chip-fg)';
  }
}

function IconForKind({ kind, category }: { kind: number; category: string }) {
  const size = 13;
  if (kind === 1 || kind === 2 || kind === 3) return <Volume2 size={size} />;
  if (kind === 8) return <Calendar size={size} />;
  if (kind === 9) return <Clock size={size} />;
  if (kind === 6) return <PhoneForwarded size={size} />;
  if (kind === 5) return <PhoneOff size={size} />;
  if (kind === 10) return <ExternalLink size={size} />;
  if (kind === 13) return <Server size={size} />;
  if (kind === 40) return <StickyNote size={size} />;
  if (kind === 15) return <Terminal size={size} />;
  if (category === 'branch') return <GitBranch size={size} />;
  return <GitBranch size={size} />;
}

export const WiseNodeCard: React.FC<NodeProps> = ({ data, selected, sourcePosition, targetPosition }) => {
  const d = data as unknown as WiseFlowNodeData;
  const n = d.node;
  const accent = accentForCategory(n.category);
  const playableVoices = n.voices.filter((v) => v.source_field === 'SelectVoice' && v.kind.toLowerCase() === 'file' && v.file_path);
  const firstVoice = playableVoices[0];

  const borderColor = selected
    ? 'var(--primary)'
    : d.isHighlighted
    ? 'var(--oxe)'
    : d.hasWarning
    ? 'var(--warn-border)'
    : 'var(--border)';

  return (
    <div
      style={{
        width: 244,
        borderRadius: 11,
        background: n.is_memo ? 'var(--warn-bg)' : 'var(--surface)',
        border: n.is_orphan ? `1.5px dashed var(--muted)` : `1.5px solid ${borderColor}`,
        boxShadow: selected ? 'var(--shadow-hover)' : 'var(--shadow-card)',
        opacity: n.is_orphan ? 0.62 : 1,
        overflow: 'hidden',
        transition: 'box-shadow 140ms ease, border-color 140ms ease',
      }}
    >
      <Handle
        type="target"
        position={targetPosition || Position.Left}
        style={{ background: accent, width: 8, height: 8, border: '2px solid var(--surface)' }}
      />

      {/* Top accent bar */}
      <div style={{ height: 3, background: accent }} />

      {/* Header row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '7px 10px 5px',
          borderBottom: '1px solid var(--table-grid-line)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 7px',
              borderRadius: 999,
              background: 'var(--chip-bg)',
              color: accent,
              fontWeight: 700,
              fontSize: 10.5,
              flexShrink: 0,
            }}
          >
            <IconForKind kind={n.tablekind} category={n.category} />
            {n.kind_label}
          </span>
          <span className="mono" style={{ fontWeight: 700, fontSize: 11.5, color: 'var(--text)' }}>
            [{n.key}]
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {n.is_orphan && (
            <span className="pill pill-muted" style={{ fontSize: 9.5, padding: '1px 6px' }}>
              고아
            </span>
          )}
          {d.hasWarning && (
            <span title={d.warningMsg} style={{ color: 'var(--warn-fg)', display: 'inline-flex' }}>
              <AlertTriangle size={13} />
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      <div style={{ padding: '7px 10px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}>
        {n.memo && (
          <div
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--text)',
              lineHeight: 1.35,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              whiteSpace: 'pre-line',
            }}
          >
            {n.memo}
          </div>
        )}

        {/* Voice script subtitle + instant ▶ play */}
        {firstVoice && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 7px',
              borderRadius: 8,
              background: 'var(--surface-alt)',
              border: '1px solid var(--border)',
            }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                d.onPlayVoice(firstVoice.file_path, firstVoice.script_text, firstVoice.record_file_code);
              }}
              style={{
                width: 22,
                height: 22,
                borderRadius: 999,
                border: 'none',
                background: 'var(--primary)',
                color: 'var(--primary-fg)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
              title={firstVoice.file_path}
            >
              <Play size={11} fill="currentColor" />
            </button>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--text)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {firstVoice.script_text || firstVoice.file_path.split('/').pop()}
              </div>
              {playableVoices.length > 1 && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                  +{playableVoices.length - 1}개 음원
                </div>
              )}
            </div>
          </div>
        )}

        {/* Call transfer RSI / UUI */}
        {n.transfer_info && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {(n.transfer_info.dn || n.transfer_info.acd) && (
              <span className="pill pill-err mono" style={{ fontSize: 10.5 }}>
                RSI {n.transfer_info.dn || n.transfer_info.acd}
              </span>
            )}
            {n.transfer_info.pop_data && (
              <span className="pill pill-chip mono" style={{ fontSize: 10.5 }}>
                UUI {n.transfer_info.pop_data}
              </span>
            )}
          </div>
        )}

        {/* Link scenario jump pill */}
        {n.link_scenario && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              d.onJumpScenario?.(n.link_scenario!);
            }}
            className="pill pill-chip mono"
            style={{
              cursor: 'pointer',
              justifyContent: 'space-between',
              width: '100%',
              fontSize: 11,
              padding: '4px 8px',
            }}
          >
            <span>→ {n.link_scenario}</span>
            <ExternalLink size={11} />
          </button>
        )}

        {/* Variables count summary */}
        {n.variables.length > 0 && (
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            변수 {n.variables.length}건 · {n.variables.slice(0, 2).map((v) => v.name || v.expr).join(', ')}
          </div>
        )}
      </div>

      <Handle
        type="source"
        position={sourcePosition || Position.Right}
        style={{ background: accent, width: 8, height: 8, border: '2px solid var(--surface)' }}
      />
    </div>
  );
};
