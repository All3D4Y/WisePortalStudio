import React from 'react';
import { NodeProps } from '@xyflow/react';
import { AlertTriangle, Layers, Lock, Minimize2 } from 'lucide-react';
import { ScenarioGroupMeta, ScenarioNodeDto } from '../../types/studio';

export interface WiseGroupFrameData extends Record<string, unknown> {
  group: ScenarioGroupMeta;
  members: ScenarioNodeDto[];
  internalEdgeCount: number;
  frameWidth: number;
  frameHeight: number;
  isLocked?: boolean;
  hasWarning: boolean;
  warningMsg?: string;
  onToggleCollapse?: (groupId: string) => void;
}

export const WiseGroupFrame: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as unknown as WiseGroupFrameData;
  const g = d.group;
  const members = d.members || [];
  const accent = g.color || 'var(--primary)';

  return (
    <div
      style={{
        width: d.frameWidth,
        height: d.frameHeight,
        borderRadius: 14,
        background: selected
          ? 'color-mix(in srgb, var(--primary) 8%, transparent)'
          : 'color-mix(in srgb, var(--primary) 4.5%, transparent)',
        border: selected
          ? `2px solid var(--primary)`
          : `1.5px dashed color-mix(in srgb, ${accent} 52%, var(--border))`,
        boxShadow: selected ? '0 0 0 3px color-mix(in srgb, var(--primary) 16%, transparent)' : 'none',
        position: 'relative',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        transition: 'border-color 140ms ease, background 140ms ease',
      }}
    >
      {/* Interactive Top Header Bar (drag whole group, select group, right-click menu, or fold/collapse) */}
      <div
        style={{
          height: 34,
          padding: '0 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderRadius: '12px 12px 0 0',
          background: selected
            ? 'color-mix(in srgb, var(--primary) 16%, var(--surface))'
            : 'color-mix(in srgb, var(--primary) 10%, var(--surface))',
          borderBottom: `1px solid color-mix(in srgb, ${accent} 24%, var(--border))`,
          pointerEvents: 'auto',
          cursor: d.isLocked ? 'default' : 'grab',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Layers size={13} style={{ color: accent, flexShrink: 0 }} />
          <span
            style={{
              fontWeight: 800,
              fontSize: 12,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {g.name}
          </span>
          <span className="pill pill-chip mono" style={{ fontSize: 10, padding: '1px 6px', flexShrink: 0 }}>
            {members.length}노드
          </span>
          {d.isLocked && (
            <span
              className="pill pill-muted"
              title="그룹 위치 잠금됨 (우클릭으로 해제)"
              style={{ fontSize: 9.5, padding: '1px 5px', color: 'var(--primary)', flexShrink: 0 }}
            >
              <Lock size={9.5} />
            </span>
          )}
          {d.hasWarning && (
            <span title={d.warningMsg} style={{ color: 'var(--warn-fg)', display: 'inline-flex', flexShrink: 0 }}>
              <AlertTriangle size={12} />
            </span>
          )}
        </div>

        <button
          type="button"
          className="studio-btn is-sm nodrag nopan"
          style={{
            height: 22,
            padding: '0 7px',
            fontSize: 10.5,
            borderRadius: 6,
            background: 'var(--surface)',
            flexShrink: 0,
          }}
          title="그룹 접기 (하나의 카드로 축소)"
          onClick={(e) => {
            e.stopPropagation();
            d.onToggleCollapse?.(g.id);
          }}
        >
          <Minimize2 size={10} />
          접기
        </button>
      </div>
    </div>
  );
};
