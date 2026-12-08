import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  ClipboardPaste,
  Copy,
  Crosshair,
  Edit3,
  Eye,
  EyeOff,
  GitBranchPlus,
  LayoutGrid,
  Plus,
  Redo2,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { ADVANCED_NODE_CATALOG, CORE_NODE_CATALOG, PaletteNodeMeta } from '../../editor/nodeFactory';
import { ScenarioEdgeDto, ScenarioNodeDto } from '../../types/studio';

export type ContextMenuTarget =
  | { kind: 'pane'; clientX: number; clientY: number; flowPos: { x: number; y: number } }
  | { kind: 'node'; clientX: number; clientY: number; node: ScenarioNodeDto }
  | { kind: 'edge'; clientX: number; clientY: number; edge: ScenarioEdgeDto };

interface CanvasContextMenuProps {
  target: ContextMenuTarget;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  hasClipboard: boolean;
  missingHolidayOnNode?: boolean;
  onClose: () => void;
  onAddNodeAt: (tablekind: number, flowPos: { x: number; y: number }) => void;
  onAddConnectedNode: (sourceNode: ScenarioNodeDto, tablekind: number, edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }) => void;
  onInspectNode: (nodeKey: string) => void;
  onDuplicateNode: (nodeKey: string) => void;
  onCopyNode: (nodeKey: string) => void;
  onPasteAt: (flowPos: { x: number; y: number }) => void;
  onDeleteNode: (nodeKey: string) => void;
  onInspectEdge: (edgeId: string) => void;
  onToggleEdgeEnabled: (edge: ScenarioEdgeDto) => void;
  onDeleteEdge: (edgeId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAutoLayout: (dir: 'dagre-lr' | 'dagre-tb') => void;
  onFitView: () => void;
}

