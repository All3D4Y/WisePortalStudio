import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  GitCompare,
  History,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Undo2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { EdgeInspector } from '../components/flow/EdgeInspector';
import { EditorMasterPickers, NodeInspector } from '../components/flow/NodeInspector';
import { ScenarioCanvas } from '../components/flow/ScenarioCanvas';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import {
  AddEdgeCommand,
  AddNodeCommand,
  buildClonedBatch,
  DeleteEdgesCommand,
  DeleteNodesCommand,
  InsertNodesBatchCommand,
  MoveNodesCommand,
  ReplaceGraphSnapshotCommand,
  UpdateEdgeCommand,
  UpdateNodeCommand,
  useScenarioEditor,
} from '../editor/commandHistory';
import {
  ADVANCED_NODE_CATALOG,
  allocateNextNodeKey,
  CORE_NODE_CATALOG,
  createDefaultNode,
  createSmartEdge,
} from '../editor/nodeFactory';
import {
  BackupSnapshotItem,
  PreviewCompileResponse,
  ScenarioDetailDto,
  ScenarioEdgeDto,
  ScenarioNodeDto,
  ScenarioTreeResponse,
  ServerCompareResponse,
  VoiceCatalogItem,
} from '../types/studio';

interface ScenariosPageProps {
  requestedTarget?: { siteCode: number; scenarioCode: number; nodeKey?: string | null } | null;
  activeAudioPath?: string | null;
  onConsumeTarget?: () => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
}

type ViewMode = 'canvas' | 'code';
type CodeSubTab = 'edit-vxml-diff' | 'edit-xml-diff' | 'compiled' | 'golden-diff' | 'xml';

