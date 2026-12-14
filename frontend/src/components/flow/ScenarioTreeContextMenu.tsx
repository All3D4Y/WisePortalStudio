import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CopyPlus,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FolderPlus,
  History,
  Info,
  Trash2,
} from 'lucide-react';
import { ScenarioTreeGroup, ScenarioTreeItem, ScenarioTreeSite } from '../../types/studio';

export type TreeContextMenuTarget =
  | { kind: 'site'; clientX: number; clientY: number; site: ScenarioTreeSite }
  | { kind: 'group'; clientX: number; clientY: number; site: ScenarioTreeSite; group: ScenarioTreeGroup }
  | {
      kind: 'scenario';
      clientX: number;
      clientY: number;
      site: ScenarioTreeSite;
      group: ScenarioTreeGroup;
      item: ScenarioTreeItem;
    };

interface ScenarioTreeContextMenuProps {
  target: TreeContextMenuTarget;
  canEdit?: boolean;
  onClose: () => void;
  onCreateGroup: (site: ScenarioTreeSite) => void;
  onRenameGroup: (site: ScenarioTreeSite, group: ScenarioTreeGroup) => void;
  onDeleteGroup: (site: ScenarioTreeSite, group: ScenarioTreeGroup) => void;
  onCreateScenario: (site: ScenarioTreeSite, group?: ScenarioTreeGroup) => void;
  onOpenScenario: (item: ScenarioTreeItem, enterEditMode: boolean) => void;
  onCopyScenario: (site: ScenarioTreeSite, group: ScenarioTreeGroup, item: ScenarioTreeItem) => void;
  onOpenProperties: (site: ScenarioTreeSite, group: ScenarioTreeGroup, item: ScenarioTreeItem) => void;
  onOpenBackups: (item: ScenarioTreeItem) => void;
  onDownloadXml: (item: ScenarioTreeItem) => void;
  onDeleteLocal: (item: ScenarioTreeItem) => void;
}

const itemStyle: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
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

const dividerStyle: React.CSSProperties = {
  height: 1,
  background: 'var(--border)',
  margin: '4px 6px',
};

