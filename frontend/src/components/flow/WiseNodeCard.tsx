import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import {
  AlertTriangle,
  Calendar,
  Clock,
  ExternalLink,
  GitBranch,
  Lock,
  PhoneForwarded,
  PhoneOff,
  Play,
  PlayCircle,
  Server,
  StickyNote,
  Terminal,
  Volume2,
} from 'lucide-react';
import { ScenarioNodeDto } from '../../types/studio';

export interface WiseFlowNodeData extends Record<string, unknown> {
  node: ScenarioNodeDto;
  branchCount: number;
  hasWarning: boolean;
  warningMsg?: string;
  isHighlighted?: boolean;
  isLocked?: boolean;
  isSpliceReady?: boolean;
  simStepNumber?: number;
  isSimActive?: boolean;
  activeAudioPath?: string | null;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onJumpScenario?: (fileName: string) => void;
  __origPos: { x: number; y: number };
}

function accentForNode(n: ScenarioNodeDto): string {
  if (n.tablekind === 0) return 'var(--ok-fg)';
  if (n.tablekind === 10) return 'var(--primary-2)';
  switch (n.category) {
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

function IconForKind({ kind }: { kind: number }) {
  const size = 12;
  if (kind === 0) return <PlayCircle size={size} />;
  if (kind === 1 || kind === 2 || kind === 3) return <Volume2 size={size} />;
  if (kind === 8) return <Calendar size={size} />;
  if (kind === 9) return <Clock size={size} />;
  if (kind === 6) return <PhoneForwarded size={size} />;
  if (kind === 5) return <PhoneOff size={size} />;
  if (kind === 10) return <ExternalLink size={size} />;
  if (kind === 13) return <Server size={size} />;
  if (kind === 40) return <StickyNote size={size} />;
  if (kind === 15) return <Terminal size={size} />;
  return <GitBranch size={size} />;
}

export const WiseNodeCard: React.FC<NodeProps> = ({ data, selected, sourcePosition, targetPosition }) => {
  const d = data as unknown as WiseFlowNodeData;
  const n = d.node;
  const accent = accentForNode(n);
  const playableVoices = n.voices.filter(
    (v) => v.source_field === 'SelectVoice' && v.kind.toLowerCase() === 'file' && v.file_path
  );
  const firstVoice = playableVoices[0];
  const isPlayingThis = !!(firstVoice && d.activeAudioPath && d.activeAudioPath === firstVoice.file_path);

  const borderColor = d.isSpliceReady
    ? 'var(--ok-fg)'
    : d.isSimActive
    ? 'var(--ok-fg)'
    : d.simStepNumber !== undefined
    ? 'var(--ok-fg)'
    : selected
    ? 'var(--primary)'
    : d.isHighlighted
    ? 'var(--oxe)'
    : isPlayingThis
    ? 'var(--primary)'
    : d.hasWarning
    ? 'var(--warn-border)'
    : 'var(--border)';

  return (
    <div style={{ position: 'relative', width: 262 }}>
      {d.simStepNumber !== undefined && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: -10,
            left: -10,
            zIndex: 14,
            minWidth: 22,
            height: 22,
            padding: '0 6px',
            borderRadius: 999,
            background: d.isSimActive ? 'var(--ok-fg)' : 'var(--primary)',
            color: '#ffffff',
            border: '2px solid var(--surface)',
            fontSize: 11,
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: 'var(--shadow-card)',
            pointerEvents: 'none',
          }}
        >
          {d.simStepNumber}
        </div>
      )}
      <div
        className={
          d.isSpliceReady
            ? 'wise-node-splice-ready'
            : d.isSimActive
            ? 'wise-node-sim-active'
            : undefined
        }
        style={{
          width: 262,
          borderRadius: 12,
          background: n.is_memo ? 'var(--warn-bg)' : 'var(--surface)',
          border: d.isSpliceReady
            ? '2px dashed var(--ok-fg)'
            : n.is_orphan
            ? '1.5px dashed var(--muted)'
            : `1.5px solid ${borderColor}`,
          boxShadow: selected || d.isHighlighted || d.simStepNumber !== undefined ? 'var(--shadow-hover)' : 'var(--shadow-card)',
          opacity: n.is_orphan ? 0.68 : 1,
          overflow: 'hidden',
          transition: 'box-shadow 140ms ease, border-color 140ms ease',
        }}
      >
        <div style={{ height: 3.5, background: accent }} />

      {/* Header row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '7px 10px 6px',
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
            <IconForKind kind={n.tablekind} />
            {n.kind_label}
          </span>
          <span className="mono" style={{ fontWeight: 800, fontSize: 11.5, color: 'var(--text)' }}>
            [{n.key}]
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {d.isLocked && (
            <span
              className="pill pill-muted"
              title="위치 잠금됨 (재정렬·드래그 고정 · 우클릭으로 해제)"
              style={{ fontSize: 9.5, padding: '1px 5px', color: 'var(--primary)', gap: 2 }}
            >
              <Lock size={9.5} />
            </span>
          )}
          {d.branchCount > 1 && (
            <span className="pill pill-muted mono" style={{ fontSize: 9.5, padding: '1px 5px' }}>
              분기 {d.branchCount}
            </span>
          )}
          {n.is_orphan && (
            <span className="pill pill-muted" style={{ fontSize: 9.5, padding: '1px 5px' }}>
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
      <div style={{ padding: '7px 10px 9px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {n.memo && (
          <div
            style={{
              fontSize: 11.5,
              fontWeight: 700,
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
              alignItems: 'flex-start',
              gap: 7,
              padding: '6px 8px',
              borderRadius: 8,
              background: isPlayingThis ? 'var(--chip-bg)' : 'var(--surface-alt)',
              border: `1px solid ${isPlayingThis ? 'var(--primary)' : 'var(--border)'}`,
            }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                d.onPlayVoice(firstVoice.file_path, firstVoice.script_text, firstVoice.record_file_code);
              }}
              style={{
                width: 24,
                height: 24,
                borderRadius: 999,
                border: 'none',
                background: 'var(--primary)',
                color: 'var(--primary-fg)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                marginTop: 1,
              }}
              title={firstVoice.file_path}
            >
              {isPlayingThis ? <Volume2 size={12} /> : <Play size={11} fill="currentColor" />}
            </button>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--text)',
                  lineHeight: 1.38,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {firstVoice.script_text || firstVoice.file_path.split('/').pop()}
              </div>
              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {firstVoice.file_path.split('/').pop()}
                {playableVoices.length > 1 ? ` (+${playableVoices.length - 1})` : ''}
              </div>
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

        {/* Server Comm Packet */}
        {n.server_comm && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {Boolean((n.server_comm as Record<string, Record<string, string>>).send_packet?.name) && (
              <span className="pill pill-muted mono" style={{ fontSize: 10 }}>
                송신 {(n.server_comm as Record<string, Record<string, string>>).send_packet.packet_code}
              </span>
            )}
            {Boolean((n.server_comm as Record<string, Record<string, string>>).recv_packet?.name) && (
              <span className="pill pill-muted mono" style={{ fontSize: 10 }}>
                수신 {(n.server_comm as Record<string, Record<string, string>>).recv_packet.packet_code}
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
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            변수 {n.variables.length} · {n.variables.slice(0, 3).map((v) => v.name || v.expr).join(', ')}
          </div>
        )}
      </div>
      </div>

      {/* Unclipped Handles rendered outside overflow:hidden card with high z-index for effortless drag-connect */}
      {n.tablekind !== 0 && n.tablekind !== 40 && (
        <Handle
          type="target"
          position={targetPosition || Position.Left}
          className="wise-handle"
          style={{ background: accent, width: 12, height: 12, border: '2px solid var(--surface)' }}
        />
      )}
      {n.tablekind !== 40 && (
        <Handle
          type="source"
          position={sourcePosition || Position.Right}
          className="wise-handle"
          style={{ background: accent, width: 12, height: 12, border: '2px solid var(--surface)' }}
        />
      )}
    </div>
  );
};
