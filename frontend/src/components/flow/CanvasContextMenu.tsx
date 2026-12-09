import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignLeft,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  BookmarkPlus,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  GitBranchPlus,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  PlusCircle,
  Settings2,
  Sparkles,
  Trash2,
  Ungroup,
  Unlock,
} from 'lucide-react';
import { ADVANCED_NODE_CATALOG, CORE_NODE_CATALOG, PaletteNodeMeta } from '../../editor/nodeFactory';
import { AlignAction } from '../../editor/snapGuides';
import { ScenarioEdgeDto, ScenarioGroupMeta, ScenarioNodeDto, ScenarioPresetDto } from '../../types/studio';

export type ContextMenuTarget =
  | { kind: 'pane'; clientX: number; clientY: number; flowPos: { x: number; y: number } }
  | {
      kind: 'drop-connect';
      clientX: number;
      clientY: number;
      sourceId: string;
      sourceLabel: string;
      flowPos: { x: number; y: number };
    }
  | { kind: 'node'; clientX: number; clientY: number; node: ScenarioNodeDto }
  | { kind: 'selection'; clientX: number; clientY: number; nodeKeys: string[] }
  | { kind: 'group'; clientX: number; clientY: number; group: ScenarioGroupMeta }
  | { kind: 'edge'; clientX: number; clientY: number; edge: ScenarioEdgeDto };

const INSERTABLE_CORE_CATALOG = CORE_NODE_CATALOG.filter((m) => m.tablekind !== 5 && m.tablekind !== 6 && m.tablekind !== 40);
const INSERTABLE_ADV_CATALOG = ADVANCED_NODE_CATALOG.filter((m) => m.tablekind !== 5 && m.tablekind !== 6 && m.tablekind !== 40);

interface CanvasContextMenuProps {
  target: ContextMenuTarget;
  presets: ScenarioPresetDto[];
  hasClipboard: boolean;
  hidePresetsSubmenu?: boolean;
  missingHolidayOnNode?: boolean;
  onClose: () => void;
  onAddNodeAt: (tablekind: number, flowPos: { x: number; y: number }) => void;
  onAddConnectedNodeAt?: (sourceId: string, tablekind: number, flowPos: { x: number; y: number }) => void;
  onInsertNodeOnEdge?: (edge: ScenarioEdgeDto, tablekind: number) => void;
  onAlignSelectedNodes?: (nodeKeys: string[], action: AlignAction) => void;
  lockedNodeKeys?: Set<string>;
  onToggleLockNodes?: (nodeKeys: string[], lock: boolean) => void;
  onInsertPresetAt: (preset: ScenarioPresetDto, flowPos: { x: number; y: number }) => void;
  onOpenPresetManager: () => void;
  onAddConnectedNode: (
    sourceNode: ScenarioNodeDto,
    tablekind: number,
    edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }
  ) => void;
  onInspectNode: (nodeKey: string) => void;
  onDuplicateNodes: (nodeKeys: string[]) => void;
  onCopyNodes: (nodeKeys: string[]) => void;
  onPasteAt: (flowPos: { x: number; y: number }) => void;
  onDeleteNodes: (nodeKeys: string[]) => void;
  onGroupNodes: (nodeKeys: string[]) => void;
  onSaveSelectionAsPreset: (nodeKeys: string[], defaultName?: string) => void;
  onInspectGroup: (groupId: string) => void;
  onToggleGroupCollapse: (groupId: string) => void;
  onUngroup: (groupId: string) => void;
  onDuplicateGroup: (groupId: string) => void;
  onCopyGroup: (groupId: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onInspectEdge: (edgeId: string) => void;
  onToggleEdgeEnabled: (edge: ScenarioEdgeDto) => void;
  onDeleteEdge: (edgeId: string) => void;
}

const menuItemStyle: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '6px 10px',
  border: 'none',
  borderRadius: 7,
  background: 'transparent',
  color: 'var(--text)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  textAlign: 'left',
};

