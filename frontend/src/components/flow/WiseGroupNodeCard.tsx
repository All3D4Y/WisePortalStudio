import React from 'react';
import { Handle, NodeProps, Position } from '@xyflow/react';
import { AlertTriangle, Layers, Lock, Maximize2 } from 'lucide-react';
import { ScenarioGroupMeta, ScenarioNodeDto } from '../../types/studio';

export interface WiseGroupFlowNodeData extends Record<string, unknown> {
  group: ScenarioGroupMeta;
  members: ScenarioNodeDto[];
  internalEdgeCount: number;
  isLocked?: boolean;
  hasWarning: boolean;
  warningMsg?: string;
  onToggleCollapse?: (groupId: string) => void;
}

export const WiseGroupNodeCard: React.FC<NodeProps> = ({ data, selected, sourcePosition, targetPosition }) => {
  const d = data as unknown as WiseGroupFlowNodeData;
  const g = d.group;
  const members = d.members || [];
  const accent = g.color || 'var(--primary)';

  return (
    <div style={{ position: 'relative', width: 274 }}>
      <div
        style={{
          width: 274,
          borderRadius: 14,
          background: 'var(--surface)',
          border: `2px solid ${selected ? 'var(--primary)' : accent}`,
          outline: selected ? '3px solid color-mix(in srgb, var(--primary) 24%, transparent)' : '3px solid color-mix(in srgb, var(--primary) 10%, transparent)',
          boxShadow: selected ? 'var(--shadow-hover)' : 'var(--shadow-card)',
          overflow: 'hidden',
          transition: 'box-shadow 140ms ease, outline-color 140ms ease',
        }}
      >
        {/* Double stripe header bar signifying a Group */}
      <div
        style={{
          height: 5,
          background: `repeating-linear-gradient(135deg, ${accent}, ${accent} 8px, color-mix(in srgb, ${accent} 55%, var(--surface)) 8px, color-mix(in srgb, ${accent} 55%, var(--surface)) 14px)`,
        }}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '8px 11px 7px',
          background: 'var(--chip-bg)',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Layers size={14} style={{ color: accent, flexShrink: 0 }} />
          <span
            style={{
              fontWeight: 800,
              fontSize: 12.5,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {g.name}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {d.isLocked && (
            <span
              className="pill pill-muted"
              title="그룹 위치 잠금됨 (우클릭으로 해제)"
              style={{ fontSize: 9.5, padding: '1px 5px', color: 'var(--primary)' }}
            >
              <Lock size={9.5} />
            </span>
          )}
          <span className="pill pill-chip mono" style={{ fontSize: 10, padding: '1px 6px' }}>
            {members.length}노드
          </span>
          {d.hasWarning && (
            <span title={d.warningMsg} style={{ color: 'var(--warn-fg)', display: 'inline-flex' }}>
              <AlertTriangle size={13} />
            </span>
          )}
          <button
            type="button"
            className="studio-btn is-sm nodrag nopan"
            style={{
              height: 22,
              padding: '0 6px',
              fontSize: 10.5,
              borderRadius: 6,
              background: 'var(--surface)',
            }}
            title="그룹 펼치기 (영역 박스로 확장)"
            onClick={(e) => {
              e.stopPropagation();
              d.onToggleCollapse?.(g.id);
            }}
          >
            <Maximize2 size={10} />
            펼치기
          </button>
        </div>
      </div>

      <div style={{ padding: '8px 11px 9px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {members.slice(0, 4).map((m) => (
            <span
              key={m.key}
              className="pill pill-muted mono"
              style={{ fontSize: 10, padding: '2px 6px', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              #{m.key} {m.kind_label}
            </span>
          ))}
          {members.length > 4 && (
            <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '2px 6px' }}>
              +{members.length - 4}
            </span>
          )}
        </div>
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
          내부 연결 {d.internalEdgeCount}건
        </div>
      </div>
      </div>

      <Handle
        type="target"
        position={targetPosition || Position.Left}
        className="wise-handle"
        style={{ background: accent, width: 12, height: 12, border: '2px solid var(--surface)' }}
      />
      <Handle
        type="source"
        position={sourcePosition || Position.Right}
        className="wise-handle"
        style={{ background: accent, width: 12, height: 12, border: '2px solid var(--surface)' }}
      />
    </div>
  );
};