export const ScenarioTreeContextMenu: React.FC<ScenarioTreeContextMenuProps> = ({
  target,
  canEdit = true,
  onClose,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onCreateScenario,
  onOpenScenario,
  onCopyScenario,
  onOpenProperties,
  onOpenBackups,
  onDownloadXml,
  onDeleteLocal,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: target.clientX, top: target.clientY });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    setPos({
      left: Math.max(pad, Math.min(target.clientX, window.innerWidth - rect.width - pad)),
      top: Math.max(pad, Math.min(target.clientY, window.innerHeight - rect.height - pad)),
    });
  }, [target]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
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

  return (
    <div
      ref={ref}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: 224,
        padding: 5,
        borderRadius: 11,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        boxShadow: 'var(--shadow-modal)',
        zIndex: 80,
        userSelect: 'none',
      }}
    >
      {target.kind === 'site' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
            {target.site.site_name} (#{target.site.site_code})
          </div>
          {canEdit ? (
            <>
              <div style={dividerStyle} />
              <button
                type="button"
                className="ctx-menu-item"
                style={{ ...itemStyle, color: 'var(--primary)', fontWeight: 700 }}
                onClick={() => {
                  onCreateGroup(target.site);
                  onClose();
                }}
              >
                <FolderPlus size={13} />
                새 그룹 생성
              </button>
              <button
                type="button"
                className="ctx-menu-item"
                style={itemStyle}
                onClick={() => {
                  onCreateScenario(target.site);
                  onClose();
                }}
              >
                <FilePlus2 size={13} />
                새 시나리오 생성
              </button>
            </>
          ) : (
            <div style={{ padding: '4px 9px', fontSize: 11, color: 'var(--muted)' }}>조회 전용 계정</div>
          )}
        </>
      )}

      {target.kind === 'group' && (
        <>
          <div style={{ padding: '4px 9px 5px', fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
            {target.site.site_name} · {target.group.group_name}
          </div>
          {canEdit ? (
            <>
              <div style={dividerStyle} />
              <button
                type="button"
                className="ctx-menu-item"
                style={{ ...itemStyle, color: 'var(--primary)', fontWeight: 700 }}
                onClick={() => {
                  onCreateScenario(target.site, target.group);
                  onClose();
                }}
              >
                <FilePlus2 size={13} />
                이 그룹에 새 시나리오 생성
              </button>
              {target.group.is_local_group && (
                <>
                  <div style={dividerStyle} />
                  <button
                    type="button"
                    className="ctx-menu-item"
                    style={itemStyle}
                    onClick={() => {
                      onRenameGroup(target.site, target.group);
                      onClose();
                    }}
                  >
                    <Edit3 size={13} />
                    그룹 이름 변경
                  </button>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    style={{ ...itemStyle, color: 'var(--err-fg)' }}
                    onClick={() => {
                      onDeleteGroup(target.site, target.group);
                      onClose();
                    }}
                  >
                    <Trash2 size={13} />
                    로컬 그룹 삭제
                  </button>
                </>
              )}
            </>
          ) : (
            <div style={{ padding: '4px 9px', fontSize: 11, color: 'var(--muted)' }}>조회 전용 계정</div>
          )}
        </>
      )}

      {target.kind === 'scenario' && (
        <>
          <div
            style={{
              padding: '4px 9px 5px',
              fontSize: 11,
              fontWeight: 700,
              color: 'var(--muted)',
              display: 'flex',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {target.item.scenario_name}
            </span>
            <span className="mono" style={{ flexShrink: 0 }}>
              {target.item.site_code}-{target.item.scenario_code}
            </span>
          </div>
          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            style={itemStyle}
            onClick={() => {
              onOpenScenario(target.item, false);
              onClose();
            }}
          >
            <Eye size={13} />
            열기 (조회 모드)
          </button>

          {canEdit && (
            <button
              type="button"
              className="ctx-menu-item"
              style={{ ...itemStyle, color: 'var(--primary)', fontWeight: 600 }}
              onClick={() => {
                onOpenScenario(target.item, true);
                onClose();
              }}
            >
              <Edit3 size={13} />
              편집 모드로 열기
            </button>
          )}

          <div style={dividerStyle} />

          {canEdit && (
            <button
              type="button"
              className="ctx-menu-item"
              style={itemStyle}
              onClick={() => {
                onCopyScenario(target.site, target.group, target.item);
                onClose();
              }}
            >
              <CopyPlus size={13} />
              시나리오 복제 (복사 생성)
            </button>
          )}

          <button
            type="button"
            className="ctx-menu-item"
            style={itemStyle}
            onClick={() => {
              onOpenProperties(target.site, target.group, target.item);
              onClose();
            }}
          >
            <Info size={13} />
            프로퍼티 (이름 · 설명)
          </button>

          {canEdit && (
            <button
              type="button"
              className="ctx-menu-item"
              style={itemStyle}
              onClick={() => {
                onCreateScenario(target.site, target.group);
                onClose();
              }}
            >
              <FilePlus2 size={13} />
              새 시나리오 생성
            </button>
          )}

          <div style={dividerStyle} />

          <button
            type="button"
            className="ctx-menu-item"
            disabled={Boolean(target.item.is_local_draft)}
            style={{ ...itemStyle, opacity: target.item.is_local_draft ? 0.45 : 1 }}
            onClick={() => {
              onOpenBackups(target.item);
              onClose();
            }}
          >
            <History size={13} />
            백업 스냅샷 보기
          </button>

          <button
            type="button"
            className="ctx-menu-item"
            style={itemStyle}
            onClick={() => {
              onDownloadXml(target.item);
              onClose();
            }}
          >
            <Download size={13} />
            로컬 XML 다운로드
          </button>

          {canEdit && (target.item.is_local_draft || target.item.has_local_draft) && (
            <>
              <div style={dividerStyle} />
              <button
                type="button"
                className="ctx-menu-item"
                style={{ ...itemStyle, color: 'var(--err-fg)' }}
                onClick={() => {
                  onDeleteLocal(target.item);
                  onClose();
                }}
              >
                <Trash2 size={13} />
                {target.item.is_local_draft ? '로컬 시나리오 삭제' : '로컬 초안 삭제 (원본 복원)'}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
};