const kbdStyle: React.CSSProperties = {
  fontSize: 10.5,
  color: 'var(--muted)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

const dividerStyle: React.CSSProperties = {
  height: 1,
  background: 'var(--border)',
  margin: '4px 6px',
};

const SideFlyout: React.FC<{
  flipLeft: boolean;
  onMouseEnter?: () => void;
  children: React.ReactNode;
}> = ({ flipLeft, onMouseEnter, children }) => {
  const flyRef = useRef<HTMLDivElement>(null);
  const [topOffset, setTopOffset] = useState(-6);

  useLayoutEffect(() => {
    const el = flyRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const vh = window.innerHeight;
    let delta = 0;
    if (rect.bottom > vh - pad) {
      delta -= rect.bottom - (vh - pad);
    }
    if (rect.top + delta < pad) {
      delta = pad - rect.top;
    }
    if (delta !== 0) {
      setTopOffset(-6 + delta);
    }
  }, []);

  return (
    <div
      ref={flyRef}
      onMouseEnter={onMouseEnter}
      style={{
        position: 'absolute',
        top: topOffset,
        ...(flipLeft ? { right: 'calc(100% + 4px)' } : { left: 'calc(100% + 4px)' }),
        width: 236,
        zIndex: 75,
        overflow: 'visible',
      }}
    >
      {/* Invisible bridge spanning the gap between parent menu and flyout so diagonal pointer movement never drops hover */}
      <div
        aria-hidden="true"
        onMouseEnter={onMouseEnter}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          width: 14,
          ...(flipLeft ? { right: -12 } : { left: -12 }),
          background: 'transparent',
          pointerEvents: 'auto',
        }}
      />
      <div
        style={{
          maxHeight: 'calc(100vh - 20px)',
          overflowY: 'auto',
          padding: 5,
          borderRadius: 11,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {children}
      </div>
    </div>
  );
};

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  target,
  presets,
  hasClipboard,
  hidePresetsSubmenu = false,
  missingHolidayOnNode,
  onClose,
  onAddNodeAt,
  onAddConnectedNodeAt,
  onInsertNodeOnEdge,
  onAlignSelectedNodes,
  lockedNodeKeys,
  onToggleLockNodes,
  onInsertPresetAt,
  onOpenPresetManager,
  onAddConnectedNode,
  onInspectNode,
  onDuplicateNodes,
  onCopyNodes,
  onPasteAt,
  onDeleteNodes,
  onGroupNodes,
  onSaveSelectionAsPreset,
  onInspectGroup,
  onToggleGroupCollapse,
  onUngroup,
  onDuplicateGroup,
  onCopyGroup,
  onDeleteGroup,
  onInspectEdge,
  onToggleEdgeEnabled,
  onDeleteEdge,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: target.clientX, top: target.clientY });
  type SubmenuId = 'advanced' | 'preset' | 'connect-core' | 'connect-adv' | 'drop-adv' | 'insert-between' | 'align';
  const [activeSubmenu, setActiveSubmenu] = useState<SubmenuId | null>(null);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);
  const submenuTimerRef = useRef<number | null>(null);

  const cancelSubmenuTimer = () => {
    if (submenuTimerRef.current !== null) {
      window.clearTimeout(submenuTimerRef.current);
      submenuTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => cancelSubmenuTimer();
  }, []);

  // Grace period (280ms) when leaving an open submenu trigger or moving diagonally across sibling items
  const scheduleSubmenuClose = () => {
    cancelSubmenuTimer();
    if (activeSubmenu === null) return;
    submenuTimerRef.current = window.setTimeout(() => {
      submenuTimerRef.current = null;
      setActiveSubmenu(null);
    }, 280);
  };

  // Instant open when idle; 220ms grace when switching from another open submenu so diagonal paths don't hijack
  const handleTriggerHover = (id: SubmenuId) => {
    cancelSubmenuTimer();
    if (activeSubmenu === id) return;
    if (activeSubmenu === null) {
      setActiveSubmenu(id);
      return;
    }
    submenuTimerRef.current = window.setTimeout(() => {
      submenuTimerRef.current = null;
      setActiveSubmenu(id);
    }, 220);
  };

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(pad, Math.min(target.clientX, vw - rect.width - pad));
    const top = Math.max(pad, Math.min(target.clientY, vh - rect.height - pad));
    setPos({ left, top });
    setSubmenuFlipLeft(left + rect.width + 245 > vw);
  }, [target]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const renderNodeFlyoutItems = (items: PaletteNodeMeta[], onPick: (meta: PaletteNodeMeta) => void) =>
    items.map((meta) => (
      <button
        key={meta.tablekind}
        type="button"
        className="ctx-menu-item"
        style={menuItemStyle}
        onClick={() => {
          onPick(meta);
          onClose();
        }}
      >
        <span style={{ fontWeight: 600 }}>{meta.label}</span>
        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
      </button>
    ));

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: 232,
        padding: 5,
        borderRadius: 11,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        zIndex: 70,
        userSelect: 'none',
      }}
    >
      {/* 1. EMPTY PANE: Immediate 10 Core Nodes + Side Flyout for Advanced Nodes & Presets */}
      {target.kind === 'pane' && (
        <>
          <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
            노드 추가
          </div>
          {CORE_NODE_CATALOG.map((meta) => (
            <button
              key={meta.tablekind}
              type="button"
              className="ctx-menu-item"
              style={menuItemStyle}
              onMouseEnter={scheduleSubmenuClose}
              onClick={() => {
                onAddNodeAt(meta.tablekind, target.flowPos);
                onClose();
              }}
            >
              <span style={{ fontWeight: 600 }}>{meta.label}</span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
            </button>
          ))}

          <div style={dividerStyle} />

          {/* Side Flyout: Rarely Used Nodes */}
          <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('advanced')}>
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...menuItemStyle, fontWeight: 600, color: 'var(--text)' }}
              onClick={() => {
                cancelSubmenuTimer();
                setActiveSubmenu((cur) => (cur === 'advanced' ? null : 'advanced'));
              }}
            >
              <span>더보기 ({ADVANCED_NODE_CATALOG.length})</span>
              <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
            </button>
            {activeSubmenu === 'advanced' && (
              <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                  가끔 쓰는 노드
                </div>
                {renderNodeFlyoutItems(ADVANCED_NODE_CATALOG, (meta) => onAddNodeAt(meta.tablekind, target.flowPos))}
              </SideFlyout>
            )}
          </div>

          {/* Side Flyout: Presets */}
          {!hidePresetsSubmenu && (
            <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('preset')}>
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...menuItemStyle, fontWeight: 700, color: 'var(--primary)' }}
              onClick={() => {
                cancelSubmenuTimer();
                setActiveSubmenu((cur) => (cur === 'preset' ? null : 'preset'));
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={13} />
                프리셋 추가
              </span>
              <ChevronRight size={13} />
            </button>
            {activeSubmenu === 'preset' && (
              <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                  저장된 프리셋 ({presets.length})
                </div>
                {presets.length === 0 && (
                  <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--muted)' }}>저장된 프리셋 없음</div>
                )}
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="ctx-menu-item"
                    style={{ ...menuItemStyle, flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}
                    onClick={() => {
                      onInsertPresetAt(p, target.flowPos);
                      onClose();
                    }}
                  >
                    <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 700, fontSize: 12 }}>{p.name}</span>
                      <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                        {p.node_count}노드
                      </span>
                    </div>
                    {p.description && (
                      <div style={{ fontSize: 10.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                        {p.description}
                      </div>
                    )}
                  </button>
                ))}
                <div style={dividerStyle} />
                <button
                  type="button"
                  className="ctx-menu-item"
                  style={{ ...menuItemStyle, color: 'var(--primary)', fontWeight: 700 }}
                  onClick={() => {
                    onOpenPresetManager();
                    onClose();
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Settings2 size={12} />
                    프리셋 관리 · 편집...
                  </span>
                </button>
              </SideFlyout>
            )}
          </div>
          )}

          {hasClipboard && (
            <>
              <div style={dividerStyle} />
              <button
                type="button"
                className="ctx-menu-item"
                style={menuItemStyle}
                onMouseEnter={scheduleSubmenuClose}
                onClick={() => {
                  onPasteAt(target.flowPos);
                  onClose();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <ClipboardPaste size={13} />
                  붙여넣기
                </span>
                <span style={kbdStyle}>Ctrl+V</span>
              </button>
            </>
          )}
        </>
      )}

      {/* 1B. DROP-CONNECT: Drag out-handle onto empty canvas -> instant connected node picker */}
      {target.kind === 'drop-connect' && onAddConnectedNodeAt && (
        <>
          <div
            style={{
              padding: '3px 9px 5px',
              fontSize: 10.5,
              fontWeight: 700,
              color: 'var(--primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              연결 후 추가 · {target.sourceLabel} →
            </span>
          </div>
          {CORE_NODE_CATALOG.map((meta) => (
            <button
              key={meta.tablekind}
              type="button"
              className="ctx-menu-item"
              style={menuItemStyle}
              onMouseEnter={scheduleSubmenuClose}
              onClick={() => {
                onAddConnectedNodeAt(target.sourceId, meta.tablekind, target.flowPos);
                onClose();
              }}
            >
              <span style={{ fontWeight: 600 }}>{meta.label}</span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
            </button>
          ))}

          <div style={dividerStyle} />

          <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('drop-adv')}>
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...menuItemStyle, fontWeight: 600, color: 'var(--text)' }}
              onClick={() => {
                cancelSubmenuTimer();
                setActiveSubmenu((cur) => (cur === 'drop-adv' ? null : 'drop-adv'));
              }}
            >
              <span>더보기 ({ADVANCED_NODE_CATALOG.length})</span>
              <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
            </button>
            {activeSubmenu === 'drop-adv' && (
              <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                  가끔 쓰는 노드
                </div>
                {renderNodeFlyoutItems(ADVANCED_NODE_CATALOG, (meta) =>
                  onAddConnectedNodeAt(target.sourceId, meta.tablekind, target.flowPos)
                )}
              </SideFlyout>
            )}
          </div>
        </>
      )}

      {/* 2. MULTI-SELECTION (2+ Nodes): Group / Align / Save Preset / Duplicate / Copy / Delete */}
      {target.kind === 'selection' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
            선택된 노드 {target.nodeKeys.length}개
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={{ ...menuItemStyle, color: 'var(--primary)', fontWeight: 700 }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onGroupNodes(target.nodeKeys);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Layers size={13} />
              그룹으로 묶기
            </span>
          </button>

          {onAlignSelectedNodes && (
            <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('align')}>
              <button
                type="button"
                className="ctx-menu-item"
                style={{ ...menuItemStyle, fontWeight: 600 }}
                onClick={() => {
                  cancelSubmenuTimer();
                  setActiveSubmenu((cur) => (cur === 'align' ? null : 'align'));
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <AlignLeft size={13} />
                  줄맞춤 · 간격
                </span>
                <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
              </button>
              {activeSubmenu === 'align' && (
                <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    가로 정렬
                  </div>
                  {(
                    [
                      { action: 'left', label: '왼쪽 맞춤', icon: <AlignStartVertical size={13} /> },
                      { action: 'center-x', label: '가로 중앙 맞춤', icon: <AlignCenterVertical size={13} /> },
                      { action: 'right', label: '오른쪽 맞춤', icon: <AlignEndVertical size={13} /> },
                    ] as Array<{ action: AlignAction; label: string; icon: React.ReactNode }>
                  ).map((item) => (
                    <button
                      key={item.action}
                      type="button"
                      className="ctx-menu-item"
                      style={menuItemStyle}
                      onClick={() => {
                        onAlignSelectedNodes(target.nodeKeys, item.action);
                        onClose();
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        {item.icon}
                        {item.label}
                      </span>
                    </button>
                  ))}
                  <div style={dividerStyle} />
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    세로 정렬
                  </div>
                  {(
                    [
                      { action: 'top', label: '위쪽 맞춤', icon: <AlignStartHorizontal size={13} /> },
                      { action: 'center-y', label: '세로 중앙 맞춤', icon: <AlignCenterHorizontal size={13} /> },
                      { action: 'bottom', label: '아래쪽 맞춤', icon: <AlignEndHorizontal size={13} /> },
                    ] as Array<{ action: AlignAction; label: string; icon: React.ReactNode }>
                  ).map((item) => (
                    <button
                      key={item.action}
                      type="button"
                      className="ctx-menu-item"
                      style={menuItemStyle}
                      onClick={() => {
                        onAlignSelectedNodes(target.nodeKeys, item.action);
                        onClose();
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        {item.icon}
                        {item.label}
                      </span>
                    </button>
                  ))}
                  {target.nodeKeys.length >= 3 && (
                    <>
                      <div style={dividerStyle} />
                      <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                        균등 배치 (3개 이상)
                      </div>
                      <button
                        type="button"
                        className="ctx-menu-item"
                        style={menuItemStyle}
                        onClick={() => {
                          onAlignSelectedNodes(target.nodeKeys, 'distribute-x');
                          onClose();
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                          <AlignHorizontalSpaceAround size={13} />
                          가로 간격 균등
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ctx-menu-item"
                        style={menuItemStyle}
                        onClick={() => {
                          onAlignSelectedNodes(target.nodeKeys, 'distribute-y');
                          onClose();
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                          <AlignVerticalSpaceAround size={13} />
                          세로 간격 균등
                        </span>
                      </button>
                    </>
                  )}
                </SideFlyout>
              )}
            </div>
          )}

          {onToggleLockNodes && (() => {
            const lockedCount = target.nodeKeys.filter((k) => lockedNodeKeys?.has(k)).length;
            const allLocked = lockedCount === target.nodeKeys.length;
            const someLocked = lockedCount > 0 && !allLocked;
            return (
              <>
                <button
                  type="button"
                  className="ctx-menu-item"
                  style={menuItemStyle}
                  onMouseEnter={scheduleSubmenuClose}
                  onClick={() => {
                    onToggleLockNodes(target.nodeKeys, !allLocked);
                    onClose();
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    {allLocked ? <Unlock size={13} /> : <Lock size={13} />}
                    {allLocked ? '선택 위치 잠금 해제' : '선택 위치 잠금'}
                  </span>
                </button>
                {someLocked && (
                  <button
                    type="button"
                    className="ctx-menu-item"
                    style={menuItemStyle}
                    onMouseEnter={scheduleSubmenuClose}
                    onClick={() => {
                      onToggleLockNodes(target.nodeKeys, false);
                      onClose();
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <Unlock size={13} />
                      선택 위치 잠금 해제 ({lockedCount})
                    </span>
                  </button>
                )}
              </>
            );
          })()}

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onSaveSelectionAsPreset(target.nodeKeys);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <BookmarkPlus size={13} />
              프리셋으로 저장
            </span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onDuplicateNodes(target.nodeKeys);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              선택 복제
            </span>
            <span style={kbdStyle}>Ctrl+D</span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onCopyNodes(target.nodeKeys);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              선택 복사
            </span>
            <span style={kbdStyle}>Ctrl+C</span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={{ ...menuItemStyle, color: 'var(--err-fg)' }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onDeleteNodes(target.nodeKeys);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Trash2 size={13} />
              선택 삭제
            </span>
            <span style={kbdStyle}>Del</span>
          </button>
        </>
      )}

      {/* 3. SINGLE NODE */}
      {target.kind === 'node' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
            <span>{target.node.kind_label}</span>
            <span className="mono">#{target.node.key}</span>
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onInspectNode(target.node.key);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
              <Edit3 size={13} />
              속성 편집
            </span>
          </button>

          {onToggleLockNodes && (() => {
            const isLocked = Boolean(lockedNodeKeys?.has(target.node.key));
            return (
              <button
                type="button"
                className="ctx-menu-item"
                style={menuItemStyle}
                onMouseEnter={scheduleSubmenuClose}
                onClick={() => {
                  onToggleLockNodes([target.node.key], !isLocked);
                  onClose();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  {isLocked ? <Unlock size={13} /> : <Lock size={13} />}
                  {isLocked ? '위치 잠금 해제' : '위치 잠금'}
                </span>
              </button>
            );
          })()}

          {missingHolidayOnNode && (
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...menuItemStyle, color: 'var(--warn-fg)', fontWeight: 700 }}
              onMouseEnter={scheduleSubmenuClose}
              onClick={() => {
                onAddConnectedNode(target.node, 1, { tag_type: 'A', tag_value: 'holiday', text: 'Day : holiday' });
                onClose();
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Sparkles size={13} />
                공휴일(holiday) 분기 추가
              </span>
            </button>
          )}

          {target.node.tablekind !== 5 && target.node.tablekind !== 6 && target.node.tablekind !== 40 && (
            <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('connect-core')}>
              <button
                type="button"
                className="ctx-menu-item"
                style={menuItemStyle}
                onClick={() => {
                  cancelSubmenuTimer();
                  setActiveSubmenu((cur) => (cur === 'connect-core' ? null : 'connect-core'));
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--primary)', fontWeight: 600 }}>
                  <GitBranchPlus size={13} />
                  다음 노드 연결 추가
                </span>
                <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
              </button>
              {activeSubmenu === 'connect-core' && (
                <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    자주 쓰는 노드
                  </div>
                  {renderNodeFlyoutItems(CORE_NODE_CATALOG, (meta) => onAddConnectedNode(target.node, meta.tablekind))}
                  <div style={dividerStyle} />
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    가끔 쓰는 노드
                  </div>
                  {renderNodeFlyoutItems(ADVANCED_NODE_CATALOG, (meta) => onAddConnectedNode(target.node, meta.tablekind))}
                </SideFlyout>
              )}
            </div>
          )}

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            disabled={target.node.tablekind === 0}
            style={{ ...menuItemStyle, opacity: target.node.tablekind === 0 ? 0.4 : 1 }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onDuplicateNodes([target.node.key]);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              노드 복제
            </span>
            <span style={kbdStyle}>Ctrl+D</span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            disabled={target.node.tablekind === 0}
            style={{ ...menuItemStyle, opacity: target.node.tablekind === 0 ? 0.4 : 1 }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onCopyNodes([target.node.key]);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              노드 복사
            </span>
            <span style={kbdStyle}>Ctrl+C</span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            disabled={target.node.tablekind === 0}
            style={{
              ...menuItemStyle,
              color: target.node.tablekind === 0 ? 'var(--muted)' : 'var(--err-fg)',
              opacity: target.node.tablekind === 0 ? 0.4 : 1,
            }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onDeleteNodes([target.node.key]);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Trash2 size={13} />
              노드 삭제
            </span>
            <span style={kbdStyle}>Del</span>
          </button>
        </>
      )}

      {/* 4. GROUP NODE */}
      {target.kind === 'group' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--primary)', display: 'flex', justifyContent: 'space-between' }}>
            <span>그룹 · {target.group.name}</span>
            <span className="mono">{target.group.nodeKeys.length}노드</span>
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onToggleGroupCollapse(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, color: 'var(--primary)' }}>
              {target.group.collapsed ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
              {target.group.collapsed ? '그룹 펼치기' : '그룹 접기'}
            </span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onInspectGroup(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
              <Edit3 size={13} />
              그룹 세부 편집
            </span>
          </button>

          {onToggleLockNodes && (() => {
            const allLocked =
              target.group.nodeKeys.length > 0 &&
              target.group.nodeKeys.every((k) => lockedNodeKeys?.has(k));
            return (
              <button
                type="button"
                className="ctx-menu-item"
                style={menuItemStyle}
                onClick={() => {
                  onToggleLockNodes(target.group.nodeKeys, !allLocked);
                  onClose();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  {allLocked ? <Unlock size={13} /> : <Lock size={13} />}
                  {allLocked ? '그룹 위치 잠금 해제' : '그룹 위치 잠금'}
                </span>
              </button>
            );
          })()}

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onSaveSelectionAsPreset(target.group.nodeKeys, target.group.name);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <BookmarkPlus size={13} />
              프리셋으로 저장
            </span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onUngroup(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Ungroup size={13} />
              그룹 해제
            </span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onDuplicateGroup(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              그룹 복제
            </span>
            <span style={kbdStyle}>Ctrl+D</span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onCopyGroup(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} />
              그룹 복사
            </span>
            <span style={kbdStyle}>Ctrl+C</span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={{ ...menuItemStyle, color: 'var(--err-fg)' }}
            onClick={() => {
              onDeleteGroup(target.group.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Trash2 size={13} />
              그룹 전체 삭제
            </span>
            <span style={kbdStyle}>Del</span>
          </button>
        </>
      )}

      {/* 5. EDGE */}
      {target.kind === 'edge' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
            <span>연결선</span>
            <span className="mono">
              #{target.edge.source} → #{target.edge.target}
            </span>
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onInspectEdge(target.edge.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
              <Edit3 size={13} />
              분기 조건 편집
            </span>
          </button>

          {onInsertNodeOnEdge && (
            <div style={{ position: 'relative' }} onMouseEnter={() => handleTriggerHover('insert-between')}>
              <button
                type="button"
                className="ctx-menu-item"
                style={{ ...menuItemStyle, color: 'var(--primary)', fontWeight: 600 }}
                onClick={() => {
                  cancelSubmenuTimer();
                  setActiveSubmenu((cur) => (cur === 'insert-between' ? null : 'insert-between'));
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <PlusCircle size={13} />
                  중간에 노드 삽입
                </span>
                <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
              </button>
              {activeSubmenu === 'insert-between' && (
                <SideFlyout flipLeft={submenuFlipLeft} onMouseEnter={cancelSubmenuTimer}>
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    자주 쓰는 노드
                  </div>
                  {renderNodeFlyoutItems(INSERTABLE_CORE_CATALOG, (meta) =>
                    onInsertNodeOnEdge(target.edge, meta.tablekind)
                  )}
                  <div style={dividerStyle} />
                  <div style={{ padding: '3px 9px 4px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
                    가끔 쓰는 노드
                  </div>
                  {renderNodeFlyoutItems(INSERTABLE_ADV_CATALOG, (meta) =>
                    onInsertNodeOnEdge(target.edge, meta.tablekind)
                  )}
                </SideFlyout>
              )}
            </div>
          )}

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onToggleEdgeEnabled(target.edge);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              {target.edge.enabled ? <EyeOff size={13} /> : <Eye size={13} />}
              {target.edge.enabled ? '연결 비활성화' : '연결 활성화'}
            </span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={{ ...menuItemStyle, color: 'var(--err-fg)' }}
            onMouseEnter={scheduleSubmenuClose}
            onClick={() => {
              onDeleteEdge(target.edge.id);
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Trash2 size={13} />
              연결선 삭제
            </span>
            <span style={kbdStyle}>Del</span>
          </button>
        </>
      )}
    </div>
  );
};