const menuItemStyle: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '7px 10px',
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

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  target,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  hasClipboard,
  missingHolidayOnNode,
  onClose,
  onAddNodeAt,
  onAddConnectedNode,
  onInspectNode,
  onDuplicateNode,
  onCopyNode,
  onPasteAt,
  onDeleteNode,
  onInspectEdge,
  onToggleEdgeEnabled,
  onDeleteEdge,
  onUndo,
  onRedo,
  onAutoLayout,
  onFitView,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: target.clientX, top: target.clientY });
  const [showAddSubmenu, setShowAddSubmenu] = useState(false);
  const [showAdvancedNodes, setShowAdvancedNodes] = useState(false);
  const [submenuFlipLeft, setSubmenuFlipLeft] = useState(false);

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
    setSubmenuFlipLeft(left + rect.width + 230 > vw);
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

  const handlePickNodeKind = (meta: PaletteNodeMeta) => {
    if (target.kind === 'pane') {
      onAddNodeAt(meta.tablekind, target.flowPos);
    } else if (target.kind === 'node') {
      onAddConnectedNode(target.node, meta.tablekind);
    }
    onClose();
  };

  const renderNodeSubmenu = () => (
    <div
      style={{
        position: 'absolute',
        top: -4,
        ...(submenuFlipLeft ? { right: 'calc(100% + 4px)' } : { left: 'calc(100% + 4px)' }),
        width: 222,
        maxHeight: 380,
        overflowY: 'auto',
        padding: 5,
        borderRadius: 11,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        zIndex: 70,
      }}
    >
      <div style={{ padding: '4px 8px 3px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
        자주 쓰는 노드
      </div>
      {CORE_NODE_CATALOG.map((meta) => (
        <button
          key={meta.tablekind}
          type="button"
          className="ctx-menu-item"
          style={menuItemStyle}
          onClick={() => handlePickNodeKind(meta)}
        >
          <span style={{ fontWeight: 600 }}>{meta.label}</span>
          <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
        </button>
      ))}
      <div style={dividerStyle} />
      {!showAdvancedNodes ? (
        <button
          type="button"
          className="ctx-menu-item"
          style={{ ...menuItemStyle, color: 'var(--primary)', fontWeight: 700 }}
          onClick={(e) => {
            e.stopPropagation();
            setShowAdvancedNodes(true);
          }}
        >
          <span>특수 노드 더보기 ({ADVANCED_NODE_CATALOG.length})</span>
          <ChevronRight size={13} />
        </button>
      ) : (
        <>
          <div style={{ padding: '4px 8px 3px', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)' }}>
            고급 · 특수 노드
          </div>
          {ADVANCED_NODE_CATALOG.map((meta) => (
            <button
              key={meta.tablekind}
              type="button"
              className="ctx-menu-item"
              style={menuItemStyle}
              onClick={() => handlePickNodeKind(meta)}
            >
              <span style={{ fontWeight: 600 }}>{meta.label}</span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
            </button>
          ))}
        </>
      )}
    </div>
  );

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: 226,
        padding: 5,
        borderRadius: 11,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        zIndex: 65,
        userSelect: 'none',
      }}
    >
      {target.kind === 'pane' && (
        <>
          <div
            style={{ position: 'relative' }}
            onMouseEnter={() => setShowAddSubmenu(true)}
            onMouseLeave={() => setShowAddSubmenu(false)}
          >
            <button
              type="button"
              className="ctx-menu-item"
              style={menuItemStyle}
              onClick={() => setShowAddSubmenu((v) => !v)}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 700, color: 'var(--primary)' }}>
                <Plus size={14} />
                여기에 노드 추가
              </span>
              <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
            </button>
            {showAddSubmenu && renderNodeSubmenu()}
          </div>

          {hasClipboard && (
            <button
              type="button"
              className="ctx-menu-item"
              style={menuItemStyle}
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
          )}

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            disabled={!canUndo}
            style={{ ...menuItemStyle, opacity: canUndo ? 1 : 0.4, cursor: canUndo ? 'pointer' : 'default' }}
            title={undoLabel || undefined}
            onClick={() => {
              onUndo();
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, overflow: 'hidden' }}>
              <Undo2 size={13} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {undoLabel ? `되돌리기` : '되돌리기'}
              </span>
            </span>
            <span style={kbdStyle}>Ctrl+Z</span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            disabled={!canRedo}
            style={{ ...menuItemStyle, opacity: canRedo ? 1 : 0.4, cursor: canRedo ? 'pointer' : 'default' }}
            title={redoLabel || undefined}
            onClick={() => {
              onRedo();
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Redo2 size={13} />
              다시 실행
            </span>
            <span style={kbdStyle}>Ctrl+Y</span>
          </button>

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onAutoLayout('dagre-lr');
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <LayoutGrid size={13} />
              자동 정렬 (좌→우)
            </span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onAutoLayout('dagre-tb');
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <LayoutGrid size={13} />
              자동 정렬 (위→아래)
            </span>
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
            onClick={() => {
              onFitView();
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Crosshair size={13} />
              화면 전체 맞춤
            </span>
          </button>
        </>
      )}

      {target.kind === 'node' && (
        <>
          <div style={{ padding: '4px 8px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
            <span>{target.node.kind_label}</span>
            <span className="mono">#{target.node.key}</span>
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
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

          {missingHolidayOnNode && (
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...menuItemStyle, color: 'var(--warn-fg)', fontWeight: 700 }}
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
            <div
              style={{ position: 'relative' }}
              onMouseEnter={() => setShowAddSubmenu(true)}
              onMouseLeave={() => setShowAddSubmenu(false)}
            >
              <button
                type="button"
                className="ctx-menu-item"
                style={menuItemStyle}
                onClick={() => setShowAddSubmenu((v) => !v)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--primary)', fontWeight: 600 }}>
                  <GitBranchPlus size={13} />
                  다음 노드 연결 추가
                </span>
                <ChevronRight size={13} style={{ color: 'var(--muted)' }} />
              </button>
              {showAddSubmenu && renderNodeSubmenu()}
            </div>
          )}

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            disabled={target.node.tablekind === 0}
            style={{
              ...menuItemStyle,
              opacity: target.node.tablekind === 0 ? 0.4 : 1,
              cursor: target.node.tablekind === 0 ? 'default' : 'pointer',
            }}
            onClick={() => {
              onDuplicateNode(target.node.key);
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
            style={{
              ...menuItemStyle,
              opacity: target.node.tablekind === 0 ? 0.4 : 1,
              cursor: target.node.tablekind === 0 ? 'default' : 'pointer',
            }}
            onClick={() => {
              onCopyNode(target.node.key);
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
              cursor: target.node.tablekind === 0 ? 'default' : 'pointer',
            }}
            onClick={() => {
              onDeleteNode(target.node.key);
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

      {target.kind === 'edge' && (
        <>
          <div style={{ padding: '4px 8px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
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

          <button
            type="button"
            className="ctx-menu-item"
            style={menuItemStyle}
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