const SERVER_OPTIONS = [
  { code: 0, label: 'IVR#1' },
  { code: 1, label: 'IVR#2' },
  { code: 2, label: 'IVR#TEST' },
];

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
  requestedTarget,
  activeAudioPath,
  onConsumeTarget,
  onPlayVoice,
}) => {
  const toast = useToast();

  // Tree & active scenario state
  const [tree, setTree] = useState<ScenarioTreeResponse | null>(null);
  const [search, setSearch] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [expandedSites, setExpandedSites] = useState<Record<number, boolean>>({ 1: true });
  const [loadingTree, setLoadingTree] = useState(false);

  const [serverCode, setServerCode] = useState<number>(0);
  const [selectedPair, setSelectedPair] = useState<{ site: number; scenario: number } | null>(null);
  const [detail, setDetail] = useState<ScenarioDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [dsQuickInput, setDsQuickInput] = useState('');
  const [fetchingDs, setFetchingDs] = useState(false);

  // Command-Pattern Editor Engine
  const editor = useScenarioEditor(detail);

  // Selection, views, popovers (Progressive Disclosure)
  const [viewMode, setViewMode] = useState<ViewMode>('canvas');
  const [codeTab, setCodeTab] = useState<CodeSubTab>('edit-vxml-diff');
  const [showOrphans, setShowOrphans] = useState(true);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [focusNodeKey, setFocusNodeKey] = useState<string | null>(null);

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addMenuShowAdv, setAddMenuShowAdv] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [warningsModalOpen, setWarningsModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Preview compile (read-only live XML/VXML diff)
  const [previewResult, setPreviewResult] = useState<PreviewCompileResponse | null>(null);
  const [compilingPreview, setCompilingPreview] = useState(false);

  // Backup snapshots modal & 3-server sync modal
  const [backupsModalOpen, setBackupsModalOpen] = useState(false);
  const [backupsList, setBackupsList] = useState<BackupSnapshotItem[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  const [serverCmpOpen, setServerCmpOpen] = useState(false);
  const [serverCmp, setServerCmp] = useState<ServerCompareResponse | null>(null);
  const [loadingServerCmp, setLoadingServerCmp] = useState(false);

  // Lazy master data cache for smart pickers
  const [voicesCatalog, setVoicesCatalog] = useState<VoiceCatalogItem[]>([]);
  const [rawUuis, setRawUuis] = useState<Array<Record<string, unknown>>>([]);
  const [rawPackets, setRawPackets] = useState<Array<Record<string, unknown>>>([]);
  const [rawVars, setRawVars] = useState<Array<Record<string, unknown>>>([]);
  const [rawDnis, setRawDnis] = useState<Array<Record<string, unknown>>>([]);
  const [rawSvcCodes, setRawSvcCodes] = useState<Array<Record<string, unknown>>>([]);

  const addMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  // Close top popovers on outside click
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) setAddMenuOpen(false);
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  // Silent background load of master pickers once
  useEffect(() => {
    api.voices('').then((r) => setVoicesCatalog(r.items || [])).catch(() => {});
    api.masterTable('uui').then((r) => setRawUuis(r.items || [])).catch(() => {});
    api.masterTable('packets').then((r) => setRawPackets(r.items || [])).catch(() => {});
    api.masterTable('variables').then((r) => setRawVars(r.items || [])).catch(() => {});
    api.masterTable('dnis').then((r) => setRawDnis(r.items || [])).catch(() => {});
    api.masterTable('service-codes').then((r) => setRawSvcCodes(r.items || [])).catch(() => {});
  }, []);

  // Clear preview cache whenever graph changes
  useEffect(() => {
    setPreviewResult(null);
  }, [editor.graph]);

  const loadTree = useCallback(
    async (q = '') => {
      setLoadingTree(true);
      try {
        const res = await api.scenarioTree(q);
        setTree(res);
        if (res.sites.length > 0) {
          setExpandedSites((prev) => {
            const next = { ...prev };
            if (q.trim()) {
              res.sites.forEach((s) => (next[s.site_code] = true));
            } else if (Object.keys(next).length <= 1) {
              res.sites.slice(0, 2).forEach((s) => (next[s.site_code] = true));
            }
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
      targetServerCode?: number
    ) => {
      if (editor.isDirty && !forceRefresh) {
        const ok = window.confirm('저장되지 않은 편집 내용이 있습니다. 다른 시나리오를 불러올까요?');
        if (!ok) return;
      }
      const srv = targetServerCode ?? serverCode;
      setSelectedPair({ site, scenario });
      setLoadingDetail(true);
      setSelectedNodeKey(nodeKey);
      setSelectedEdgeId(null);
      setFocusNodeKey(nodeKey);
      setPreviewResult(null);
      try {
        const d = await api.scenarioDetail(site, scenario, forceRefresh, srv);
        setDetail(d);
        if (forceRefresh) {
          const srvLbl = SERVER_OPTIONS.find((s) => s.code === srv)?.label || `srv=${srv}`;
          toast.push('ok', `${site}-${scenario}.xml (${srvLbl}) 동기화 완료`);
          loadTree(search);
        }
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : `${site}-${scenario} 로드 실패`);
      } finally {
        setLoadingDetail(false);
      }
    },
    [editor.isDirty, serverCode, loadTree, search, toast]
  );

  useEffect(() => {
    loadTree('').then((res) => {
      if (requestedTarget) return;
      const firstSce = res?.sites?.[0]?.groups?.[0]?.scenarios?.[0];
      if (firstSce) openScenario(firstSce.site_code, firstSce.scenario_code);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!requestedTarget) return;
    openScenario(requestedTarget.siteCode, requestedTarget.scenarioCode, false, requestedTarget.nodeKey || null);
    setViewMode('canvas');
    onConsumeTarget?.();
  }, [requestedTarget, openScenario, onConsumeTarget]);

  const handleDirectDsFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    const m = dsQuickInput.trim().match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (!m) {
      toast.push('warn', '형식: 사이트-시나리오 (예: 1-1)');
      return;
    }
    const site = Number(m[1]);
    const sce = Number(m[2]);
    setFetchingDs(true);
    try {
      const d = await api.fetchScenarioFromDs(site, sce, serverCode, true);
      setDetail(d);
      setSelectedPair({ site, scenario: sce });
      setSelectedNodeKey(null);
      setSelectedEdgeId(null);
      setFocusNodeKey(null);
      toast.push('ok', `DS GET 완료 · ${site}-${sce}.xml (노드 ${d.stats.node_count})`);
      await loadTree(search);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'DS 조회 실패');
    } finally {
      setFetchingDs(false);
    }
  };

  // =====================================================================
  // Editor Actions (all wired through Command Pattern!)
  // =====================================================================

  const handleAddNodeAt = useCallback(
    (tablekind: number, rawPos: { x: number; y: number }) => {
      if (!editor.graph) return;
      const nextKey = allocateNextNodeKey(editor.graph.nodes);
      const node = createDefaultNode(tablekind, nextKey, rawPos);
      editor.execute(new AddNodeCommand(node));
      setSelectedEdgeId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `[${nextKey}] ${node.kind_label} 추가`);
    },
    [editor, toast]
  );

  const handleAddNodeQuick = useCallback(
    (tablekind: number) => {
      if (!editor.graph) return;
      const anchor = selectedNodeKey
        ? editor.graph.nodes.find((n) => n.key === selectedNodeKey)
        : editor.graph.nodes[editor.graph.nodes.length - 1];
      const pos = anchor ? { x: anchor.x + 220, y: anchor.y + 40 } : { x: 240, y: 120 };
      handleAddNodeAt(tablekind, pos);
      setAddMenuOpen(false);
    },
    [editor.graph, selectedNodeKey, handleAddNodeAt]
  );

  const handleAddConnectedNode = useCallback(
    (
      sourceNode: ScenarioNodeDto,
      tablekind: number,
      edgeOverride?: { tag_type?: string; tag_value?: string; text?: string }
    ) => {
      if (!editor.graph) return;
      const nextKey = allocateNextNodeKey(editor.graph.nodes);
      const siblingCount = editor.graph.edges.filter((e) => e.source === sourceNode.key).length;
      const newNode = createDefaultNode(tablekind, nextKey, {
        x: sourceNode.x + 230,
        y: sourceNode.y + siblingCount * 95,
      });
      const newEdge = createSmartEdge(sourceNode, newNode, editor.graph.edges, edgeOverride);
      editor.execute(new AddNodeCommand(newNode, newEdge));
      setSelectedEdgeId(null);
      setSelectedNodeKey(nextKey);
      toast.push('ok', `#${sourceNode.key} → [${nextKey}] ${newNode.kind_label} 연결 추가`);
    },
    [editor, toast]
  );

  const handleConnectNodes = useCallback(
    (sourceKey: string, targetKey: string) => {
      if (!editor.graph) return;
      const src = editor.graph.nodes.find((n) => n.key === sourceKey);
      const dst = editor.graph.nodes.find((n) => n.key === targetKey);
      if (!src || !dst) return;
      if (dst.tablekind === 0) {
        toast.push('warn', '시작(START4) 노드로는 연결할 수 없습니다.');
        return;
      }
      const edge = createSmartEdge(src, dst, editor.graph.edges);
      editor.execute(new AddEdgeCommand(edge));
      setSelectedNodeKey(null);
      setSelectedEdgeId(edge.id);
      toast.push('ok', `연결 생성: #${sourceKey} → #${targetKey} (${edge.label})`);
    },
    [editor, toast]
  );

  const handleMoveNodes = useCallback(
    (moves: Array<{ key: string; from: { x: number; y: number }; to: { x: number; y: number } }>, label?: string) => {
      editor.execute(new MoveNodesCommand(moves, label));
    },
    [editor]
  );

  const handleUpdateNode = useCallback(
    (nodeKey: string, nextNode: ScenarioNodeDto, label?: string) => {
      editor.execute(new UpdateNodeCommand(nodeKey, nextNode, label));
    },
    [editor]
  );

  const handleDuplicateNode = useCallback(
    (nodeKey: string) => {
      if (!editor.graph) return;
      const target = editor.graph.nodes.find((n) => n.key === nodeKey);
      if (!target || target.tablekind === 0) {
        toast.push('warn', '시작 노드는 복제할 수 없습니다.');
        return;
      }
      const batch = buildClonedBatch([target], [], editor.graph.nodes, editor.graph.edges, {
        mode: 'offset',
        dx: 195,
        dy: 85,
      });
      if (batch.nodes.length === 0) return;
      editor.execute(new InsertNodesBatchCommand(batch.nodes, batch.edges, `[${target.key}] 노드 복제`));
      setSelectedEdgeId(null);
      setSelectedNodeKey(batch.nodes[0].key);
      toast.push('ok', `노드 복제 → [#${batch.nodes[0].key}]`);
    },
    [editor, toast]
  );

  const handleCopyNode = useCallback(
    (nodeKey: string) => {
      const cnt = editor.copyNodes([nodeKey]);
      if (cnt > 0) toast.push('ok', `노드 [#${nodeKey}] 복사됨 (Ctrl+V로 붙여넣기)`);
    },
    [editor, toast]
  );

  const handlePasteAt = useCallback(
    (rawPos: { x: number; y: number }) => {
      if (!editor.graph || !editor.clipboard) return;
      const batch = buildClonedBatch(
        editor.clipboard.nodes,
        editor.clipboard.edges,
        editor.graph.nodes,
        editor.graph.edges,
        { mode: 'anchor', x: rawPos.x, y: rawPos.y }
      );
      if (batch.nodes.length === 0) return;
      editor.execute(new InsertNodesBatchCommand(batch.nodes, batch.edges, `노드 ${batch.nodes.length}개 붙여넣기`));
      setSelectedEdgeId(null);
      setSelectedNodeKey(batch.nodes[0].key);
      toast.push('ok', `노드 붙여넣기 → [#${batch.nodes[0].key}]`);
    },
    [editor, toast]
  );

  const handleDeleteNode = useCallback(
    (nodeKey: string) => {
      if (!editor.graph) return;
      const target = editor.graph.nodes.find((n) => n.key === nodeKey);
      if (!target) return;
      if (target.tablekind === 0) {
        toast.push('warn', '시작(START4) 노드는 삭제할 수 없습니다.');
        return;
      }
      editor.execute(new DeleteNodesCommand([nodeKey]));
      if (selectedNodeKey === nodeKey) setSelectedNodeKey(null);
      toast.push('ok', `[#${nodeKey}] ${target.kind_label} 삭제 (Ctrl+Z로 복원)`);
    },
    [editor, selectedNodeKey, toast]
  );

  const handleUpdateEdge = useCallback(
    (edgeId: string, patch: Partial<ScenarioEdgeDto>, label?: string) => {
      editor.execute(new UpdateEdgeCommand(edgeId, patch, label));
    },
    [editor]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      editor.execute(new DeleteEdgesCommand([edgeId]));
      if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
      toast.push('ok', '연결선 삭제 (Ctrl+Z로 복원)');
    },
    [editor, selectedEdgeId, toast]
  );

  const handleUndo = useCallback(() => {
    const lbl = editor.undo();
    if (lbl) toast.push('ok', `되돌림: ${lbl}`);
  }, [editor, toast]);

  const handleRedo = useCallback(() => {
    const lbl = editor.redo();
    if (lbl) toast.push('ok', `다시 실행: ${lbl}`);
  }, [editor, toast]);

  // Read-only live preview compile (XML + VXML Diff)
  const runPreviewCompile = useCallback(
    async (switchToCode = true) => {
      if (!detail || !editor.graph) return;
      setCompilingPreview(true);
      try {
        const res = await api.previewCompile({
          site_code: detail.site_code,
          scenario_code: detail.scenario_code,
          server_code: serverCode,
          scenario_flow: editor.graph.scenario_flow,
          nodes: editor.graph.nodes,
          edges: editor.graph.edges,
          start_err_defaults: editor.graph.start_err_defaults,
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
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '미리보기 컴파일 실패');
      } finally {
        setCompilingPreview(false);
      }
    },
    [detail, editor.graph, editor.isDirty, serverCode, toast]
  );

  // Open Backup Snapshots Modal
  const openBackupsModal = async () => {
    if (!detail) return;
    setMoreMenuOpen(false);
    setBackupsModalOpen(true);
    setLoadingBackups(true);
    try {
      const res = await api.scenarioBackups(detail.site_code, detail.scenario_code);
      setBackupsList(res.items || []);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '백업 목록 조회 실패');
    } finally {
      setLoadingBackups(false);
    }
  };

  const handleLoadBackupIntoEditor = async (b: BackupSnapshotItem) => {
    if (!detail) return;
    try {
      const snap = await api.loadBackupSnapshot(detail.site_code, detail.scenario_code, b.backup_name, serverCode);
      editor.execute(
        new ReplaceGraphSnapshotCommand(
          {
            scenario_flow: snap.scenario_flow || '0',
            start_key: snap.start_key,
            nodes: snap.nodes,
            edges: snap.edges,
            warnings: snap.warnings,
            start_err_defaults: snap.start_err_defaults || {},
          },
          `백업 스냅샷 불러오기 (${b.backup_datetime})`
        )
      );
      setBackupsModalOpen(false);
      setSelectedNodeKey(null);
      setSelectedEdgeId(null);
      toast.push('ok', `백업(${b.backup_datetime})을 편집 초안으로 불러왔습니다. (Ctrl+Z로 복원 가능)`);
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

  // Scoped master pickers for the currently open site
  const siteMasters = useMemo<EditorMasterPickers>(() => {
    const sc = detail?.site_code ?? 0;
    const uuis = rawUuis
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => ({ code: String(r.uui_code || ''), name: String(r.uui_name || '') }));
    const packets = rawPackets
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => ({ code: String(r.packet_code || ''), name: String(r.packet_name || '') }));
    const variables = rawVars
      .filter((r) => Number(r.site_code) === sc)
      .map((r) => String(r.variable_name || ''))
      .filter(Boolean);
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
    return { voices: voicesCatalog, variables, uuis, packets, serviceCodes, scenarioFiles };
  }, [detail?.site_code, voicesCatalog, rawUuis, rawPackets, rawVars, rawSvcCodes, tree]);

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
  const selectedEdge = useMemo(
    () => (graph && selectedEdgeId ? graph.edges.find((e) => e.id === selectedEdgeId) || null : null),
    [graph, selectedEdgeId]
  );
  const selectedEdgeSource = useMemo(
    () => (graph && selectedEdge ? graph.nodes.find((n) => n.key === selectedEdge.source) || null : null),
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
  const nonOrphanWarningCount = useMemo(
    () => (graph ? graph.warnings.filter((w) => w.code !== 'ORPHAN_NODE').length : 0),
    [graph]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Calm Single-Row Editor Header (Progressive Disclosure) */}
      <header className="studio-subheader" style={{ minHeight: 46, padding: '6px 12px', gap: '6px 8px' }}>
        <div className="studio-subheader-title" style={{ gap: 6 }}>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            onClick={() => setTreeCollapsed((v) => !v)}
            title={treeCollapsed ? '목록 펼치기' : '목록 접기'}
          >
            {treeCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>

          {detail && <span className="pill pill-chip mono">{detail.file_name}</span>}
          {editor.isDirty && (
            <span className="pill pill-warn" style={{ fontSize: 10.5, padding: '2px 7px' }}>
              ● 수정
            </span>
          )}

          {/* 3-Server Selector (IVR#1 / IVR#2 / IVR#TEST — feature parity with legacy editor) */}
          <select
            className="studio-select mono"
            style={{ height: 28, fontSize: 11.5, padding: '0 6px' }}
            value={serverCode}
            onChange={(e) => {
              const nextSrv = Number(e.target.value);
              setServerCode(nextSrv);
              if (selectedPair) {
                openScenario(selectedPair.site, selectedPair.scenario, false, null, nextSrv);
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {/* Command-Pattern Undo / Redo */}
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            disabled={!editor.canUndo}
            onClick={handleUndo}
            title={editor.undoLabel ? `되돌리기: ${editor.undoLabel} (Ctrl+Z)` : '되돌리기 (Ctrl+Z)'}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            disabled={!editor.canRedo}
            onClick={handleRedo}
            title={editor.redoLabel ? `다시 실행: ${editor.redoLabel} (Ctrl+Y)` : '다시 실행 (Ctrl+Y)'}
          >
            <Redo2 size={14} />
          </button>

          {/* Progressive Disclosure + Add Node Popover */}
          <div ref={addMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="studio-btn is-sm is-primary"
              disabled={!graph}
              onClick={() => {
                setAddMenuOpen((v) => !v);
                setAddMenuShowAdv(false);
              }}
            >
              <Plus size={13} />
              노드
            </button>
            {addMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  width: 236,
                  maxHeight: 410,
                  overflowY: 'auto',
                  padding: 6,
                  borderRadius: 11,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  boxShadow: 'var(--shadow-modal)',
                  zIndex: 55,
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
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 8px',
                      border: 'none',
                      borderRadius: 7,
                      background: 'transparent',
                      color: 'var(--text)',
                      fontSize: 12.5,
                      cursor: 'pointer',
                    }}
                    onClick={() => handleAddNodeQuick(meta.tablekind)}
                  >
                    <span style={{ fontWeight: 600 }}>{meta.label}</span>
                    <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
                  </button>
                ))}
                <div style={{ height: 1, background: 'var(--border)', margin: '5px 4px' }} />
                {!addMenuShowAdv ? (
                  <button
                    type="button"
                    className="ctx-menu-item"
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 8px',
                      border: 'none',
                      borderRadius: 7,
                      background: 'transparent',
                      color: 'var(--primary)',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                    onClick={() => setAddMenuShowAdv(true)}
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
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 8px',
                          border: 'none',
                          borderRadius: 7,
                          background: 'transparent',
                          color: 'var(--text)',
                          fontSize: 12.5,
                          cursor: 'pointer',
                        }}
                        onClick={() => handleAddNodeQuick(meta.tablekind)}
                      >
                        <span style={{ fontWeight: 600 }}>{meta.label}</span>
                        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{meta.shortHint}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Live Read-Only Compile & Diff Verification */}
          <button
            type="button"
            className="studio-btn is-sm"
            disabled={!graph || compilingPreview}
            onClick={() => runPreviewCompile(true)}
            title="현재 편집 내용을 메모리에서 XML 직렬화 + VXML 컴파일하여 Diff 검증 (서버 쓰기 없음)"
          >
            {previewResult?.valid ? (
              <CheckCircle2 size={13} style={{ color: 'var(--ok-fg)' }} />
            ) : (
              <GitCompare size={13} />
            )}
            {compilingPreview ? '검증 중...' : '검증'}
          </button>

          {/* Compact Warning Pill (only shown when non-orphan warnings exist) */}
          {nonOrphanWarningCount > 0 && (
            <button
              type="button"
              className="pill pill-warn mono"
              style={{ cursor: 'pointer' }}
              onClick={() => setWarningsModalOpen(true)}
              title="검증 경고 목록 보기"
            >
              <AlertTriangle size={12} />
              {nonOrphanWarningCount}
            </button>
          )}

          {/* Progressive Disclosure "More" Menu (Backups, 3-Server Compare, DS Sync, Reset) */}
          <div ref={moreMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="더보기 (백업 · 서버비교 · 초기화)"
            >
              <MoreHorizontal size={15} />
            </button>
            {moreMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  width: 218,
                  padding: 5,
                  borderRadius: 11,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  boxShadow: 'var(--shadow-modal)',
                  zIndex: 55,
                }}
              >
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!detail}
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
                  onClick={openBackupsModal}
                >
                  <History size={13} />
                  백업 스냅샷 불러오기
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!detail}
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
                  onClick={openServerCompareModal}
                >
                  <Server size={13} />
                  3대 서버 동기화 확인
                </button>
                <button
                  type="button"
                  className="ctx-menu-item"
                  disabled={!selectedPair || loadingDetail}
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
                    if (window.confirm('현재 수정 내용을 모두 취소하고 원본으로 되돌릴까요?')) {
                      editor.resetToBaseline();
                      setSelectedNodeKey(null);
                      setSelectedEdgeId(null);
                      toast.push('ok', '원본 상태로 초기화했습니다.');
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
            style={{
              width: 244,
              flexShrink: 0,
              borderRight: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11, color: 'var(--muted)' }}>
                  <span className="mono" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {tree.site_count}사이트 · {tree.scenario_count}건
                  </span>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => toggleAllSites(true)}
                      style={{ border: 'none', background: 'transparent', color: 'var(--primary)', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0, whiteSpace: 'nowrap' }}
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
                          <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--muted)', padding: '3px 6px' }}>
                            {grp.group_name} ({grp.scenarios.length})
                          </div>
                          {grp.scenarios.map((sc) => {
                            const active =
                              selectedPair?.site === sc.site_code && selectedPair?.scenario === sc.scenario_code;
                            return (
                              <button
                                key={`${sc.site_code}-${sc.scenario_code}`}
                                type="button"
                                onClick={() => openScenario(sc.site_code, sc.scenario_code)}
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
                                        background: sc.cached ? 'var(--ok-fg)' : 'var(--border)',
                                        flexShrink: 0,
                                      }}
                                    />
                                    <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>
                                      {sc.site_code}-{sc.scenario_code}
                                    </span>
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
          </aside>
        )}

        {/* Center Workspace */}
        <main style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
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
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
              시나리오 미선택
            </div>
          ) : viewMode === 'canvas' ? (
            <ScenarioCanvas
              scenarioIdKey={`${detail.file_name}@srv${serverCode}`}
              graph={graph}
              showOrphans={showOrphans}
              onToggleOrphans={() => setShowOrphans((v) => !v)}
              selectedNodeKey={selectedNodeKey}
              selectedEdgeId={selectedEdgeId}
              focusNodeKey={focusNodeKey}
              activeAudioPath={activeAudioPath}
              canUndo={editor.canUndo}
              canRedo={editor.canRedo}
              undoLabel={editor.undoLabel}
              redoLabel={editor.redoLabel}
              hasClipboard={Boolean(editor.clipboard)}
              onSelectNode={(k) => {
                setSelectedNodeKey(k);
                setFocusNodeKey(k);
              }}
              onSelectEdge={(id) => setSelectedEdgeId(id)}
              onPlayVoice={onPlayVoice}
              onJumpScenario={handleJumpScenarioFile}
              onConnectNodes={handleConnectNodes}
              onMoveNodes={handleMoveNodes}
              onAddNodeAt={handleAddNodeAt}
              onAddConnectedNode={handleAddConnectedNode}
              onDuplicateNode={handleDuplicateNode}
              onCopyNode={handleCopyNode}
              onPasteAt={handlePasteAt}
              onDeleteNode={handleDeleteNode}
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

          {/* Right Progressive-Disclosure Node Inspector (scoped inside <main> so it NEVER clips the left tree) */}
          {selectedNode && detail && graph && viewMode === 'canvas' && (
            <NodeInspector
              siteCode={detail.site_code}
              node={selectedNode}
              outgoingEdges={selectedOutgoing}
              warnings={selectedWarnings}
              compiledFormVxml={detail.compiled_forms[selectedNode.key] || null}
              masters={siteMasters}
              onUpdateNode={handleUpdateNode}
              onDuplicateNode={handleDuplicateNode}
              onDeleteNode={handleDeleteNode}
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
                setSelectedNodeKey(k);
                setFocusNodeKey(k);
              }}
              onJumpScenario={handleJumpScenarioFile}
            />
          )}

          {/* Right Progressive-Disclosure Edge Inspector (scoped inside <main>) */}
          {selectedEdge && detail && graph && viewMode === 'canvas' && (
            <EdgeInspector
              edge={selectedEdge}
              sourceNode={selectedEdgeSource}
              allNodes={graph.nodes}
              dnisList={siteDnisList}
              onUpdate={handleUpdateEdge}
              onDelete={handleDeleteEdge}
              onClose={() => setSelectedEdgeId(null)}
            />
          )}
        </main>
      </div>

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
                                setSelectedNodeKey(w.node_key);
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

      {/* Backup Snapshots Modal (.xmlback from Oracle MASTER_SCENARIO_BACKUP + DS backupvxml) */}
      {backupsModalOpen && detail && (
        <div className="modal-backdrop" onClick={() => setBackupsModalOpen(false)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <History size={16} style={{ color: 'var(--primary)' }} />
                백업 스냅샷 · <span className="mono">{detail.file_name}</span>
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

      {/* 3-Server Sync Comparison Modal (IVR#1 / IVR#2 / IVR#TEST) */}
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
                            <td className="mono">{s.exists ? `${s.size.toLocaleString()}B` : '-'}</td>
                            <td>
                              {!s.exists ? (
                                <span className="pill pill-err">없음</span>
                              ) : s.matches_primary ? (
                                <span className="pill pill-ok">일치</span>
                              ) : (
                                <span className="pill pill-warn">다름</span>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="studio-btn is-sm"
                                disabled={!s.exists}
                                onClick={() => {
                                  setServerCmpOpen(false);
                                  setServerCode(s.server_code);
                                  openScenario(detail.site_code, detail.scenario_code, false, null, s.server_code);
                                }}
                              >
                                열기
                              </button>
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
    </div>
  );
};
