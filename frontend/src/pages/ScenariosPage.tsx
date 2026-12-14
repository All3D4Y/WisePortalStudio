import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  FileCode2,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  GitCompare,
  History,
  Info,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ScenarioDeployModal } from '../components/deploy/ScenarioDeployModal';
import { EdgeInspector } from '../components/flow/EdgeInspector';
import { FlowDiagnosticsPopover } from '../components/flow/FlowDiagnosticsPopover';
import { FlowSimulatorPanel } from '../components/flow/FlowSimulatorPanel';
import { GroupInspector } from '../components/flow/GroupInspector';
import { EditorMasterPickers, NodeInspector } from '../components/flow/NodeInspector';
import { MasterVariableItem } from '../components/flow/VariableInput';
import {
  GroupUngroupConfirmModal,
  PresetManagerModal,
  SavePresetModal,
} from '../components/flow/PresetModals';
import {
  ExitEditConfirmModal,
  SaveDecisionModal,
} from '../components/flow/SaveWorkflowModals';
import { ScenarioCanvas } from '../components/flow/ScenarioCanvas';
import {
  CopyScenarioModal,
  CreateScenarioModal,
  ScenarioGroupModal,
  ScenarioPropertiesModal,
} from '../components/flow/ScenarioLocalModals';
import {
  ScenarioTreeContextMenu,
  TreeContextMenuTarget,
} from '../components/flow/ScenarioTreeContextMenu';
import { VisualCompareModal } from '../components/flow/VisualCompareModal';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import {
  AddEdgeCommand,
  AddNodeCommand,
  buildClonedBatch,
  DeleteEdgesCommand,
  DeleteNodesCommand,
  EditorCommand,
  findGroupForNode,
  findSharedGroupForEdge,
  GroupNodesCommand,
  InsertNodeOnEdgeCommand,
  InsertNodesBatchCommand,
  instantiatePresetBatch,
  MoveNodesCommand,
  ReplaceGraphSnapshotCommand,
  SpliceExistingNodeOnEdgeCommand,
  ToggleNodeLockCommand,
  UngroupAndMutateCommand,
  UngroupNodesCommand,
  UpdateEdgeCommand,
  UpdateGroupCommand,
  UpdateNodeCommand,
  useScenarioEditor,
} from '../editor/commandHistory';
import {
  allocateNextNodeKey,
  createDefaultNode,
  createSmartEdge,
} from '../editor/nodeFactory';
import { analyzeFlowDiagnostics, FlowDiagnosticItem } from '../editor/flowDiagnostics';
import { runFlowSimulation, SimConfig } from '../editor/flowSimulator';
import {
  BackupSnapshotItem,
  HolidayMatrixResponse,
  PreviewCompileResponse,
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioGroupMeta,
  ScenarioNodeDto,
  ScenarioPresetDto,
  ScenarioTreeGroup,
  ScenarioTreeItem,
  ScenarioTreeResponse,
  ScenarioTreeSite,
  ServerCompareResponse,
  VoiceCatalogItem,
  VoiceFolderItem,
} from '../types/studio';

interface ScenariosPageProps {
  isActive?: boolean;
  requestedTarget?: { siteCode: number; scenarioCode: number; nodeKey?: string | null } | null;
  activeAudioPath?: string | null;
  onConsumeTarget?: () => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

type ViewMode = 'canvas' | 'code';
type CodeSubTab = 'edit-vxml-diff' | 'edit-xml-diff' | 'compiled' | 'golden-diff' | 'xml';

interface PendingGroupBreak {
  groupId: string;
  groupName: string;
  actionSummary: string;
  command: EditorCommand;
  afterSuccess?: () => void;
}

const SERVER_OPTIONS = [
  { code: 0, label: 'IVR#1' },
  { code: 1, label: 'IVR#2' },
  { code: 2, label: 'IVR#TEST' },
];

const TREE_WIDTH_STORAGE_KEY = 'wise_ivr_tree_width_v1';
const INSPECTOR_WIDTH_STORAGE_KEY = 'wise_ivr_inspector_width_v1';
const DEFAULT_TREE_WIDTH = 244;
const DEFAULT_INSPECTOR_WIDTH = 308;

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const num = Number(raw);
    if (Number.isFinite(num) && num >= min && num <= max) return Math.round(num);
  } catch {
    // ignore storage errors
  }
  return fallback;
}

const DiffCodeView: React.FC<{ text: string }> = ({ text }) => {
  const lines = text.split('\n');
  return (
    <div className="code-console" style={{ flex: 1, margin: 0, padding: '8px 0' }}>
      {lines.map((line, i) => {
        const isAdd = line.startsWith('+') && !line.startsWith('+++');
        const isDel = line.startsWith('-') && !line.startsWith('---');
        const isHunk = line.startsWith('@@');
        return (
          <div
            key={i}
            style={{
              padding: '0 12px',
              background: isAdd
                ? 'rgba(16, 185, 129, 0.16)'
                : isDel
                ? 'rgba(244, 63, 94, 0.16)'
                : isHunk
                ? 'rgba(114, 101, 255, 0.18)'
                : 'transparent',
              color: isAdd ? '#6ee7b7' : isDel ? '#fda4af' : isHunk ? '#c4b5fd' : 'var(--console-fg)',
            }}
          >
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
};

export const ScenariosPage: React.FC<ScenariosPageProps> = ({
  isActive = true,
  requestedTarget,
  activeAudioPath,
  onConsumeTarget,
  onPlayVoice,
  onDirtyChange,
}) => {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  // Tree & active scenario state
  const [tree, setTree] = useState<ScenarioTreeResponse | null>(null);
  const [search, setSearch] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [treeWidth, setTreeWidth] = useState<number>(() =>
    readStoredWidth(TREE_WIDTH_STORAGE_KEY, DEFAULT_TREE_WIDTH, 185, 480)
  );
  const [inspectorWidth, setInspectorWidth] = useState<number>(() =>
    readStoredWidth(INSPECTOR_WIDTH_STORAGE_KEY, DEFAULT_INSPECTOR_WIDTH, 288, 620)
  );
  const [resizingPanel, setResizingPanel] = useState<'tree' | 'inspector' | null>(null);
  const [expandedSites, setExpandedSites] = useState<Record<number, boolean>>({});
  const [loadingTree, setLoadingTree] = useState(false);

  const [serverCode, setServerCode] = useState<number>(0);
  const [selectedPair, setSelectedPair] = useState<{ site: number; scenario: number } | null>(null);
  const [detail, setDetail] = useState<ScenarioDetailDto | null>(null);
  const [loadToken, setLoadToken] = useState(0);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [dsQuickInput, setDsQuickInput] = useState('');
  const [fetchingDs, setFetchingDs] = useState(false);

  // View Mode (default = false) vs Edit Mode (true)
  const [isEditMode, setIsEditMode] = useState(false);

  // Command-Pattern Editor Engine
  const editor = useScenarioEditor(detail, loadToken);

  // Sync dirty status upward to StudioShell so active-tab reset prompts before discarding unsaved edits
  useEffect(() => {
    onDirtyChange?.(editor.isDirty);
  }, [editor.isDirty, onDirtyChange]);

  // Selection, views, popovers
  const [viewMode, setViewMode] = useState<ViewMode>('canvas');
  const [codeTab, setCodeTab] = useState<CodeSubTab>('edit-vxml-diff');
  const [showOrphans, setShowOrphans] = useState(true);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedGroupMemberKey, setSelectedGroupMemberKey] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [focusNodeKey, setFocusNodeKey] = useState<string | null>(null);

  // Save decision/compare flow (#8) & exit edit mode confirmation (#4)
  const [saveModalPhase, setSaveModalPhase] = useState<'closed' | 'confirm' | 'compare'>('closed');
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [warningsModalOpen, setWarningsModalOpen] = useState(false);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Call Flow Dry-Run Simulator (#5 — Progressive Disclosure: closed by default)
  const [simOpen, setSimOpen] = useState(false);
  const [simActiveStepIdx, setSimActiveStepIdx] = useState<number | null>(null);
  const [simConfig, setSimConfig] = useState<SimConfig>(() => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return {
      date: `${yyyy}-${mm}-${dd}`,
      time: '10:00',
      holidayMode: 'auto',
      dnis: '',
      dtmfSequence: '',
      manualDecisions: {},
    };
  });
  const [holidayMatrixCache, setHolidayMatrixCache] = useState<Record<string, HolidayMatrixResponse>>({});

  // Presets & Group-Break Confirmation
  const [presets, setPresets] = useState<ScenarioPresetDto[]>([]);
  const [presetManagerOpen, setPresetManagerOpen] = useState(false);
  const [savePresetTarget, setSavePresetTarget] = useState<{ nodeKeys: string[]; defaultName?: string } | null>(null);
  const [pendingGroupBreak, setPendingGroupBreak] = useState<PendingGroupBreak | null>(null);

  // Scenario Tree Context Menu & Local Scenario Modals
  const [treeMenu, setTreeMenu] = useState<TreeContextMenuTarget | null>(null);
  const [createModalTarget, setCreateModalTarget] = useState<{
    site?: ScenarioTreeSite;
    group?: ScenarioTreeGroup;
  } | null>(null);
  const [groupModalTarget, setGroupModalTarget] = useState<
    | { mode: 'create'; site?: ScenarioTreeSite }
    | { mode: 'edit'; site: ScenarioTreeSite; group: ScenarioTreeGroup }
    | null
  >(null);
  const [copyModalTarget, setCopyModalTarget] = useState<{
    site: ScenarioTreeSite;
    group: ScenarioTreeGroup;
    item: ScenarioTreeItem;
  } | null>(null);
  const [propsModalTarget, setPropsModalTarget] = useState<{
    siteName: string;
    groupName: string;
    item: {
      site_code: number;
      scenario_code: number;
      file_name: string;
      scenario_name: string;
      description?: string;
      is_local_draft?: boolean;
      has_local_draft?: boolean;
      node_count?: number;
      edge_count?: number;
    };
  } | null>(null);

  // Preview compile (read-only live XML/VXML diff)
  const [previewResult, setPreviewResult] = useState<PreviewCompileResponse | null>(null);
  const [compilingPreview, setCompilingPreview] = useState(false);

  // Backup snapshots modal & 3-server sync modal
  const [backupsModalOpen, setBackupsModalOpen] = useState(false);
  const [backupsTargetPair, setBackupsTargetPair] = useState<{ site: number; scenario: number; file: string } | null>(null);
  const [backupsList, setBackupsList] = useState<BackupSnapshotItem[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  const [serverCmpOpen, setServerCmpOpen] = useState(false);
  const [serverCmp, setServerCmp] = useState<ServerCompareResponse | null>(null);
  const [loadingServerCmp, setLoadingServerCmp] = useState(false);

  // Lazy master data cache for smart pickers
  const [voicesCatalog, setVoicesCatalog] = useState<VoiceCatalogItem[]>([]);
  const [voiceFolders, setVoiceFolders] = useState<VoiceFolderItem[]>([]);
  const [rawUuis, setRawUuis] = useState<Array<Record<string, unknown>>>([]);
  const [rawPackets, setRawPackets] = useState<Array<Record<string, unknown>>>([]);
  const [rawVars, setRawVars] = useState<Array<Record<string, unknown>>>([]);
  const [rawDnis, setRawDnis] = useState<Array<Record<string, unknown>>>([]);
  const [rawSvcCodes, setRawSvcCodes] = useState<Array<Record<string, unknown>>>([]);

  const moreMenuRef = useRef<HTMLDivElement>(null);
  const mainAreaRef = useRef<HTMLElement>(null);
  const openReqIdRef = useRef(0);
  const voicesDirtyRef = useRef(false);

  // Persist resizable panel widths
  useEffect(() => {
    try {
      window.localStorage.setItem(TREE_WIDTH_STORAGE_KEY, String(treeWidth));
    } catch {
      // ignore
    }
  }, [treeWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(INSPECTOR_WIDTH_STORAGE_KEY, String(inspectorWidth));
    } catch {
      // ignore
    }
  }, [inspectorWidth]);

  const startTreeResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = treeWidth;
      setResizingPanel('tree');
      document.body.classList.add('is-resizing-panel');
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(185, Math.min(480, Math.round(startW + (ev.clientX - startX))));
        setTreeWidth(next);
      };
      const onUp = () => {
        setResizingPanel(null);
        document.body.classList.remove('is-resizing-panel');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [treeWidth]
  );

  const startInspectorResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = inspectorWidth;
      const maxAllowed = Math.min(620, Math.max(300, (mainAreaRef.current?.clientWidth ?? 900) - 140));
      setResizingPanel('inspector');
      document.body.classList.add('is-resizing-panel');
      const onMove = (ev: MouseEvent) => {
        // Dragging the LEFT edge leftwards increases the right inspector's width
        const next = Math.max(288, Math.min(maxAllowed, Math.round(startW - (ev.clientX - startX))));
        setInspectorWidth(next);
      };
      const onUp = () => {
        setResizingPanel(null);
        document.body.classList.remove('is-resizing-panel');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [inspectorWidth]
  );

  const resetTreeWidth = useCallback(() => setTreeWidth(DEFAULT_TREE_WIDTH), []);
  const resetInspectorWidth = useCallback(() => setInspectorWidth(DEFAULT_INSPECTOR_WIDTH), []);

  // Close top popover on outside click or Escape
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) setMoreMenuOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && moreMenuOpen) setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [moreMenuOpen]);

  const loadPresets = useCallback(async () => {
    try {
      const res = await api.presets();
      setPresets(res.items || []);
    } catch {
      // keep silent if unavailable
    }
  }, []);

  const refreshVoicesCatalog = useCallback(async (force = false) => {
    try {
      const r = await api.voices('', force);
      setVoicesCatalog(r.items || []);
      setVoiceFolders(r.folders || []);
    } catch {
      // keep silent if unavailable
    }
  }, []);

  const refreshMasterPickers = useCallback(() => {
    api.masterTable('uui').then((r) => setRawUuis(r.items || [])).catch(() => {});
    api.masterTable('packets').then((r) => setRawPackets(r.items || [])).catch(() => {});
    api.masterTable('variables').then((r) => setRawVars(r.items || [])).catch(() => {});
    api.masterTable('dnis').then((r) => setRawDnis(r.items || [])).catch(() => {});
    api.masterTable('service-codes').then((r) => setRawSvcCodes(r.items || [])).catch(() => {});
  }, []);

  // Silent background load of presets + master pickers once
  useEffect(() => {
    loadPresets();
    refreshVoicesCatalog(false);
    refreshMasterPickers();
  }, [loadPresets, refreshVoicesCatalog, refreshMasterPickers]);

  // Cross-tab Keep-Alive sync: invalidate holiday matrix & voice catalog when other tabs mutate them
  useEffect(() => {
    const onVoicesChanged = () => {
      voicesDirtyRef.current = true;
      if (isActive) {
        voicesDirtyRef.current = false;
        refreshVoicesCatalog(false);
      }
    };
    const onHolidaysChanged = () => {
      setHolidayMatrixCache({});
    };
    window.addEventListener('wise-voices-changed', onVoicesChanged);
    window.addEventListener('wise-holidays-changed', onHolidaysChanged);
    return () => {
      window.removeEventListener('wise-voices-changed', onVoicesChanged);
      window.removeEventListener('wise-holidays-changed', onHolidaysChanged);
    };
  }, [isActive, refreshVoicesCatalog]);

  useEffect(() => {
    if (isActive && voicesDirtyRef.current) {
      voicesDirtyRef.current = false;
      refreshVoicesCatalog(false);
    }
  }, [isActive, refreshVoicesCatalog]);

  // Refresh voice catalog silently when entering Edit Mode so VoicePicker stays synced with external changes
  useEffect(() => {
    if (isEditMode) {
      refreshVoicesCatalog(false);
    }
  }, [isEditMode, refreshVoicesCatalog]);

  // Clear preview cache whenever graph changes
  useEffect(() => {
    setPreviewResult(null);
  }, [editor.graph]);

  // Reset simulator manual branch choices when switching scenarios
  useEffect(() => {
    setSimConfig((prev) => ({ ...prev, dnis: '', manualDecisions: {} }));
    setSimActiveStepIdx(null);
  }, [detail?.site_code, detail?.scenario_code]);

  // Lazy-fetch real Oracle holiday matrix for the selected simulator date's year (only when simulator is open!)
  const simYear = simConfig.date.slice(0, 4);
  useEffect(() => {
    if (!simOpen || !/^\d{4}$/.test(simYear) || holidayMatrixCache[simYear]) return;
    api
      .holidayMatrix(simYear)
      .then((res) => {
        setHolidayMatrixCache((prev) => ({ ...prev, [simYear]: res }));
      })
      .catch(() => {});
  }, [simOpen, simYear, holidayMatrixCache]);

  const loadTree = useCallback(
    async (q = '', refresh = false) => {
      setLoadingTree(true);
      try {
        const res = await api.scenarioTree(q, refresh);
        setTree(res);
        if (q.trim() && res.sites.length > 0) {
          setExpandedSites((prev) => {
            const next = { ...prev };
            res.sites.forEach((s) => (next[s.site_code] = true));
            return next;
          });
        }
        return res;
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '시나리오 트리 조회 실패');
        return null;
      } finally {
        setLoadingTree(false);
      }
    },
    [toast]
  );

  const openScenario = useCallback(
    async (
      site: number,
      scenario: number,
      forceRefresh = false,
      nodeKey: string | null = null,
      targetServerCode?: number,
      enterEditMode = false,
      explicitIgnoreDraft = false
    ) => {
      if (editor.isDirty) {
        const msg = forceRefresh
          ? '저장되지 않은 편집 내용이 있습니다. DS 강제 새로고침 시 현재 편집 내용이 사라집니다. 계속할까요?'
          : '저장되지 않은 편집 내용이 있습니다. 다른 시나리오를 불러올까요?';
        const ok = window.confirm(msg);
        if (!ok) return;
      }
      const srv = targetServerCode ?? serverCode;
      const ignoreDraft = explicitIgnoreDraft || srv !== 0;
      const reqId = ++openReqIdRef.current;
      setLoadingDetail(true);
      try {
        const d = await api.scenarioDetail(site, scenario, forceRefresh, srv, ignoreDraft);
        if (reqId !== openReqIdRef.current) return;
        setServerCode(srv);
        setSelectedPair({ site, scenario });
        setSelectedNodeKey(nodeKey);
        setSelectedGroupId(null);
        setSelectedEdgeId(null);
        setFocusNodeKey(nodeKey);
        setPreviewResult(null);
        setDetail(d);
        setLoadToken((t) => t + 1);
        setIsEditMode(enterEditMode);
        if (forceRefresh) {
          const srvLbl = SERVER_OPTIONS.find((s) => s.code === srv)?.label || `srv=${srv}`;
          toast.push('ok', `${site}-${scenario}.xml (${srvLbl}) 동기화 완료`);
          loadTree(search, true);
          refreshVoicesCatalog(true);
          refreshMasterPickers();
        }
      } catch (err) {
        if (reqId !== openReqIdRef.current) return;
        toast.push('err', err instanceof Error ? err.message : `${site}-${scenario} 로드 실패`);
      } finally {
        if (reqId === openReqIdRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [editor.isDirty, serverCode, loadTree, search, toast, refreshVoicesCatalog, refreshMasterPickers]
  );

  useEffect(() => {
    loadTree('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!requestedTarget) return;
    setExpandedSites((prev) => ({ ...prev, [requestedTarget.siteCode]: true }));
    openScenario(requestedTarget.siteCode, requestedTarget.scenarioCode, false, requestedTarget.nodeKey || null);
    setViewMode('canvas');
    onConsumeTarget?.();
  }, [requestedTarget, openScenario, onConsumeTarget]);

  const handleDirectDsFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    const m = dsQuickInput.trim().match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (!m) {
      toast.push('warn', '형식: 사이트-시나리오 (예: 1-4)');
      return;
    }
    const site = Number(m[1]);
    const sce = Number(m[2]);
    if (editor.isDirty) {
      const ok = window.confirm('저장되지 않은 편집 내용이 있습니다. DS에서 새 시나리오를 불러올까요?');
      if (!ok) return;
    }
    const reqId = ++openReqIdRef.current;
    setFetchingDs(true);
    try {
      const d = await api.fetchScenarioFromDs(site, sce, serverCode, true);
      if (reqId !== openReqIdRef.current) return;
      setDetail(d);
      setLoadToken((t) => t + 1);
      setSelectedPair({ site, scenario: sce });
      setSelectedNodeKey(null);
      setSelectedGroupId(null);
      setSelectedEdgeId(null);
      setFocusNodeKey(null);
      setIsEditMode(false);
      toast.push('ok', `DS GET 완료 · ${site}-${sce}.xml (노드 ${d.stats.node_count})`);
      await loadTree(search);
    } catch (err) {
      if (reqId !== openReqIdRef.current) return;
      toast.push('err', err instanceof Error ? err.message : 'DS 조회 실패');
    } finally {
      if (reqId === openReqIdRef.current) {
        setFetchingDs(false);
      }
    }
  };

  // Save Local Draft (XML + Groups to local SQLite studio.db — zero Oracle/DS writes)
  const handleSaveLocalDraft = useCallback(async () => {
    if (!detail || !editor.graph) return;
    setSavingDraft(true);
    try {
      const saved = await api.saveLocalDraft(detail.site_code, detail.scenario_code, {
        server_code: serverCode,
        scenario_flow: editor.graph.scenario_flow,
        nodes: editor.graph.nodes,
        edges: editor.graph.edges,
        groups: editor.graph.groups,
        locked_node_keys: editor.graph.lockedNodeKeys,
      });
      // Update full detail snapshot (including nodes/edges/warnings/stats) without resetting Undo/Redo history!
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              scenario_flow: saved.scenario_flow,
              nodes: saved.nodes,
              edges: saved.edges,
              warnings: saved.warnings,
              stats: saved.stats,
              start_err_defaults: saved.start_err_defaults,
              raw_xml: saved.raw_xml,
              compiled_vxml: saved.compiled_vxml,
              compiled_forms: saved.compiled_forms,
              has_local_draft: true,
              groups: saved.groups,
              locked_node_keys: saved.locked_node_keys,
            }
          : saved
      );
      editor.markSaved();
      setSaveModalPhase('closed');
      setIsEditMode(false);
      toast.push('ok', `저장 완료 (${detail.file_name})`);
      loadTree(search);
      return true;
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '저장 실패');
      return false;
    } finally {
      setSavingDraft(false);
    }
  }, [detail, editor, serverCode, toast, loadTree, search]);

  // =====================================================================
  // Editor Actions (Command Pattern + Group Internal-Connection Guard)
  // =====================================================================

  const handleAddNodeAt = useCallback(
    (tablekind: number, rawPos: { x: number; y: number }) => {
      if (!editor.graph || !isEditMode) return;
      const nextKey = allocateNextNodeKey(editor.graph.nodes);
      const node = createDefaultNode(tablekind, nextKey, rawPos);
      editor.execute(new AddNodeCommand(node));
      setSelectedEdgeId(null);
      setSelectedGroupId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `[${nextKey}] ${node.kind_label} 추가`);
    },
    [editor, isEditMode, toast]
  );

  const handleInsertPresetAt = useCallback(
    (preset: ScenarioPresetDto, rawPos: { x: number; y: number }) => {
      if (!editor.graph || !isEditMode) return;
      const batch = instantiatePresetBatch(preset, editor.graph.nodes, editor.graph.edges, rawPos);
      if (batch.nodes.length === 0) {
        toast.push('warn', '프리셋에 추가할 노드가 없습니다.');
        return;
      }
      editor.execute(new InsertNodesBatchCommand(batch.nodes, batch.edges, `프리셋 추가: ${preset.name}`));
      setSelectedEdgeId(null);
      setSelectedGroupId(null);
      setSelectedNodeKey(batch.nodes[0].key);
      setFocusNodeKey(batch.nodes[0].key);
      toast.push('ok', `프리셋 "${preset.name}" 추가 (${batch.nodes.length}개 노드)`);
    },
    [editor, isEditMode, toast]
  );

  const handleAddConnectedNode = useCallback(
    (
      sourceNode: ScenarioNodeDto,
      tablekind: number,
      edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }
    ) => {
      if (!editor.graph || !isEditMode) return;
      const nextKey = allocateNextNodeKey(editor.graph.nodes);
      const siblingCount = editor.graph.edges.filter((e) => e.source === sourceNode.key).length;
      const newNode = createDefaultNode(tablekind, nextKey, {
        x: sourceNode.x + 230,
        y: sourceNode.y + siblingCount * 95,
      });
      const newEdge = createSmartEdge(sourceNode, newNode, editor.graph.edges, edgeOverride);
      editor.execute(new AddNodeCommand(newNode, newEdge));
      setSelectedEdgeId(null);
      setSelectedGroupId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `#${sourceNode.key} → [${nextKey}] ${newNode.kind_label} 연결 추가`);
    },
    [editor, isEditMode, toast]
  );

  // Drop-to-Add (#1): Create & connect a new node right at the exact dropped canvas coordinates
  const handleAddConnectedNodeAt = useCallback(
    (rawSourceId: string, tablekind: number, rawPos: { x: number; y: number }) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const srcGrp = g.groups.find((gr) => gr.id === rawSourceId);
      let sourceKey = rawSourceId;
      if (srcGrp) {
        const mset = new Set(srcGrp.nodeKeys);
        const exitCandidates = srcGrp.nodeKeys.filter(
          (k) => !g.edges.some((e) => e.source === k && mset.has(e.target))
        );
        sourceKey = exitCandidates[0] || srcGrp.nodeKeys[srcGrp.nodeKeys.length - 1];
      }
      const srcNode = g.nodes.find((n) => n.key === sourceKey);
      if (!srcNode) return;
      const nextKey = allocateNextNodeKey(g.nodes);
      const newNode = createDefaultNode(tablekind, nextKey, rawPos);
      const newEdge = createSmartEdge(srcNode, newNode, g.edges);
      editor.execute(new AddNodeCommand(newNode, newEdge));
      setSelectedEdgeId(null);
      setSelectedGroupId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `#${sourceKey} → [${nextKey}] ${newNode.kind_label} 연결 추가`);
    },
    [editor, isEditMode, toast]
  );

  // Insert Node Between Edge (#2): Split A -> B into A -> [NewNode] -> B while preserving branch condition
  const handleInsertNodeOnEdge = useCallback(
    (edge: ScenarioEdgeDto, tablekind: number) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const srcNode = g.nodes.find((n) => n.key === edge.source);
      const dstNode = g.nodes.find((n) => n.key === edge.target);
      if (!srcNode || !dstNode) return;

      const dist = Math.hypot(dstNode.x - srcNode.x, dstNode.y - srcNode.y);
      const midPos =
        dist < 50
          ? { x: srcNode.x + 140, y: srcNode.y + 40 }
          : { x: Math.round((srcNode.x + dstNode.x) / 2), y: Math.round((srcNode.y + dstNode.y) / 2) };

      const nextKey = allocateNextNodeKey(g.nodes);
      const newNode = createDefaultNode(tablekind, nextKey, midPos);
      const incomingEdge: ScenarioEdgeDto = {
        ...edge,
        id: `e-${edge.source}-${nextKey}-${edge.tag_index}-${Math.random().toString(36).slice(2, 6)}`,
        target: nextKey,
        dst_kind: newNode.tablekind,
        points: [],
      };
      const outgoingEdge = createSmartEdge(newNode, dstNode, [...g.edges, incomingEdge]);
      const cmd = new InsertNodeOnEdgeCommand(edge.id, newNode, incomingEdge, outgoingEdge);

      const shared = findSharedGroupForEdge(g.groups, edge.source, edge.target);
      if (shared) {
        setPendingGroupBreak({
          groupId: shared.id,
          groupName: shared.name,
          actionSummary: `내부 연결(#${edge.source} → #${edge.target}) 중간에 [${nextKey}] ${newNode.kind_label} 삽입`,
          command: cmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
            setSelectedEdgeId(null);
            setSelectedNodeKey(nextKey);
          },
        });
        return;
      }

      editor.execute(cmd);
      setSelectedGroupId(null);
      setSelectedEdgeId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `선 중간에 [${nextKey}] ${newNode.kind_label} 삽입 완료`);
    },
    [editor, isEditMode, toast]
  );

  // Drag-Node-Onto-Edge Dwell-to-Splice (#2): Atomically move existing node & splice into A -> B
  const handleSpliceNodeOnEdge = useCallback(
    (
      edgeId: string,
      nodeKey: string,
      fromPos: { x: number; y: number },
      toPos: { x: number; y: number }
    ): boolean => {
      if (!editor.graph || !isEditMode) return false;
      const g = editor.graph;
      const edge = g.edges.find((e) => e.id === edgeId);
      const node = g.nodes.find((n) => n.key === nodeKey);
      if (!edge || !node) return false;
      if (edge.source === nodeKey || edge.target === nodeKey) return false;
      const dstNode = g.nodes.find((n) => n.key === edge.target);
      if (!dstNode) return false;

      const incomingEdge: ScenarioEdgeDto = {
        ...edge,
        id: `e-${edge.source}-${nodeKey}-${edge.tag_index}-${Math.random().toString(36).slice(2, 6)}`,
        target: nodeKey,
        dst_kind: node.tablekind,
        points: [],
      };
      const alreadyOut = g.edges.some((e) => e.enabled && e.source === nodeKey && e.target === dstNode.key);
      const outgoingEdge = alreadyOut ? null : createSmartEdge(node, dstNode, [...g.edges, incomingEdge]);

      const cmd = new SpliceExistingNodeOnEdgeCommand(
        edge.id,
        node.key,
        node.kind_label,
        fromPos,
        toPos,
        incomingEdge,
        outgoingEdge
      );

      const shared = findSharedGroupForEdge(g.groups, edge.source, edge.target);
      if (shared) {
        setPendingGroupBreak({
          groupId: shared.id,
          groupName: shared.name,
          actionSummary: `내부 연결(#${edge.source} → #${edge.target}) 사이에 [#${node.key}] ${node.kind_label} 삽입`,
          command: cmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
            setSelectedEdgeId(null);
            setSelectedNodeKey(node.key);
          },
        });
        return false;
      }

      editor.execute(cmd);
      setSelectedGroupId(null);
      setSelectedEdgeId(null);
      setSelectedNodeKey(node.key);
      toast.push('ok', `연결선(#${edge.source} → #${edge.target}) 사이에 [#${node.key}] ${node.kind_label} 삽입 · 연결 완료`);
      return true;
    },
    [editor, isEditMode, toast]
  );

  // Position Lock / Unlock (#3): Single node, multi-selection, or whole group
  const handleToggleLockNodes = useCallback(
    (nodeKeys: string[], lock: boolean) => {
      if (!editor.graph || !isEditMode || nodeKeys.length === 0) return;
      const cmd = new ToggleNodeLockCommand(nodeKeys, lock);
      editor.execute(cmd);
      toast.push(
        'ok',
        nodeKeys.length === 1
          ? `[#${nodeKeys[0]}] 위치 ${lock ? '잠금됨 (자동정렬 기준점 고정)' : '잠금 해제됨'}`
          : `${nodeKeys.length}개 노드 위치 ${lock ? '잠금됨 (자동정렬 기준점 고정)' : '잠금 해제됨'}`
      );
    },
    [editor, isEditMode, toast]
  );

  // Reconnect Existing Edge Endpoint on Canvas (#2): Preserve branch condition while moving source/target
  const handleReconnectEdge = useCallback(
    (edgeId: string, rawNewSourceId: string, rawNewTargetId: string) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const edge = g.edges.find((e) => e.id === edgeId);
      if (!edge) return;

      const srcGrp = g.groups.find((gr) => gr.id === rawNewSourceId);
      const dstGrp = g.groups.find((gr) => gr.id === rawNewTargetId);

      let newSourceKey = rawNewSourceId;
      if (srcGrp) {
        if (srcGrp.nodeKeys.includes(edge.source)) {
          newSourceKey = edge.source;
        } else {
          const mset = new Set(srcGrp.nodeKeys);
          const exitCandidates = srcGrp.nodeKeys.filter(
            (k) => !g.edges.some((e) => e.source === k && mset.has(e.target))
          );
          newSourceKey = exitCandidates[0] || srcGrp.nodeKeys[srcGrp.nodeKeys.length - 1];
        }
      }

      let newTargetKey = rawNewTargetId;
      if (dstGrp) {
        if (dstGrp.nodeKeys.includes(edge.target)) {
          newTargetKey = edge.target;
        } else {
          const mset = new Set(dstGrp.nodeKeys);
          const entryCandidates = dstGrp.nodeKeys.filter(
            (k) => !g.edges.some((e) => e.target === k && mset.has(e.source))
          );
          newTargetKey = entryCandidates[0] || dstGrp.nodeKeys[0];
        }
      }

      if (newSourceKey === newTargetKey) return;
      if (newSourceKey === edge.source && newTargetKey === edge.target) return;

      const src = g.nodes.find((n) => n.key === newSourceKey);
      const dst = g.nodes.find((n) => n.key === newTargetKey);
      if (!src || !dst) return;
      if (dst.tablekind === 0) {
        toast.push('warn', '시작(START4) 노드로는 연결할 수 없습니다.');
        return;
      }

      const patch: Partial<ScenarioEdgeDto> = {
        source: newSourceKey,
        org_kind: src.tablekind,
        target: newTargetKey,
        dst_kind: dst.tablekind,
        points: [],
      };
      const cmd = new UpdateEdgeCommand(edgeId, patch, `연결 재지정 (#${newSourceKey} → #${newTargetKey})`);
      const sharedBefore = findSharedGroupForEdge(g.groups, edge.source, edge.target);
      const sharedAfter = findSharedGroupForEdge(g.groups, newSourceKey, newTargetKey);
      const affected = sharedBefore || sharedAfter;

      if (affected) {
        setPendingGroupBreak({
          groupId: affected.id,
          groupName: affected.name,
          actionSummary: `내부 연결 재지정 (#${newSourceKey} → #${newTargetKey})`,
          command: cmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
            setSelectedEdgeId(edgeId);
          },
        });
        return;
      }

      editor.execute(cmd);
      setSelectedNodeKey(null);
      setSelectedGroupId(null);
      setSelectedEdgeId(edgeId);
      toast.push('ok', `연결 재지정: #${newSourceKey} → #${newTargetKey}`);
    },
    [editor, isEditMode, toast]
  );

  // Resolve endpoints (handles both regular node keys and Group IDs) + guard internal connections
  const handleConnectEndpoints = useCallback(
    (rawSourceId: string, rawTargetId: string) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const srcGrp = g.groups.find((gr) => gr.id === rawSourceId);
      const dstGrp = g.groups.find((gr) => gr.id === rawTargetId);

      // Pick smart exit member for source group (node with no outgoing internal edge, else last)
      let sourceKey = rawSourceId;
      if (srcGrp) {
        const mset = new Set(srcGrp.nodeKeys);
        const exitCandidates = srcGrp.nodeKeys.filter(
          (k) => !g.edges.some((e) => e.source === k && mset.has(e.target))
        );
        sourceKey = exitCandidates[0] || srcGrp.nodeKeys[srcGrp.nodeKeys.length - 1];
      }

      // Pick smart entry member for target group (node with no incoming internal edge, else first)
      let targetKey = rawTargetId;
      if (dstGrp) {
        const mset = new Set(dstGrp.nodeKeys);
        const entryCandidates = dstGrp.nodeKeys.filter(
          (k) => !g.edges.some((e) => e.target === k && mset.has(e.source))
        );
        targetKey = entryCandidates[0] || dstGrp.nodeKeys[0];
      }

      if (sourceKey === targetKey) return;
      const src = g.nodes.find((n) => n.key === sourceKey);
      const dst = g.nodes.find((n) => n.key === targetKey);
      if (!src || !dst) return;
      if (dst.tablekind === 0) {
        toast.push('warn', '시작(START4) 노드로는 연결할 수 없습니다.');
        return;
      }

      const edge = createSmartEdge(src, dst, g.edges);
      const addCmd = new AddEdgeCommand(edge);

      // Check if BOTH resolved endpoints are inside the SAME group!
      const sharedGroup = findSharedGroupForEdge(g.groups, sourceKey, targetKey);
      if (sharedGroup) {
        setPendingGroupBreak({
          groupId: sharedGroup.id,
          groupName: sharedGroup.name,
          actionSummary: `내부 연결 추가 (#${sourceKey} → #${targetKey})`,
          command: addCmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
            setSelectedNodeKey(null);
            setSelectedEdgeId(edge.id);
          },
        });
        return;
      }

      // External <-> Internal or External <-> External connection is completely free!
      editor.execute(addCmd);
      setSelectedNodeKey(null);
      setSelectedGroupId(null);
      setSelectedEdgeId(edge.id);
      toast.push('ok', `연결 생성: #${sourceKey} → #${targetKey} (${edge.label})`);
    },
    [editor, isEditMode, toast]
  );

  const handleMoveNodes = useCallback(
    (moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>, label?: string) => {
      if (!isEditMode) return;
      editor.execute(new MoveNodesCommand(moves, label));
    },
    [editor, isEditMode]
  );

  const handleUpdateNode = useCallback(
    (nodeKey: string, nextNode: ScenarioNodeDto, label?: string) => {
      if (!isEditMode) return;
      editor.execute(new UpdateNodeCommand(nodeKey, nextNode, label));
    },
    [editor, isEditMode]
  );

  const handleDuplicateNodes = useCallback(
    (nodeKeys: string[]) => {
      if (!editor.graph || !isEditMode) return;
      const keySet = new Set(nodeKeys);
      const picked = editor.graph.nodes.filter((n) => keySet.has(n.key) && n.tablekind !== 0);
      if (picked.length === 0) {
        toast.push('warn', '시작(START4) 노드는 복제할 수 없습니다.');
        return;
      }
      const pickedSet = new Set(picked.map((n) => n.key));
      const internalEdges = editor.graph.edges.filter((e) => pickedSet.has(e.source) && pickedSet.has(e.target));
      const batch = buildClonedBatch(picked, internalEdges, editor.graph.nodes, editor.graph.edges, {
        mode: 'offset',
        dx: 195,
        dy: 85,
      });
      if (batch.nodes.length === 0) return;
      editor.execute(
        new InsertNodesBatchCommand(
          batch.nodes,
          batch.edges,
          picked.length === 1 ? `[${picked[0].key}] 노드 복제` : `노드 ${picked.length}개 복제`
        )
      );
      setSelectedEdgeId(null);
      setSelectedGroupId(null);
      setSelectedNodeKey(batch.nodes[0].key);
      toast.push('ok', `${batch.nodes.length}개 노드 복제 완료`);
    },
    [editor, isEditMode, toast]
  );

  const handleCopyNodes = useCallback(
    (nodeKeys: string[]) => {
      const cnt = editor.copyNodes(nodeKeys, undefined, detail?.file_name);
      if (cnt > 0) toast.push('ok', `노드 ${cnt}개 복사됨 (다른 시나리오에서도 Ctrl+V 가능)`);
    },
    [editor, detail?.file_name, toast]
  );

  const handlePasteAt = useCallback(
    (rawPos: { x: number; y: number }) => {
      if (!editor.graph || !editor.clipboard || !isEditMode) return;
      const batch = buildClonedBatch(
        editor.clipboard.nodes,
        editor.clipboard.edges,
        editor.graph.nodes,
        editor.graph.edges,
        { mode: 'anchor', x: rawPos.x, y: rawPos.y }
      );
      if (batch.nodes.length === 0) return;

      let pastedGroup: ScenarioGroupMeta | undefined;
      if (editor.clipboard.groupName && batch.nodes.length >= 2) {
        pastedGroup = {
          id: `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: `${editor.clipboard.groupName} (복사본)`,
          nodeKeys: batch.nodes.map((n) => n.key),
        };
      }

      const srcOrigin =
        editor.clipboard.sourceFileName && editor.clipboard.sourceFileName !== detail?.file_name
          ? ` (출처: ${editor.clipboard.sourceFileName})`
          : '';

      editor.execute(
        new InsertNodesBatchCommand(
          batch.nodes,
          batch.edges,
          pastedGroup ? `그룹 붙여넣기 (${pastedGroup.name})` : `노드 ${batch.nodes.length}개 붙여넣기`,
          pastedGroup
        )
      );
      setSelectedEdgeId(null);
      if (pastedGroup) {
        setSelectedNodeKey(null);
        setSelectedGroupId(pastedGroup.id);
        toast.push('ok', `그룹 "${pastedGroup.name}" 붙여넣기 완료${srcOrigin}`);
      } else {
        setSelectedGroupId(null);
        setSelectedNodeKey(batch.nodes[0].key);
        toast.push('ok', `노드 ${batch.nodes.length}개 붙여넣기 완료${srcOrigin}`);
      }
    },
    [editor, detail?.file_name, isEditMode, toast]
  );

  const handleDeleteNodes = useCallback(
    (nodeKeys: string[]) => {
      if (!editor.graph || !isEditMode) return;
      const deletable = nodeKeys.filter((k) => {
        const n = editor.graph!.nodes.find((item) => item.key === k);
        return Boolean(n && n.tablekind !== 0);
      });
      if (deletable.length === 0) {
        toast.push('warn', '시작(START4) 노드는 삭제할 수 없습니다.');
        return;
      }
      editor.execute(new DeleteNodesCommand(deletable));
      if (selectedNodeKey && deletable.includes(selectedNodeKey)) setSelectedNodeKey(null);
      toast.push('ok', `노드 ${deletable.length}개 삭제 (Ctrl+Z로 복원)`);
    },
    [editor, isEditMode, selectedNodeKey, toast]
  );

  // ---- Group Actions ----

  const handleGroupNodes = useCallback(
    (nodeKeys: string[]) => {
      if (!editor.graph || !isEditMode) return;
      const validKeys = nodeKeys.filter((k) => {
        const n = editor.graph!.nodes.find((item) => item.key === k);
        return Boolean(n && n.tablekind !== 0);
      });
      if (validKeys.length < 2) {
        toast.push('warn', '그룹으로 묶으려면 시작 노드를 제외한 2개 이상의 노드를 선택하세요.');
        return;
      }
      const nextNum = editor.graph.groups.length + 1;
      const cmd = new GroupNodesCommand(validKeys, `그룹 ${nextNum}`);
      editor.execute(cmd);
      setSelectedEdgeId(null);
      setSelectedNodeKey(null);
      setSelectedGroupId(cmd.group.id);
      toast.push('ok', `"${cmd.group.name}"으로 묶었습니다 (${validKeys.length}개 노드)`);
    },
    [editor, isEditMode, toast]
  );

  const handleRenameGroup = useCallback(
    (groupId: string, name: string) => {
      if (!isEditMode) return;
      editor.execute(new UpdateGroupCommand(groupId, { name }));
    },
    [editor, isEditMode]
  );

  const handleToggleGroupCollapse = useCallback(
    (groupId: string) => {
      if (!editor.graph) return;
      const grp = editor.graph.groups.find((g) => g.id === groupId);
      if (!grp) return;
      if (isEditMode) {
        editor.execute(new UpdateGroupCommand(groupId, { collapsed: !grp.collapsed }));
      } else {
        editor.toggleGroupCollapseViewOnly(groupId);
      }
    },
    [editor, isEditMode]
  );

  const handleUngroup = useCallback(
    (groupId: string) => {
      if (!editor.graph || !isEditMode) return;
      const grp = editor.graph.groups.find((g) => g.id === groupId);
      if (!grp) return;
      editor.execute(new UngroupNodesCommand(groupId, grp.name));
      if (selectedGroupId === groupId) setSelectedGroupId(null);
      toast.push('ok', `그룹 "${grp.name}" 해제됨`);
    },
    [editor, isEditMode, selectedGroupId, toast]
  );

  const handleDuplicateGroup = useCallback(
    (groupId: string) => {
      if (!editor.graph || !isEditMode) return;
      const grp = editor.graph.groups.find((g) => g.id === groupId);
      if (!grp) return;
      const memberSet = new Set(grp.nodeKeys);
      const members = editor.graph.nodes.filter((n) => memberSet.has(n.key) && n.tablekind !== 0);
      const internalEdges = editor.graph.edges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target));
      const batch = buildClonedBatch(members, internalEdges, editor.graph.nodes, editor.graph.edges, {
        mode: 'offset',
        dx: 210,
        dy: 95,
      });
      if (batch.nodes.length < 2) return;
      const clonedGroup: ScenarioGroupMeta = {
        id: `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${grp.name} (복사본)`,
        nodeKeys: batch.nodes.map((n) => n.key),
      };
      editor.execute(
        new InsertNodesBatchCommand(batch.nodes, batch.edges, `그룹 복제 (${grp.name})`, clonedGroup)
      );
      setSelectedNodeKey(null);
      setSelectedEdgeId(null);
      setSelectedGroupId(clonedGroup.id);
      toast.push('ok', `그룹 "${clonedGroup.name}" 복제 완료`);
    },
    [editor, isEditMode, toast]
  );

  const handleCopyGroup = useCallback(
    (groupId: string) => {
      if (!editor.graph) return;
      const grp = editor.graph.groups.find((g) => g.id === groupId);
      if (!grp) return;
      const cnt = editor.copyNodes(grp.nodeKeys, grp.name, detail?.file_name);
      if (cnt > 0) toast.push('ok', `그룹 "${grp.name}" (${cnt}노드) 복사됨 (다른 시나리오에서도 Ctrl+V 가능)`);
    },
    [editor, detail?.file_name, toast]
  );

  const handleDeleteGroup = useCallback(
    (groupId: string) => {
      if (!editor.graph || !isEditMode) return;
      const grp = editor.graph.groups.find((g) => g.id === groupId);
      if (!grp) return;
      editor.execute(new DeleteNodesCommand(grp.nodeKeys, `그룹 삭제 (${grp.name})`));
      if (selectedGroupId === groupId) setSelectedGroupId(null);
      toast.push('ok', `그룹 "${grp.name}" (${grp.nodeKeys.length}노드) 삭제 (Ctrl+Z로 복원)`);
    },
    [editor, isEditMode, selectedGroupId, toast]
  );

  // ---- Guarded Edge Actions (Internal Group Edge -> Ungroup Warning Popup!) ----

  const handleUpdateEdge = useCallback(
    (edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const edge = g.edges.find((e) => e.id === edgeId);
      if (!edge) return;
      const cmd = new UpdateEdgeCommand(edgeId, patch, label);

      const sharedBefore = findSharedGroupForEdge(g.groups, edge.source, edge.target);
      const sharedAfter = patch.target ? findSharedGroupForEdge(g.groups, edge.source, patch.target) : undefined;
      const affected = sharedBefore || sharedAfter;

      if (affected) {
        setPendingGroupBreak({
          groupId: affected.id,
          groupName: affected.name,
          actionSummary: label || `내부 연결 수정 (#${edge.source} → #${patch.target || edge.target})`,
          command: cmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
          },
        });
        return;
      }
      editor.execute(cmd);
    },
    [editor, isEditMode]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (!editor.graph || !isEditMode) return;
      const g = editor.graph;
      const edge = g.edges.find((e) => e.id === edgeId);
      if (!edge) return;
      const cmd = new DeleteEdgesCommand([edgeId]);

      const shared = findSharedGroupForEdge(g.groups, edge.source, edge.target);
      if (shared) {
        setPendingGroupBreak({
          groupId: shared.id,
          groupName: shared.name,
          actionSummary: `내부 연결 삭제 (#${edge.source} → #${edge.target})`,
          command: cmd,
          afterSuccess: () => {
            setSelectedGroupId(null);
            if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
          },
        });
        return;
      }

      editor.execute(cmd);
      if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
      toast.push('ok', '연결선 삭제 (Ctrl+Z로 복원)');
    },
    [editor, isEditMode, selectedEdgeId, toast]
  );

  const confirmGroupBreak = useCallback(() => {
    if (!pendingGroupBreak) return;
    const { groupId, groupName, command, afterSuccess } = pendingGroupBreak;
    editor.execute(new UngroupAndMutateCommand(groupId, groupName, command));
    afterSuccess?.();
    setPendingGroupBreak(null);
    toast.push('ok', `그룹 "${groupName}" 해제 후 수정사항 반영 완료`);
  }, [pendingGroupBreak, editor, toast]);

  const handleUndo = useCallback(() => {
    if (!isEditMode) return;
    const lbl = editor.undo();
    if (lbl) toast.push('ok', `되돌림: ${lbl}`);
  }, [editor, isEditMode, toast]);

  const handleRedo = useCallback(() => {
    if (!isEditMode) return;
    const lbl = editor.redo();
    if (lbl) toast.push('ok', `다시 실행: ${lbl}`);
  }, [editor, isEditMode, toast]);

  // Read-only live preview compile (XML + VXML Diff)
  const runPreviewCompile = useCallback(
    async (switchToCode = true): Promise<PreviewCompileResponse | null> => {
      if (!detail || !editor.graph) return null;
      setCompilingPreview(true);
      try {
        const res = await api.previewCompile({
          site_code: detail.site_code,
          scenario_code: detail.scenario_code,
          server_code: serverCode,
          scenario_flow: editor.graph.scenario_flow,
          nodes: editor.graph.nodes,
          edges: editor.graph.edges,
        });
        setPreviewResult(res);
        if (switchToCode) {
          setViewMode('code');
          setCodeTab(editor.isDirty ? 'edit-vxml-diff' : 'golden-diff');
        }
        if (res.valid) {
          toast.push('ok', '컴파일 검증 통과 · XML/VXML Diff 갱신 완료');
        } else {
          toast.push('warn', res.vxml_parse_error || '검증 오류 항목이 있습니다.');
        }
        return res;
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '미리보기 컴파일 실패');
        return null;
      } finally {
        setCompilingPreview(false);
      }
    },
    [detail, editor.graph, editor.isDirty, serverCode, toast]
  );

  // Open Backup Snapshots Modal
  const openBackupsModalFor = async (site: number, scenario: number, fileName: string) => {
    setMoreMenuOpen(false);
    setBackupsTargetPair({ site, scenario, file: fileName });
    setBackupsModalOpen(true);
    setLoadingBackups(true);
    try {
      const res = await api.scenarioBackups(site, scenario);
      setBackupsList(res.items || []);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '백업 목록 조회 실패');
    } finally {
      setLoadingBackups(false);
    }
  };

  const handleLoadBackupIntoEditor = async (b: BackupSnapshotItem) => {
    const tgt = backupsTargetPair || (detail ? { site: detail.site_code, scenario: detail.scenario_code, file: detail.file_name } : null);
    if (!tgt) return;
    const isSameScenario = Boolean(detail && detail.site_code === tgt.site && detail.scenario_code === tgt.scenario);
    if (!isSameScenario && editor.isDirty) {
      const ok = window.confirm('저장되지 않은 편집 내용이 있습니다. 다른 시나리오의 백업을 불러올까요?');
      if (!ok) return;
    }
    try {
      const snap = await api.loadBackupSnapshot(tgt.site, tgt.scenario, b.backup_name, serverCode);
      if (isSameScenario) {
        editor.execute(
          new ReplaceGraphSnapshotCommand(
            {
              scenario_flow: snap.scenario_flow || '0',
              start_key: snap.start_key,
              nodes: snap.nodes,
              edges: snap.edges,
              groups: snap.groups || [],
              lockedNodeKeys: snap.locked_node_keys || [],
              warnings: snap.warnings,
              start_err_defaults: snap.start_err_defaults || {},
            },
            `백업 스냅샷 불러오기 (${b.backup_datetime})`
          )
        );
      } else {
        setDetail(snap);
        setLoadToken((t) => t + 1);
        setSelectedPair({ site: tgt.site, scenario: tgt.scenario });
      }
      setIsEditMode(true);
      setBackupsModalOpen(false);
      setSelectedNodeKey(null);
      setSelectedGroupId(null);
      setSelectedEdgeId(null);
      toast.push('ok', `백업(${b.backup_datetime})을 편집 초안으로 불러왔습니다.`);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '백업 불러오기 실패');
    }
  };

  // Open 3-Server Sync Comparison Modal
  const openServerCompareModal = async () => {
    if (!detail) return;
    setMoreMenuOpen(false);
    setServerCmpOpen(true);
    setLoadingServerCmp(true);
    try {
      const res = await api.compareServers(detail.site_code, detail.scenario_code, true);
      setServerCmp(res);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '서버 비교 실패');
    } finally {
      setLoadingServerCmp(false);
    }
  };

  // Download XML for any scenario item from tree menu
  const handleDownloadTreeItemXml = async (item: ScenarioTreeItem) => {
    try {
      const d =
        detail && detail.site_code === item.site_code && detail.scenario_code === item.scenario_code
          ? detail
          : await api.scenarioDetail(item.site_code, item.scenario_code, false, serverCode);
      const content =
        detail && detail.site_code === item.site_code && detail.scenario_code === item.scenario_code
          ? previewResult?.xml_text || d.raw_xml
          : d.raw_xml;
      const blob = new Blob([content], { type: 'application/xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${item.site_code}-${item.scenario_code}.xml`;
      a.click();
      URL.revokeObjectURL(url);
      toast.push('ok', `${item.site_code}-${item.scenario_code}.xml 다운로드 완료`);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'XML 다운로드 실패');
    }
  };

  // Delete local scenario group (must be empty)
  const handleDeleteLocalGroup = async (site: ScenarioTreeSite, group: ScenarioTreeGroup) => {
    if (!window.confirm(`로컬 그룹 "${group.group_name}"을(를) 삭제할까요?`)) return;
    try {
      await api.deleteLocalGroup(site.site_code, group.group_code);
      toast.push('ok', `로컬 그룹 "${group.group_name}" 삭제 완료`);
      await loadTree(search);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '로컬 그룹 삭제 실패');
    }
  };

  // Delete local scenario or local draft
  const handleDeleteLocalScenario = async (item: ScenarioTreeItem) => {
    const label = item.is_local_draft
      ? `로컬 신규 시나리오 [${item.site_code}-${item.scenario_code}] ${item.scenario_name}을(를) 삭제할까요?`
      : `[${item.site_code}-${item.scenario_code}] 로컬 초안을 삭제하고 DS 원본으로 복원할까요?`;
    if (!window.confirm(label)) return;
    try {
      const res = await api.deleteLocalScenario(item.site_code, item.scenario_code);
      toast.push('ok', res.was_local_draft ? '로컬 시나리오를 삭제했습니다.' : '로컬 초안을 삭제하고 원본으로 복원했습니다.');
      const nextTree = await loadTree(search);
      if (selectedPair?.site === item.site_code && selectedPair?.scenario === item.scenario_code) {
        if (res.was_local_draft) {
          const fallback = nextTree?.sites?.[0]?.groups?.[0]?.scenarios?.[0];
          if (fallback) {
            openScenario(fallback.site_code, fallback.scenario_code, false, null, serverCode, false);
          } else {
            setDetail(null);
            setSelectedPair(null);
          }
        } else {
          openScenario(item.site_code, item.scenario_code, false, null, serverCode, false);
        }
      }
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '삭제 실패');
    }
  };

  // Scoped master pickers for the currently open site
  const siteMasters = useMemo<EditorMasterPickers>(() => {
    const sc = detail?.site_code ?? 0;
    const resolvedSiteName =
      detail?.site_name ||
      tree?.sites.find((s) => s.site_code === sc)?.site_name ||
      (sc ? `사이트 #${sc}` : '');
    const uuis = rawUuis
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => ({ code: String(r.uui_code || ''), name: String(r.uui_name || '') }));
    const packets = rawPackets
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => ({ code: String(r.packet_code || ''), name: String(r.packet_name || '') }));
    const varMap = new Map<string, MasterVariableItem>();
    for (const r of rawVars) {
      if (Number(r.site_code) !== sc) continue;
      const name = String(r.variable_name || '').trim();
      if (!name || varMap.has(name)) continue;
      varMap.set(name, {
        name,
        type: String(r.variable_type || '').trim() || undefined,
        length: r.variable_length != null ? String(r.variable_length) : undefined,
        desc: String(r.variable_desc || '').trim() || undefined,
      });
    }
    // Also surface any variables referenced in the open scenario nodes that aren't in MASTER_VARIABLE
    for (const n of editor.graph?.nodes || []) {
      const dtmfVar = (n.properties.INPUTDTMF?.VarName || n.properties.FLOWDTMF?.VarName || '').trim();
      if (dtmfVar && !varMap.has(dtmfVar)) {
        varMap.set(dtmfVar, { name: dtmfVar, desc: '시나리오 내 사용' });
      }
      for (const v of n.variables || []) {
        const vn = (v.flag1 === 'initValueNew' ? v.expr : v.name || '').trim();
        if (vn && !varMap.has(vn)) {
          varMap.set(vn, { name: vn, desc: '시나리오 내 사용' });
        }
      }
    }
    const variableItems = Array.from(varMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    const variables = variableItems.map((v) => v.name);
    const serviceCodes = rawSvcCodes
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => ({ code: String(r.service_code || ''), name: String(r.service_name || '') }));
    const scenarioFiles: Array<{ file: string; label: string }> = [];
    tree?.sites.forEach((site) => {
      site.groups.forEach((g) => {
        g.scenarios.forEach((s) => {
          scenarioFiles.push({
            file: `${s.site_code}-${s.scenario_code}.vxml`,
            label: `${site.site_name} · ${s.scenario_name}`,
          });
        });
      });
    });
    return {
      voices: voicesCatalog,
      voiceFolders,
      siteName: resolvedSiteName,
      onVoiceCreated: (createdItem) => {
        setVoicesCatalog((prev) => [
          createdItem,
          ...prev.filter((v) => v.file_path.toLowerCase() !== createdItem.file_path.toLowerCase()),
        ]);
        if (createdItem.record_dir) {
          setVoiceFolders((prev) => {
            const exists = prev.some((f) => f.record_dir.toLowerCase() === createdItem.record_dir.toLowerCase());
            if (exists) {
              return prev.map((f) =>
                f.record_dir.toLowerCase() === createdItem.record_dir.toLowerCase()
                  ? { ...f, file_count: f.file_count + 1 }
                  : f
              );
            }
            return [
              ...prev,
              {
                id: null,
                record_dir: createdItem.record_dir,
                site_code: createdItem.site_code ?? null,
                site_name: createdItem.site_name || '',
                class_name: createdItem.record_dir,
                description: '',
                is_local_folder: true,
                file_count: 1,
              },
            ].sort((a, b) => a.record_dir.localeCompare(b.record_dir));
          });
        }
      },
      variables,
      variableItems,
      uuis,
      packets,
      serviceCodes,
      scenarioFiles,
    };
  }, [detail?.site_code, detail?.site_name, editor.graph?.nodes, voicesCatalog, voiceFolders, rawUuis, rawPackets, rawVars, rawSvcCodes, tree]);

  const siteDnisList = useMemo(() => {
    const sc = detail?.site_code ?? 0;
    return rawDnis
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => String(r.dnis || ''))
      .filter(Boolean);
  }, [detail?.site_code, rawDnis]);

  const handleJumpScenarioFile = (fileName: string) => {
    const m = fileName.match(/(\d+)-(\d+)/);
    if (!m) return;
    openScenario(Number(m[1]), Number(m[2]));
  };

  const toggleAllSites = (expand: boolean) => {
    if (!tree) return;
    const next: Record<number, boolean> = {};
    tree.sites.forEach((s) => (next[s.site_code] = expand));
    setExpandedSites(next);
  };

  const activeCodeText = useMemo(() => {
    if (!detail) return '';
    if (codeTab === 'edit-vxml-diff') {
      if (!previewResult) return '상단 [검증] 버튼을 눌러 현재 편집 내용의 VXML Diff를 확인하세요.';
      return previewResult.vxml_diff || '원본 컴파일 VXML과 차이 없음';
    }
    if (codeTab === 'edit-xml-diff') {
      if (!previewResult) return '상단 [검증] 버튼을 눌러 현재 편집 내용의 XML Diff를 확인하세요.';
      return previewResult.xml_diff || '원본 XML과 차이 없음';
    }
    if (codeTab === 'compiled') return previewResult?.vxml_text || detail.compiled_vxml;
    if (codeTab === 'golden-diff') return detail.golden?.unified_diff || '차이 없음 (100% 일치)';
    return previewResult?.xml_text || detail.raw_xml;
  }, [detail, previewResult, codeTab]);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(activeCodeText);
      setCopied(true);
      toast.push('ok', '클립보드에 복사 완료');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.push('err', '복사 실패');
    }
  };

  const downloadLocalFile = (ext: 'xml' | 'vxml') => {
    if (!detail) return;
    const content = ext === 'xml' ? previewResult?.xml_text || detail.raw_xml : previewResult?.vxml_text || detail.compiled_vxml;
    const blob = new Blob([content], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.site_code}-${detail.scenario_code}${editor.isDirty ? '_draft' : ''}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const graph = editor.graph;
  const selectedNode = useMemo(
    () => (graph && selectedNodeKey ? graph.nodes.find((n) => n.key === selectedNodeKey) || null : null),
    [graph, selectedNodeKey]
  );
  const selectedGroup = useMemo(
    () => (graph && selectedGroupId ? graph.groups.find((g) => g.id === selectedGroupId) || null : null),
    [graph, selectedGroupId]
  );
  const selectedEdge = useMemo(
    () => (graph && selectedEdgeId ? graph.edges.find((e) => e.id === selectedEdgeId) || null : null),
    [graph, selectedEdgeId]
  );
  const selectedEdgeSource = useMemo(
    () => (graph && selectedEdge ? graph.nodes.find((n) => n.key === selectedEdge.source) || null : null),
    [graph, selectedEdge]
  );
  const selectedEdgeInternalGroup = useMemo(
    () => (graph && selectedEdge ? findSharedGroupForEdge(graph.groups, selectedEdge.source, selectedEdge.target) || null : null),
    [graph, selectedEdge]
  );
  const selectedOutgoing = useMemo(
    () => (graph && selectedNodeKey ? graph.edges.filter((e) => e.source === selectedNodeKey) : []),
    [graph, selectedNodeKey]
  );
  const selectedWarnings = useMemo(
    () => (graph && selectedNodeKey ? graph.warnings.filter((w) => w.node_key === selectedNodeKey) : []),
    [graph, selectedNodeKey]
  );

  // Non-intrusive real-time diagnostics (#4: strictly excludes disconnected standby/orphan nodes!)
  const flowDiagnostics = useMemo(
    () => (graph ? analyzeFlowDiagnostics(graph.nodes, graph.edges, graph.start_key) : null),
    [graph]
  );

  // Call Flow Dry-Run Simulation (#5: active ONLY when Simulator panel is open)
  const activeHolidayMatrix = holidayMatrixCache[simYear] || null;
  const simTrace = useMemo(() => {
    if (!simOpen || !graph || !detail) return null;
    return runFlowSimulation(
      graph.nodes,
      graph.edges,
      graph.start_key,
      detail.site_code,
      simConfig,
      activeHolidayMatrix
    );
  }, [simOpen, graph, detail, simConfig, activeHolidayMatrix]);

  const simActiveNodeKey = useMemo(() => {
    if (!simTrace || simTrace.steps.length === 0) return null;
    if (simActiveStepIdx !== null) {
      const hit = simTrace.steps.find((s) => s.stepIndex === simActiveStepIdx);
      if (hit) return hit.node.key;
    }
    return simTrace.steps[simTrace.steps.length - 1].node.key;
  }, [simTrace, simActiveStepIdx]);

  const pulseFocusNode = useCallback((nodeKey: string) => {
    setFocusNodeKey(null);
    window.requestAnimationFrame(() => setFocusNodeKey(nodeKey));
  }, []);

  const handleJumpToDiagnostic = useCallback(
    (item: FlowDiagnosticItem) => {
      if (!graph) return;
      setViewMode('canvas');
      if (item.edgeId) {
        setSelectedNodeKey(null);
        setSelectedGroupId(null);
        setSelectedEdgeId(item.edgeId);
        if (item.nodeKey) pulseFocusNode(item.nodeKey);
        return;
      }
      if (item.nodeKey) {
        setSelectedEdgeId(null);
        const grp = findGroupForNode(graph.groups, item.nodeKey);
        if (grp) {
          setSelectedNodeKey(null);
          setSelectedGroupId(grp.id);
          setSelectedGroupMemberKey(item.nodeKey);
        } else {
          setSelectedGroupId(null);
          setSelectedNodeKey(item.nodeKey);
        }
        pulseFocusNode(item.nodeKey);
      }
    },
    [graph, pulseFocusNode]
  );

  // Locate current detail's Site/Group entry in tree for Header "More" menu actions
  const currentTreeLocation = useMemo(() => {
    if (!tree || !detail) return null;
    for (const s of tree.sites) {
      if (s.site_code !== detail.site_code) continue;
      for (const g of s.groups) {
        const hit = g.scenarios.find((sc) => sc.scenario_code === detail.scenario_code);
        if (hit) return { site: s, group: g, item: hit };
      }
    }
    return null;
  }, [tree, detail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Unified 62px Page Title & Control Header (aligned with Portal sub-header layout) */}
      <header className="studio-subheader" style={{ gap: '8px 10px' }}>
        {/* Left Zone: Title + Tree toggle + Active File + Dirty pill + 3-Server Selector */}
        <div className="studio-subheader-title" style={{ gap: 8 }}>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 28, height: 28, flexShrink: 0 }}
            onClick={() => setTreeCollapsed((v) => !v)}
            title={treeCollapsed ? '목록 펼치기' : '목록 접기'}
          >
            {treeCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>

          <span style={{ fontWeight: 800, fontSize: 15.5, letterSpacing: '-0.02em' }}>시나리오</span>

          {detail && (
            <button
              type="button"
              className="pill pill-chip mono"
              style={{
                cursor: 'pointer',
                flexShrink: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                padding: '3px 8px',
              }}
              title={`${detail.scenario_name || detail.file_name} · 클릭하여 프로퍼티 보기`}
              onClick={() =>
                setPropsModalTarget({
                  siteName: currentTreeLocation?.site.site_name || detail.site_name || `사이트 ${detail.site_code}`,
                  groupName: currentTreeLocation?.group.group_name || detail.group_name || '기본',
                  item: {
                    site_code: detail.site_code,
                    scenario_code: detail.scenario_code,
                    file_name: detail.file_name,
                    scenario_name: detail.scenario_name || currentTreeLocation?.item.scenario_name || detail.file_name,
                    description: detail.description || currentTreeLocation?.item.description || '',
                    is_local_draft: detail.is_local_draft,
                    has_local_draft: detail.has_local_draft,
                    node_count: graph?.nodes.length,
                    edge_count: graph?.edges.length,
                  },
                })
              }
            >
              {detail.file_name}
            </button>
          )}

          {editor.isDirty && (
            <span className="pill pill-warn" style={{ fontSize: 10.5, padding: '2px 7px', flexShrink: 0 }}>
              ● 수정
            </span>
          )}

          {/* 3-Server Selector */}
          <select
            className="studio-select mono"
            style={{ height: 28, fontSize: 11.5, padding: '0 6px', flexShrink: 0 }}
            value={serverCode}
            onChange={(e) => {
              const nextSrv = Number(e.target.value);
              if (selectedPair) {
                openScenario(selectedPair.site, selectedPair.scenario, false, null, nextSrv, false);
              } else {
                setServerCode(nextSrv);
              }
            }}
            title="불러올 IVR 서버 선택 (IVR#1 메인 / IVR#2 백업 / IVR#TEST)"
          >
            {SERVER_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Right Zone: Quick Preset Manager + Simulator + Canvas|Diff + Verify + Non-blocking Diagnostics + More */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {canEdit && (
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={() => setPresetManagerOpen(true)}
              title="프리셋 관리 · 커스텀 프리셋 비주얼 제작"
            >
              <Sparkles size={12} style={{ color: 'var(--primary)' }} />
              프리셋
            </button>
          )}

          <button
            type="button"
            className="studio-btn is-sm"
            style={
              simOpen
                ? {
                    background: 'var(--ok-bg)',
                    borderColor: 'var(--ok-fg)',
                    color: 'var(--ok-fg)',
                  }
                : undefined
            }
            disabled={!graph}
            onClick={() => {
              setViewMode('canvas');
              setSimOpen((v) => !v);
            }}
            title="가상 콜 흐름 시뮬레이션 (날짜·시간·DTMF별 경로 추적 및 멘트 연속 듣기)"
          >
            <PlayCircle size={12} style={{ color: 'var(--ok-fg)' }} />
            시뮬레이션
          </button>

          {isAdmin && (
            <SegmentedTabs
              value={viewMode}
              onChange={(nextMode) => {
                setViewMode(nextMode);
                if (nextMode === 'code' && editor.isDirty && !previewResult) {
                  runPreviewCompile(false);
                  setCodeTab('edit-vxml-diff');
                }
              }}
              items={[
                { value: 'canvas', label: <><Network size={12} /> 캔버스</> },
                { value: 'code', label: <><FileCode2 size={12} /> Diff</> },
              ]}
            />
          )}

          <button
            type="button"
            className="studio-btn is-sm"
            disabled={!graph || compilingPreview}
            onClick={() => runPreviewCompile(isAdmin)}
            title="XML · VXML 컴파일 검증"
          >
            {previewResult?.valid ? (
              <CheckCircle2 size={13} style={{ color: 'var(--ok-fg)' }} />
            ) : (
              <GitCompare size={13} />
            )}
            {compilingPreview ? '검증 중' : '검증'}
          </button>

          {canEdit && detail && (
            <button
              type="button"
              className="studio-btn is-sm is-primary"
              onClick={() => {
                if (isEditMode && editor.isDirty) {
                  toast.push('warn', '편집 중인 변경사항을 먼저 저장한 뒤 서버 배포를 진행하세요.');
                  return;
                }
                setDeployModalOpen(true);
              }}
              title="IVR#TEST / IVR#1 / IVR#2 서버 배포 · 자동 백업 · 롤백"
            >
              <UploadCloud size={13} />
              서버 배포
            </button>
          )}

          {flowDiagnostics && (
            <FlowDiagnosticsPopover
              diagnostics={flowDiagnostics}
              showOrphans={showOrphans}
              onToggleOrphans={() => setShowOrphans((v) => !v)}
              onJumpToItem={handleJumpToDiagnostic}
            />
          )}

          {/* Progressive Disclosure "More" Menu */}
          <div ref={moreMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="더보기"
            >
              <MoreHorizontal size={15} />
            </button>
            {moreMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  width: 224,
                  padding: 5,
                  borderRadius: 11,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  boxShadow: 'var(--shadow-modal)',
                  zIndex: 55,
                }}
              >
                {canEdit && (
                  <>
                    <button
                      type="button"
                      className="ctx-menu-item"
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 9px',
                        border: 'none',
                        borderRadius: 7,
                        background: 'transparent',
                        color: 'var(--primary)',
                        fontWeight: 700,
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setPresetManagerOpen(true);
                      }}
                    >
                      <Sparkles size={13} />
                      프리셋 관리 · 편집 ({presets.length})
                    </button>

                    <button
                      type="button"
                      className="ctx-menu-item"
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 9px',
                        border: 'none',
                        borderRadius: 7,
                        background: 'transparent',
                        color: 'var(--text)',
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setGroupModalTarget({ mode: 'create', site: currentTreeLocation?.site || tree?.sites[0] });
                      }}
                    >
                      <FolderPlus size={13} />
                      새 시나리오 그룹 생성
                    </button>

                    <button
                      type="button"
                      className="ctx-menu-item"
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 9px',
                        border: 'none',
                        borderRadius: 7,
                        background: 'transparent',
                        color: 'var(--text)',
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setCreateModalTarget({
                          site: currentTreeLocation?.site || tree?.sites[0],
                          group: currentTreeLocation?.group,
                        });
                      }}
                    >
                      <FilePlus2 size={13} />
                      새 시나리오 생성
                    </button>

                    {detail && currentTreeLocation && (
                      <button
                        type="button"
                        className="ctx-menu-item"
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '7px 9px',
                          border: 'none',
                          borderRadius: 7,
                          background: 'transparent',
                          color: 'var(--text)',
                          fontSize: 12.5,
                          cursor: 'pointer',
                        }}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setCopyModalTarget(currentTreeLocation);
                        }}
                      >
                        <CopyPlus size={13} />
                        현재 시나리오 복제
                      </button>
                    )}
                  </>
                )}

                {detail && (
                  <button
                    type="button"
                    className="ctx-menu-item"
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 9px',
                      border: 'none',
                      borderRadius: 7,
                      background: 'transparent',
                      color: 'var(--text)',
                      fontSize: 12.5,
                      cursor: 'pointer',
                    }}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setPropsModalTarget({
                        siteName: currentTreeLocation?.site.site_name || detail.site_name || `사이트 ${detail.site_code}`,
                        groupName: currentTreeLocation?.group.group_name || detail.group_name || '기본',
                        item: {
                          site_code: detail.site_code,
                          scenario_code: detail.scenario_code,
                          file_name: detail.file_name,
                          scenario_name: detail.scenario_name || currentTreeLocation?.item.scenario_name || detail.file_name,
                          description: detail.description || currentTreeLocation?.item.description || '',
                          is_local_draft: detail.is_local_draft,
                          has_local_draft: detail.has_local_draft,
                          node_count: graph?.nodes.length,
                          edge_count: graph?.edges.length,
                        },
                      });
                    }}
                  >
                    <Info size={13} />
                    시나리오 프로퍼티
                  </button>
                )}

                <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />

                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!detail || Boolean(detail.is_local_draft)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    border: 'none',
                    borderRadius: 7,
                    background: 'transparent',
                    color: 'var(--text)',
                    opacity: !detail || detail.is_local_draft ? 0.45 : 1,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    if (detail) openBackupsModalFor(detail.site_code, detail.scenario_code, detail.file_name);
                  }}
                >
                  <History size={13} />
                  백업 스냅샷 불러오기
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!detail || Boolean(detail.is_local_draft)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    border: 'none',
                    borderRadius: 7,
                    background: 'transparent',
                    color: 'var(--text)',
                    opacity: !detail || detail.is_local_draft ? 0.45 : 1,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onClick={openServerCompareModal}
                >
                  <Server size={13} />
                  3대 서버 동기화 확인
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!selectedPair || loadingDetail || Boolean(detail?.is_local_draft)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    border: 'none',
                    borderRadius: 7,
                    background: 'transparent',
                    color: 'var(--text)',
                    opacity: !selectedPair || detail?.is_local_draft ? 0.45 : 1,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (selectedPair) openScenario(selectedPair.site, selectedPair.scenario, true, selectedNodeKey);
                  }}
                >
                  <RefreshCw size={13} />
                  DS 강제 새로고침
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!graph}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '7px 9px',
                    border: 'none',
                    borderRadius: 7,
                    background: 'transparent',
                    color: 'var(--text)',
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setWarningsModalOpen(true);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle size={13} />
                    전체 경고 보기
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {graph?.warnings.length || 0}
                  </span>
                </button>
                <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!editor.isDirty}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    border: 'none',
                    borderRadius: 7,
                    background: 'transparent',
                    color: editor.isDirty ? 'var(--err-fg)' : 'var(--muted)',
                    opacity: editor.isDirty ? 1 : 0.45,
                    fontSize: 12.5,
                    cursor: editor.isDirty ? 'pointer' : 'default',
                  }}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (window.confirm('현재 수정 내용을 모두 취소하고 불러온 시점으로 되돌릴까요?')) {
                      editor.resetToBaseline();
                      setLoadToken((t) => t + 1);
                      setSelectedNodeKey(null);
                      setSelectedGroupId(null);
                      setSelectedGroupMemberKey(null);
                      setSelectedEdgeId(null);
                      toast.push('ok', '초기 상태로 되돌렸습니다.');
                    }
                  }}
                >
                  <RotateCcw size={13} />
                  수정사항 초기화
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Split Workspace */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden', position: 'relative' }}>
        {!treeCollapsed && (
          <aside
            onContextMenu={(e) => e.preventDefault()}
            style={{
              width: treeWidth,
              flexShrink: 0,
              position: 'relative',
              borderRight: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'visible',
            }}
          >
            <div
              className={`wise-resize-handle is-right ${resizingPanel === 'tree' ? 'is-active' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="시나리오 목록 너비 조절"
              title="드래그하여 너비 조절 (더블클릭으로 기본 폭 복원)"
              onMouseDown={startTreeResize}
              onDoubleClick={resetTreeWidth}
            />
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: 10, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 7 }}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loadTree(search);
                }}
                style={{ display: 'flex', gap: 5 }}
              >
                <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                  <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                  <input
                    type="text"
                    className="studio-input"
                    style={{ width: '100%', minWidth: 0, paddingLeft: 28, height: 32, fontSize: 12 }}
                    placeholder="시나리오·메모·멘트·RSI"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <button type="submit" className="studio-btn is-sm" style={{ flexShrink: 0 }} disabled={loadingTree}>
                  검색
                </button>
              </form>

              <form onSubmit={handleDirectDsFetch} style={{ display: 'flex', gap: 5 }}>
                <input
                  type="text"
                  className="studio-input mono"
                  style={{ flex: 1, minWidth: 0, height: 30, fontSize: 11.5 }}
                  placeholder="DS GET (예: 1-4)"
                  value={dsQuickInput}
                  onChange={(e) => setDsQuickInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="studio-btn is-sm is-primary"
                  style={{ flexShrink: 0 }}
                  disabled={fetchingDs || !dsQuickInput.trim()}
                >
                  <Download size={12} />
                  조회
                </button>
              </form>

              {tree && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontSize: 11, color: 'var(--muted)' }}>
                  <span className="mono" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {tree.site_count}사이트 · {tree.scenario_count}건
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          className="wise-icon-tooltip"
                          data-tip="새 그룹"
                          aria-label="새 그룹"
                          onClick={() => setGroupModalTarget({ mode: 'create', site: tree.sites[0] })}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--primary)',
                            cursor: 'pointer',
                            padding: 2,
                            display: 'inline-flex',
                            alignItems: 'center',
                          }}
                        >
                          <FolderPlus size={13} />
                        </button>
                        <button
                          type="button"
                          className="wise-icon-tooltip"
                          data-tip="새 시나리오"
                          aria-label="새 시나리오"
                          onClick={() => setCreateModalTarget({ site: tree.sites[0] })}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--primary)',
                            cursor: 'pointer',
                            padding: 2,
                            display: 'inline-flex',
                            alignItems: 'center',
                          }}
                        >
                          <FilePlus2 size={13} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="wise-icon-tooltip"
                      data-tip="목록·캐시 새로고침"
                      aria-label="목록·캐시 새로고침"
                      disabled={loadingTree}
                      onClick={() => {
                        loadTree(search, true);
                        refreshVoicesCatalog(true);
                        refreshMasterPickers();
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--muted)',
                        cursor: loadingTree ? 'wait' : 'pointer',
                        padding: 2,
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <RefreshCw size={12.5} className={loadingTree ? 'animate-spin' : ''} />
                    </button>
                    <div style={{ width: 1, height: 11, background: 'var(--border)' }} />
                    <button
                      type="button"
                      onClick={() => toggleAllSites(true)}
                      style={{ border: 'none', background: 'transparent', color: 'var(--muted)', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0, whiteSpace: 'nowrap' }}
                    >
                      펼침
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleAllSites(false)}
                      style={{ border: 'none', background: 'transparent', color: 'var(--muted)', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0, whiteSpace: 'nowrap' }}
                    >
                      접기
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
              {!tree && loadingTree && <div style={{ padding: 14, color: 'var(--muted)' }}>불러오는 중...</div>}
              {tree && tree.sites.length === 0 && (
                <div style={{ padding: 14, color: 'var(--muted)', fontSize: 12 }}>일치하는 시나리오 없음</div>
              )}
              {tree?.sites.map((site) => {
                const isOpen = !!expandedSites[site.site_code];
                const siteTotal = site.groups.reduce((acc, g) => acc + g.scenarios.length, 0);
                return (
                  <div key={site.site_code} style={{ marginBottom: 4 }}>
                    <button
                      type="button"
                      onClick={() => setExpandedSites((p) => ({ ...p, [site.site_code]: !p[site.site_code] }))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setTreeMenu({ kind: 'site', clientX: e.clientX, clientY: e.clientY, site });
                      }}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '6px 7px',
                        border: 'none',
                        borderRadius: 8,
                        background: isOpen ? 'var(--surface-alt)' : 'transparent',
                        color: 'var(--text)',
                        fontWeight: 700,
                        fontSize: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <FolderOpen size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {site.site_name}
                      </span>
                      <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '1px 6px' }}>
                        {siteTotal}
                      </span>
                    </button>

                    {isOpen &&
                      site.groups.map((grp) => (
                        <div key={grp.group_code} style={{ paddingLeft: 13, marginTop: 2 }}>
                          <div
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setTreeMenu({ kind: 'group', clientX: e.clientX, clientY: e.clientY, site, group: grp });
                            }}
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              color: 'var(--muted)',
                              padding: '3px 6px',
                              cursor: 'context-menu',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                            }}
                          >
                            <span>
                              {grp.group_name} ({grp.scenarios.length})
                            </span>
                            {grp.is_local_group && (
                              <span className="pill pill-warn" style={{ fontSize: 9, padding: '0 4px' }}>
                                로컬
                              </span>
                            )}
                          </div>
                          {grp.scenarios.map((sc) => {
                            const active =
                              selectedPair?.site === sc.site_code && selectedPair?.scenario === sc.scenario_code;
                            return (
                              <button
                                key={`${sc.site_code}-${sc.scenario_code}`}
                                type="button"
                                onClick={() => openScenario(sc.site_code, sc.scenario_code)}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setTreeMenu({
                                    kind: 'scenario',
                                    clientX: e.clientX,
                                    clientY: e.clientY,
                                    site,
                                    group: grp,
                                    item: sc,
                                  });
                                }}
                                style={{
                                  width: '100%',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                  padding: '6px 8px',
                                  marginBottom: 2,
                                  borderRadius: 8,
                                  border: active ? '1px solid var(--primary)' : '1px solid transparent',
                                  background: active ? 'var(--chip-bg)' : 'transparent',
                                  color: active ? 'var(--chip-fg)' : 'var(--text)',
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                }}
                              >
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                    <span
                                      style={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: 999,
                                        background: sc.is_local_draft || sc.has_local_draft
                                          ? 'var(--warn-fg)'
                                          : sc.cached
                                          ? 'var(--ok-fg)'
                                          : 'var(--border)',
                                        flexShrink: 0,
                                      }}
                                    />
                                    <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>
                                      {sc.site_code}-{sc.scenario_code}
                                    </span>
                                    {(sc.is_local_draft || sc.has_local_draft) && (
                                      <span className="pill pill-warn" style={{ fontSize: 9, padding: '0 4px' }}>
                                        {sc.is_local_draft ? '로컬' : '초안'}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: active ? 'var(--chip-fg)' : 'var(--muted)',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                      paddingLeft: 11,
                                    }}
                                  >
                                    {sc.scenario_name}
                                  </div>
                                </div>
                                {sc.match_reasons.length > 0 && (
                                  <span className="pill pill-chip" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                                    {sc.match_reasons[0]}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ))}
                  </div>
                );
              })}
            </div>
            </div>
          </aside>
        )}

        {/* Center Workspace */}
        <main ref={mainAreaRef} style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {loadingDetail && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: 30,
                background: 'color-mix(in srgb, var(--app-bg) 68%, transparent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
              }}
            >
              시나리오 불러오는 중...
            </div>
          )}

          {!detail || !graph ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                color: 'var(--muted)',
              }}
            >
              <Network size={28} style={{ opacity: 0.35 }} />
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text)' }}>선택된 시나리오가 없습니다</div>
            </div>
          ) : viewMode === 'canvas' ? (
            <ScenarioCanvas
              scenarioIdKey={`${detail.file_name}@srv${serverCode}@v${loadToken}`}
              canEdit={canEdit}
              isEditMode={isEditMode}
              isDirty={editor.isDirty}
              savingDraft={savingDraft}
              canUndo={editor.canUndo}
              canRedo={editor.canRedo}
              inspectorOpen={Boolean((selectedNode && !selectedGroup) || selectedGroup || selectedEdge)}
              inspectorWidth={inspectorWidth}
              graph={graph}
              presets={presets}
              dnisList={siteDnisList}
              variableItems={siteMasters.variableItems}
              siteName={siteMasters.siteName}
              cardWarningsByNode={flowDiagnostics?.cardWarningsByNode}
              simTrace={simTrace}
              simActiveNodeKey={simActiveNodeKey}
              showOrphans={showOrphans}
              onToggleOrphans={() => setShowOrphans((v) => !v)}
              selectedNodeKey={selectedNodeKey}
              selectedGroupId={selectedGroupId}
              selectedGroupMemberKey={selectedGroupMemberKey}
              selectedEdgeId={selectedEdgeId}
              focusNodeKey={focusNodeKey}
              activeAudioPath={activeAudioPath}
              hasClipboard={Boolean(editor.clipboard)}
              onEnterEditMode={() => {
                setIsEditMode(true);
                toast.push('ok', '편집 모드');
              }}
              onRequestSave={() => setSaveModalPhase('confirm')}
              onRequestExitEditMode={() => {
                if (editor.isDirty) {
                  setExitConfirmOpen(true);
                } else {
                  setIsEditMode(false);
                }
              }}
              onSelectNode={(k) => {
                setSelectedNodeKey(k);
              }}
              onSelectGroup={(gid, memberKey) => {
                setSelectedGroupId(gid);
                setSelectedGroupMemberKey(memberKey ?? null);
              }}
              onSelectEdge={(id) => setSelectedEdgeId(id)}
              onPlayVoice={onPlayVoice}
              onJumpScenario={handleJumpScenarioFile}
              onConnectEndpoints={handleConnectEndpoints}
              onAddConnectedNodeAt={handleAddConnectedNodeAt}
              onInsertNodeOnEdge={handleInsertNodeOnEdge}
              onSpliceNodeOnEdge={handleSpliceNodeOnEdge}
              onToggleLockNodes={handleToggleLockNodes}
              onReconnectEdge={handleReconnectEdge}
              onUpdateEdge={handleUpdateEdge}
              onMoveNodes={handleMoveNodes}
              onAddNodeAt={handleAddNodeAt}
              onInsertPresetAt={handleInsertPresetAt}
              onOpenPresetManager={() => setPresetManagerOpen(true)}
              onAddConnectedNode={handleAddConnectedNode}
              onDuplicateNodes={handleDuplicateNodes}
              onCopyNodes={handleCopyNodes}
              onPasteAt={handlePasteAt}
              onDeleteNodes={handleDeleteNodes}
              onGroupNodes={handleGroupNodes}
              onToggleGroupCollapse={handleToggleGroupCollapse}
              onSaveSelectionAsPreset={(keys, defaultName) => setSavePresetTarget({ nodeKeys: keys, defaultName })}
              onUngroup={handleUngroup}
              onDuplicateGroup={handleDuplicateGroup}
              onCopyGroup={handleCopyGroup}
              onDeleteGroup={handleDeleteGroup}
              onToggleEdgeEnabled={(ed) =>
                handleUpdateEdge(ed.id, { enabled: !ed.enabled }, ed.enabled ? '연결 비활성화' : '연결 활성화')
              }
              onDeleteEdge={handleDeleteEdge}
              onUndo={handleUndo}
              onRedo={handleRedo}
            />
          ) : (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 14, gap: 10, overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <SegmentedTabs
                  value={codeTab}
                  onChange={setCodeTab}
                  items={[
                    { value: 'edit-vxml-diff', label: '수정 VXML Diff' },
                    { value: 'edit-xml-diff', label: '수정 XML Diff' },
                    { value: 'compiled', label: '컴파일 VXML' },
                    { value: 'golden-diff', label: 'DS 골든 Diff' },
                    { value: 'xml', label: '설계 XML' },
                  ]}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button type="button" className="studio-btn is-sm" onClick={() => downloadLocalFile('xml')}>
                    <Download size={12} />
                    .xml
                  </button>
                  <button type="button" className="studio-btn is-sm" onClick={() => downloadLocalFile('vxml')}>
                    <Download size={12} />
                    .vxml
                  </button>
                  <button type="button" className="studio-btn is-sm" onClick={copyCode}>
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? '복사됨' : '복사'}
                  </button>
                </div>
              </div>

              {codeTab === 'edit-vxml-diff' || codeTab === 'edit-xml-diff' || codeTab === 'golden-diff' ? (
                <DiffCodeView text={activeCodeText} />
              ) : (
                <pre className="code-console" style={{ flex: 1, margin: 0 }}>
                  {activeCodeText}
                </pre>
              )}
            </div>
          )}

          {/* Call Flow Dry-Run Simulator Floating Panel (#5) */}
          {simOpen && simTrace && graph && viewMode === 'canvas' && (
            <FlowSimulatorPanel
              config={simConfig}
              trace={simTrace}
              edges={graph.edges}
              oracleHolidayLoaded={Boolean(activeHolidayMatrix?.oracle_connected)}
              activeStepIndex={simActiveStepIdx}
              onChangeConfig={setSimConfig}
              onFocusStep={(stepIdx, nodeKey) => {
                setSimActiveStepIdx(stepIdx);
                pulseFocusNode(nodeKey);
              }}
              onPlaySingleVoice={onPlayVoice}
              onClose={() => {
                setSimOpen(false);
                setSimActiveStepIdx(null);
              }}
            />
          )}

          {/* Right Progressive-Disclosure Node Inspector (scoped inside <main>) */}
          {selectedNode && !selectedGroup && detail && graph && viewMode === 'canvas' && (
            <NodeInspector
              siteCode={detail.site_code}
              node={selectedNode}
              outgoingEdges={selectedOutgoing}
              warnings={selectedWarnings}
              compiledFormVxml={detail.compiled_forms[selectedNode.key] || null}
              masters={siteMasters}
              readOnly={!isEditMode}
              width={inspectorWidth}
              onResizeStart={startInspectorResize}
              onResizeReset={resetInspectorWidth}
              onUpdateNode={handleUpdateNode}
              onDuplicateNode={(k) => handleDuplicateNodes([k])}
              onDeleteNode={(k) => handleDeleteNodes([k])}
              onSelectEdge={(edgeId) => {
                setSelectedNodeKey(null);
                setSelectedEdgeId(edgeId);
              }}
              onAddQuickHolidayBranch={(n) =>
                handleAddConnectedNode(n, 1, { tag_type: 'A', tag_value: 'holiday', text: 'Day : holiday' })
              }
              onClose={() => setSelectedNodeKey(null)}
              onPlayVoice={onPlayVoice}
              onFocusNode={(k) => {
                const grp = findGroupForNode(graph.groups, k);
                if (grp) {
                  setSelectedNodeKey(null);
                  setSelectedGroupId(grp.id);
                } else {
                  setSelectedNodeKey(k);
                }
                setFocusNodeKey(k);
              }}
              onJumpScenario={handleJumpScenarioFile}
            />
          )}

          {/* Right Progressive-Disclosure Group Inspector (scoped inside <main>) */}
          {selectedGroup && detail && graph && viewMode === 'canvas' && (
            <GroupInspector
              siteCode={detail.site_code}
              group={selectedGroup}
              allNodes={graph.nodes}
              allEdges={graph.edges}
              allWarnings={graph.warnings}
              compiledForms={detail.compiled_forms}
              masters={siteMasters}
              readOnly={!isEditMode}
              width={inspectorWidth}
              onResizeStart={startInspectorResize}
              onResizeReset={resetInspectorWidth}
              initialMemberKey={selectedGroupMemberKey}
              onToggleCollapse={handleToggleGroupCollapse}
              onRenameGroup={handleRenameGroup}
              onUngroup={handleUngroup}
              onDuplicateGroup={handleDuplicateGroup}
              onDeleteGroup={handleDeleteGroup}
              onSaveAsPreset={(keys, defaultName) => setSavePresetTarget({ nodeKeys: keys, defaultName })}
              onUpdateNode={handleUpdateNode}
              onSelectEdge={(edgeId) => {
                setSelectedGroupId(null);
                setSelectedEdgeId(edgeId);
              }}
              onToggleEdgeEnabled={(ed) =>
                handleUpdateEdge(ed.id, { enabled: !ed.enabled }, ed.enabled ? '내부 연결 비활성화' : '내부 연결 활성화')
              }
              onDeleteEdge={handleDeleteEdge}
              onAddInternalEdge={(srcKey, dstKey) => handleConnectEndpoints(srcKey, dstKey)}
              onAddQuickHolidayBranch={(n) =>
                handleAddConnectedNode(n, 1, { tag_type: 'A', tag_value: 'holiday', text: 'Day : holiday' })
              }
              onPlayVoice={onPlayVoice}
              onFocusNode={(k) => {
                setSelectedGroupId(null);
                setSelectedNodeKey(k);
                setFocusNodeKey(k);
              }}
              onJumpScenario={handleJumpScenarioFile}
              onClose={() => setSelectedGroupId(null)}
            />
          )}

          {/* Right Progressive-Disclosure Edge Inspector (scoped inside <main>) */}
          {selectedEdge && detail && graph && viewMode === 'canvas' && (
            <EdgeInspector
              edge={selectedEdge}
              sourceNode={selectedEdgeSource}
              allNodes={graph.nodes}
              dnisList={siteDnisList}
              variables={siteMasters.variableItems}
              siteName={siteMasters.siteName}
              readOnly={!isEditMode}
              width={inspectorWidth}
              onResizeStart={startInspectorResize}
              onResizeReset={resetInspectorWidth}
              internalGroupName={selectedEdgeInternalGroup?.name || null}
              onUpdate={handleUpdateEdge}
              onDelete={handleDeleteEdge}
              onClose={() => setSelectedEdgeId(null)}
            />
          )}
        </main>
      </div>

      {/* Left Scenario Tree Context Menu */}
      {treeMenu && (
        <ScenarioTreeContextMenu
          target={treeMenu}
          canEdit={canEdit}
          onClose={() => setTreeMenu(null)}
          onCreateGroup={(site) => setGroupModalTarget({ mode: 'create', site })}
          onRenameGroup={(site, group) => setGroupModalTarget({ mode: 'edit', site, group })}
          onDeleteGroup={handleDeleteLocalGroup}
          onCreateScenario={(site, group) => setCreateModalTarget({ site, group })}
          onOpenScenario={(item, enterEdit) => openScenario(item.site_code, item.scenario_code, false, null, serverCode, enterEdit)}
          onCopyScenario={(site, group, item) => setCopyModalTarget({ site, group, item })}
          onOpenProperties={(site, group, item) =>
            setPropsModalTarget({
              siteName: site.site_name,
              groupName: group.group_name,
              item: {
                ...item,
                node_count:
                  detail && detail.site_code === item.site_code && detail.scenario_code === item.scenario_code
                    ? graph?.nodes.length
                    : item.node_count,
                edge_count:
                  detail && detail.site_code === item.site_code && detail.scenario_code === item.scenario_code
                    ? graph?.edges.length
                    : undefined,
              },
            })
          }
          onOpenBackups={(item) => openBackupsModalFor(item.site_code, item.scenario_code, item.file_name)}
          onDownloadXml={handleDownloadTreeItemXml}
          onDeleteLocal={handleDeleteLocalScenario}
        />
      )}

      {/* Save Preset Modal */}
      {savePresetTarget && graph && (
        <SavePresetModal
          nodes={graph.nodes.filter((n) => savePresetTarget.nodeKeys.includes(n.key) && n.tablekind !== 0)}
          edges={graph.edges}
          existingPresets={presets}
          defaultName={savePresetTarget.defaultName}
          onSaved={async (saved) => {
            setSavePresetTarget(null);
            await loadPresets();
            toast.push('ok', `프리셋 "${saved.name}" 저장 완료`);
          }}
          onClose={() => setSavePresetTarget(null)}
        />
      )}

      {/* Preset Manager & Visual Custom Preset Editor Modal */}
      {presetManagerOpen && (
        <PresetManagerModal
          presets={presets}
          isEditMode={isEditMode}
          siteCode={detail?.site_code ?? 1}
          masters={siteMasters}
          dnisList={siteDnisList}
          onPlayVoice={onPlayVoice}
          onRefresh={loadPresets}
          onInsertPreset={(p) => {
            const anchor = graph?.nodes[graph.nodes.length - 1];
            handleInsertPresetAt(p, anchor ? { x: anchor.x + 220, y: anchor.y + 40 } : { x: 260, y: 120 });
          }}
          onClose={() => setPresetManagerOpen(false)}
        />
      )}

      {/* Save Decision Modal (#8): 비교보기 / 저장 / 취소 */}
      {saveModalPhase === 'confirm' && detail && graph && (
        <SaveDecisionModal
          fileName={detail.file_name}
          editCount={editor.unsavedEditCount}
          nodeCount={graph.nodes.length}
          edgeCount={graph.edges.length}
          groupCount={graph.groups.length}
          saving={savingDraft}
          comparing={compilingPreview}
          onCompare={async () => {
            await runPreviewCompile(false);
            setSaveModalPhase('compare');
          }}
          onSave={handleSaveLocalDraft}
          onCancel={() => setSaveModalPhase('closed')}
        />
      )}

      {/* Visual Before/After Compare Modal (#4 & #8): Semantic Highlight + Detail + Admin-Only Code Diff */}
      {saveModalPhase === 'compare' && detail && graph && (
        <VisualCompareModal
          fileName={detail.file_name}
          beforeGraph={editor.baseline || graph}
          afterGraph={graph}
          preview={previewResult}
          isAdmin={isAdmin}
          saving={savingDraft}
          onPlayVoice={onPlayVoice}
          onSave={handleSaveLocalDraft}
          onBackToDecision={() => setSaveModalPhase('confirm')}
        />
      )}

      {/* Create / Rename Local Scenario Group Modal (#2) */}
      {groupModalTarget && (
        <ScenarioGroupModal
          tree={tree}
          initialSite={groupModalTarget.mode === 'create' ? groupModalTarget.site : groupModalTarget.site}
          editingGroup={
            groupModalTarget.mode === 'edit'
              ? { site: groupModalTarget.site, group: groupModalTarget.group }
              : null
          }
          onSaved={async (res) => {
            const wasEdit = groupModalTarget.mode === 'edit';
            setGroupModalTarget(null);
            setExpandedSites((prev) => ({ ...prev, [res.site_code]: true }));
            await loadTree(search);
            toast.push('ok', wasEdit ? `그룹 "${res.group_name}" 수정 완료` : `새 그룹 "${res.group_name}" 생성 완료`);
          }}
          onClose={() => setGroupModalTarget(null)}
        />
      )}

      {/* Exit Edit Mode Unsaved Changes Confirmation Modal (#4) */}
      {exitConfirmOpen && detail && (
        <ExitEditConfirmModal
          fileName={detail.file_name}
          editCount={editor.unsavedEditCount}
          onDiscardAndExit={() => {
            editor.resetToBaseline();
            setLoadToken((t) => t + 1);
            setSelectedNodeKey(null);
            setSelectedGroupId(null);
            setSelectedGroupMemberKey(null);
            setSelectedEdgeId(null);
            setExitConfirmOpen(false);
            setIsEditMode(false);
            toast.push('ok', '수정사항을 취소하고 조회 모드로 돌아왔습니다.');
          }}
          onCancel={() => setExitConfirmOpen(false)}
        />
      )}

      {/* Group Ungroup Warning Confirmation Modal */}
      {pendingGroupBreak && (
        <GroupUngroupConfirmModal
          groupName={pendingGroupBreak.groupName}
          actionSummary={pendingGroupBreak.actionSummary}
          onConfirm={confirmGroupBreak}
          onCancel={() => setPendingGroupBreak(null)}
        />
      )}

      {/* Create New Local Scenario Modal */}
      {createModalTarget && (
        <CreateScenarioModal
          tree={tree}
          presets={presets}
          initialSite={createModalTarget.site}
          initialGroup={createModalTarget.group}
          onCreated={async (created, chosenPreset) => {
            setCreateModalTarget(null);
            setDetail(created);
            setLoadToken((t) => t + 1);
            setSelectedPair({ site: created.site_code, scenario: created.scenario_code });
            setExpandedSites((prev) => ({ ...prev, [created.site_code]: true }));
            setSelectedNodeKey(null);
            setSelectedGroupId(null);
            setSelectedEdgeId(null);
            setViewMode('canvas');
            setIsEditMode(true);
            await loadTree(search);
            toast.push('ok', `새 시나리오 ${created.file_name} 생성 완료`);
            if (chosenPreset) {
              // Insert chosen starter preset right after START4 node on next tick
              window.setTimeout(() => {
                const batch = instantiatePresetBatch(chosenPreset, created.nodes, created.edges, { x: 280, y: 120 });
                if (batch.nodes.length > 0) {
                  const startNode = created.nodes.find((n) => n.tablekind === 0);
                  const edgesToAdd = [...batch.edges];
                  if (startNode) {
                    edgesToAdd.unshift(createSmartEdge(startNode, batch.nodes[0], [...created.edges, ...batch.edges]));
                  }
                  editor.execute(
                    new InsertNodesBatchCommand(batch.nodes, edgesToAdd, `시작 프리셋 적용: ${chosenPreset.name}`)
                  );
                }
              }, 80);
            }
          }}
          onClose={() => setCreateModalTarget(null)}
        />
      )}

      {/* Copy (Duplicate) Scenario Modal */}
      {copyModalTarget && (
        <CopyScenarioModal
          tree={tree}
          sourceSite={copyModalTarget.site}
          sourceGroup={copyModalTarget.group}
          sourceItem={copyModalTarget.item}
          serverCode={serverCode}
          onCopied={async (created) => {
            setCopyModalTarget(null);
            setDetail(created);
            setLoadToken((t) => t + 1);
            setSelectedPair({ site: created.site_code, scenario: created.scenario_code });
            setExpandedSites((prev) => ({ ...prev, [created.site_code]: true }));
            setSelectedNodeKey(null);
            setSelectedGroupId(null);
            setSelectedEdgeId(null);
            setViewMode('canvas');
            setIsEditMode(true);
            await loadTree(search);
            toast.push('ok', `시나리오 복제 완료 → ${created.file_name}`);
          }}
          onClose={() => setCopyModalTarget(null)}
        />
      )}

      {/* Scenario Properties Modal */}
      {propsModalTarget && (
        <ScenarioPropertiesModal
          siteName={propsModalTarget.siteName}
          groupName={propsModalTarget.groupName}
          item={propsModalTarget.item}
          readOnly={!canEdit}
          onSaved={async (updated) => {
            const tgt = propsModalTarget.item;
            setPropsModalTarget(null);
            if (detail && detail.site_code === tgt.site_code && detail.scenario_code === tgt.scenario_code) {
              setDetail((prev) =>
                prev
                  ? {
                      ...prev,
                      scenario_name: updated.scenario_name,
                      description: updated.description,
                      group_name: updated.group_name,
                    }
                  : prev
              );
            }
            await loadTree(search);
            toast.push('ok', `프로퍼티 저장 완료 (${updated.scenario_name})`);
          }}
          onClose={() => setPropsModalTarget(null)}
        />
      )}

      {/* Warnings Modal */}
      {warningsModalOpen && detail && graph && (
        <div className="modal-backdrop" onClick={() => setWarningsModalOpen(false)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <AlertTriangle size={16} style={{ color: 'var(--warn-fg)' }} />
                검증 경고 · <span className="mono">{detail.file_name}</span> ({graph.warnings.length}건)
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setWarningsModalOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>등급</th>
                      <th>코드</th>
                      <th>노드</th>
                      <th>내용</th>
                    </tr>
                  </thead>
                  <tbody>
                    {graph.warnings.length === 0 && (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--muted)', padding: 20 }}>
                          경고 항목이 없습니다.
                        </td>
                      </tr>
                    )}
                    {graph.warnings.map((w, idx) => (
                      <tr key={idx}>
                        <td>
                          <span className={`pill ${w.severity === 'error' ? 'pill-err' : w.severity === 'warn' ? 'pill-warn' : 'pill-muted'}`}>
                            {w.severity.toUpperCase()}
                          </span>
                        </td>
                        <td className="mono">{w.code}</td>
                        <td>
                          {w.node_key ? (
                            <button
                              type="button"
                              className="studio-btn is-sm mono"
                              onClick={() => {
                                setViewMode('canvas');
                                setShowOrphans(true);
                                setSelectedEdgeId(null);
                                const grp = findGroupForNode(graph.groups, w.node_key!);
                                if (grp) {
                                  setSelectedNodeKey(null);
                                  setSelectedGroupId(grp.id);
                                } else {
                                  setSelectedGroupId(null);
                                  setSelectedNodeKey(w.node_key);
                                }
                                setFocusNodeKey(w.node_key);
                                setWarningsModalOpen(false);
                              }}
                            >
                              #{w.node_key}
                            </button>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td>{w.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn is-primary" onClick={() => setWarningsModalOpen(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Backup Snapshots Modal */}
      {backupsModalOpen && (backupsTargetPair || detail) && (
        <div className="modal-backdrop" onClick={() => setBackupsModalOpen(false)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <History size={16} style={{ color: 'var(--primary)' }} />
                백업 스냅샷 · <span className="mono">{backupsTargetPair?.file || detail?.file_name}</span>
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setBackupsModalOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              {loadingBackups ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>백업 이력 조회 중...</div>
              ) : (
                <div className="studio-table-wrap" style={{ maxHeight: 380, overflowY: 'auto' }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>백업 시각</th>
                        <th>파일명</th>
                        <th>작업자</th>
                        <th>설명</th>
                        <th style={{ width: 96 }}>동작</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backupsList.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted)', padding: 20 }}>
                            기록된 백업 스냅샷이 없습니다.
                          </td>
                        </tr>
                      )}
                      {backupsList.map((b) => (
                        <tr key={b.backup_name}>
                          <td className="mono" style={{ whiteSpace: 'nowrap' }}>{b.backup_datetime}</td>
                          <td className="mono" style={{ fontSize: 11.5 }}>{b.backup_name}</td>
                          <td className="mono">{b.update_user || '-'}</td>
                          <td>{b.backup_desc || '-'}</td>
                          <td>
                            <button
                              type="button"
                              className="studio-btn is-sm is-primary"
                              onClick={() => handleLoadBackupIntoEditor(b)}
                            >
                              불러오기
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn" onClick={() => setBackupsModalOpen(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3-Server Sync Comparison Modal */}
      {serverCmpOpen && detail && (
        <div className="modal-backdrop" onClick={() => setServerCmpOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <Server size={16} style={{ color: 'var(--primary)' }} />
                3대 서버 동기화 확인 · <span className="mono">{detail.file_name}</span>
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setServerCmpOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              {loadingServerCmp || !serverCmp ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>
                  IVR#1 · IVR#2 · IVR#TEST 비교 중...
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className={`pill ${serverCmp.all_synced ? 'pill-ok' : 'pill-warn'}`} style={{ alignSelf: 'flex-start' }}>
                    {serverCmp.all_synced ? '3대 서버 모두 동일 버전' : '서버 간 버전 차이 또는 미배포 감지'}
                  </div>
                  <div className="studio-table-wrap">
                    <table className="studio-table">
                      <thead>
                        <tr>
                          <th>서버</th>
                          <th>IP</th>
                          <th>크기</th>
                          <th>상태</th>
                          <th>로드</th>
                        </tr>
                      </thead>
                      <tbody>
                        {serverCmp.servers.map((s) => (
                          <tr key={s.server_code}>
                            <td style={{ fontWeight: 700 }}>
                              {s.name} <span style={{ fontSize: 11, color: 'var(--muted)' }}>({s.role})</span>
                            </td>
                            <td className="mono">{s.ip}</td>
                            <td className="mono">{s.exists ? `${s.size.toLocaleString()} B` : '-'}</td>
                            <td>
                              {s.exists ? (
                                <span className={`pill ${s.matches_primary ? 'pill-ok' : 'pill-warn'}`}>
                                  {s.matches_primary ? '일치' : '차이'}
                                </span>
                              ) : (
                                <span className="pill pill-err">미존재</span>
                              )}
                            </td>
                            <td>
                              {s.exists && (
                                <button
                                  type="button"
                                  className="studio-btn is-sm"
                                  onClick={() => {
                                    setServerCmpOpen(false);
                                    openScenario(detail.site_code, detail.scenario_code, false, null, s.server_code, false, true);
                                  }}
                                >
                                  열기
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="studio-btn is-primary" onClick={() => setServerCmpOpen(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <ScenarioDeployModal
          open={deployModalOpen}
          siteCode={detail.site_code}
          scenarioCode={detail.scenario_code}
          scenarioName={detail.scenario_name || detail.file_name}
          onClose={() => setDeployModalOpen(false)}
          onDeployed={() => {
            loadTree(search);
            refreshVoicesCatalog(false);
            window.dispatchEvent(new Event('wise-voices-changed'));
            openScenario(detail.site_code, detail.scenario_code, false, null, serverCode, false);
          }}
        />
      )}
    </div>
  );
};
