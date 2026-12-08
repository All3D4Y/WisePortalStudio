import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FolderOpen,
  GitCompare,
  Network,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ScenarioCanvas } from '../components/flow/ScenarioCanvas';
import { NodeInspector } from '../components/flow/NodeInspector';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { ScenarioDetailDto, ScenarioTreeResponse } from '../types/studio';
import { LayoutMode } from '../utils/layout';

interface ScenariosPageProps {
  requestedTarget?: { siteCode: number; scenarioCode: number; nodeKey?: string | null } | null;
  onConsumeTarget?: () => void;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
}

type ViewMode = 'canvas' | 'code';
type CodeSubTab = 'diff' | 'xml' | 'compiled' | 'reference';

export const ScenariosPage: React.FC<ScenariosPageProps> = ({
  requestedTarget,
  onConsumeTarget,
  onPlayVoice,
}) => {
  const toast = useToast();
  const [tree, setTree] = useState<ScenarioTreeResponse | null>(null);
  const [search, setSearch] = useState('');
  const [expandedSites, setExpandedSites] = useState<Record<number, boolean>>({ 1: true });
  const [loadingTree, setLoadingTree] = useState(false);

  const [selectedPair, setSelectedPair] = useState<{ site: number; scenario: number } | null>(null);
  const [detail, setDetail] = useState<ScenarioDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('canvas');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('dagre-lr');
  const [codeTab, setCodeTab] = useState<CodeSubTab>('diff');
  const [showOrphans, setShowOrphans] = useState(true);

  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [focusNodeKey, setFocusNodeKey] = useState<string | null>(null);
  const [warningsModalOpen, setWarningsModalOpen] = useState(false);

  // Direct DS GET input ("1-1")
  const [dsQuickInput, setDsQuickInput] = useState('');
  const [fetchingDs, setFetchingDs] = useState(false);

  const loadTree = useCallback(
    async (q = '') => {
      setLoadingTree(true);
      try {
        const res = await api.scenarioTree(q);
        setTree(res);
        if (res.sites.length > 0) {
          setExpandedSites((prev) => {
            const next = { ...prev };
            res.sites.slice(0, 3).forEach((s) => {
              if (next[s.site_code] === undefined) next[s.site_code] = true;
            });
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
    async (site: number, scenario: number, forceRefresh = false, nodeKey: string | null = null) => {
      setSelectedPair({ site, scenario });
      setLoadingDetail(true);
      setSelectedNodeKey(nodeKey);
      setFocusNodeKey(nodeKey);
      try {
        const d = await api.scenarioDetail(site, scenario, forceRefresh);
        setDetail(d);
        if (forceRefresh) {
          toast.push('ok', `${site}-${scenario}.xml DS 최신 동기화 완료`);
          loadTree(search);
        }
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : `${site}-${scenario} 로드 실패`);
      } finally {
        setLoadingDetail(false);
      }
    },
    [loadTree, search, toast]
  );

  useEffect(() => {
    loadTree('').then((res) => {
      if (requestedTarget) return;
      const firstSce = res?.sites?.[0]?.groups?.[0]?.scenarios?.[0];
      if (firstSce) {
        openScenario(firstSce.site_code, firstSce.scenario_code);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!requestedTarget) return;
    openScenario(requestedTarget.siteCode, requestedTarget.scenarioCode, false, requestedTarget.nodeKey || null);
    setViewMode('canvas');
    onConsumeTarget?.();
  }, [requestedTarget, openScenario, onConsumeTarget]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadTree(search);
  };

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
      const d = await api.fetchScenarioFromDs(site, sce, 0, true);
      setDetail(d);
      setSelectedPair({ site, scenario: sce });
      setSelectedNodeKey(null);
      setFocusNodeKey(null);
      toast.push('ok', `DS GET 완료: ${site}-${sce}.xml (노드 ${d.stats.node_count})`);
      await loadTree(search);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'DS 조회 실패');
    } finally {
      setFetchingDs(false);
    }
  };

  const handleJumpScenarioFile = (fileName: string) => {
    const m = fileName.match(/(\d+)-(\d+)/);
    if (!m) return;
    openScenario(Number(m[1]), Number(m[2]));
  };

  const selectedNode = useMemo(
    () => (detail && selectedNodeKey ? detail.nodes.find((n) => n.key === selectedNodeKey) || null : null),
    [detail, selectedNodeKey]
  );

  const selectedOutgoing = useMemo(
    () => (detail && selectedNodeKey ? detail.edges.filter((e) => e.source === selectedNodeKey) : []),
    [detail, selectedNodeKey]
  );

  const selectedWarnings = useMemo(
    () => (detail && selectedNodeKey ? detail.warnings.filter((w) => w.node_key === selectedNodeKey) : []),
    [detail, selectedNodeKey]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Standard Sub-Header (62px) */}
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>시나리오 뷰어</span>
          {detail && (
            <>
              <span className="pill pill-chip mono">{detail.file_name}</span>
              <span className="pill pill-muted mono">
                노드 {detail.stats.node_count} · 연결 {detail.stats.edge_count}
                {detail.stats.orphan_count > 0 ? ` · 고아 ${detail.stats.orphan_count}` : ''}
              </span>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <SegmentedTabs
            value={viewMode}
            onChange={setViewMode}
            items={[
              { value: 'canvas', label: <><Network size={13} /> 비주얼 캔버스</> },
              { value: 'code', label: <><FileCode2 size={13} /> XML / VXML</> },
            ]}
          />
          {viewMode === 'canvas' && (
            <SegmentedTabs
              value={layoutMode}
              onChange={setLayoutMode}
              tone="oxe"
              items={[
                { value: 'original', label: '원본 배치' },
                { value: 'dagre-lr', label: '좌→우' },
                { value: 'dagre-tb', label: '위→아래' },
              ]}
            />
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          {detail?.golden && (
            <button
              type="button"
              className={`pill mono ${detail.golden.diff_forms === 0 ? 'pill-ok' : 'pill-warn'}`}
              style={{ cursor: 'pointer' }}
              onClick={() => {
                setViewMode('code');
                setCodeTab('diff');
              }}
            >
              {detail.golden.diff_forms === 0 ? <CheckCircle2 size={12} /> : <GitCompare size={12} />}
              VXML {detail.golden.match_rate}%
            </button>
          )}
          {detail && detail.warnings.length > 0 && (
            <button
              type="button"
              className="pill pill-warn mono"
              style={{ cursor: 'pointer' }}
              onClick={() => setWarningsModalOpen(true)}
            >
              <AlertTriangle size={12} />
              경고 {detail.warnings.length}
            </button>
          )}
          {viewMode === 'canvas' && detail && detail.stats.orphan_count > 0 && (
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={() => setShowOrphans((v) => !v)}
              title="고아 노드 표시 전환"
            >
              {showOrphans ? <Eye size={13} /> : <EyeOff size={13} />}
              고아
            </button>
          )}
          {selectedPair && (
            <button
              type="button"
              className="studio-btn is-sm"
              disabled={loadingDetail}
              onClick={() => openScenario(selectedPair.site, selectedPair.scenario, true, selectedNodeKey)}
            >
              <RefreshCw size={13} className={loadingDetail ? 'animate-spin' : ''} />
              DS 동기화
            </button>
          )}
        </div>
      </header>

      {/* Split Workspace: Left Tree + Center Canvas/Code + Right Inspector */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {/* Left Tree Sidebar */}
        <aside
          style={{
            width: 268,
            flexShrink: 0,
            borderRight: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Search + Direct DS GET */}
          <div style={{ padding: 10, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 7 }}>
            <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: 5 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                <input
                  type="text"
                  className="studio-input"
                  style={{ width: '100%', paddingLeft: 28, height: 32, fontSize: 12 }}
                  placeholder="시나리오 · 메모 · 멘트 · RSI"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button type="submit" className="studio-btn is-sm" disabled={loadingTree}>
                검색
              </button>
            </form>

            <form onSubmit={handleDirectDsFetch} style={{ display: 'flex', gap: 5 }}>
              <input
                type="text"
                className="studio-input mono"
                style={{ flex: 1, height: 30, fontSize: 11.5 }}
                placeholder="DS GET (예: 1-1)"
                value={dsQuickInput}
                onChange={(e) => setDsQuickInput(e.target.value)}
              />
              <button type="submit" className="studio-btn is-sm is-primary" disabled={fetchingDs || !dsQuickInput.trim()}>
                <Download size={12} />
                조회
              </button>
            </form>

            {tree && (
              <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--muted)' }}>
                <span>{tree.oracle_connected ? 'Oracle + DS' : 'DS 캐시 모드'}</span>
                <span>
                  {tree.site_count}개 사이트 · {tree.scenario_count}건
                </span>
              </div>
            )}
          </div>

          {/* Tree Scroll Area */}
          <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
            {!tree && loadingTree && <div style={{ padding: 14, color: 'var(--muted)' }}>불러오는 중...</div>}
            {tree && tree.sites.length === 0 && (
              <div style={{ padding: 14, color: 'var(--muted)', fontSize: 12 }}>일치하는 시나리오가 없습니다.</div>
            )}
            {tree?.sites.map((site) => {
              const isOpen = !!expandedSites[site.site_code];
              return (
                <div key={site.site_code} style={{ marginBottom: 4 }}>
                  <button
                    type="button"
                    onClick={() => setExpandedSites((p) => ({ ...p, [site.site_code]: !p[site.site_code] }))}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 7px',
                      border: 'none',
                      borderRadius: 8,
                      background: 'transparent',
                      color: 'var(--text)',
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <FolderOpen size={13} style={{ color: 'var(--primary)' }} />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {site.site_name}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                      #{site.site_code}
                    </span>
                  </button>

                  {isOpen &&
                    site.groups.map((grp) => (
                      <div key={grp.group_code} style={{ paddingLeft: 14, marginTop: 2 }}>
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
                                <div className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>
                                  {sc.site_code}-{sc.scenario_code}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11,
                                    color: active ? 'var(--chip-fg)' : 'var(--muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {sc.scenario_name}
                                </div>
                              </div>
                              {sc.warning_count ? (
                                <span className="pill pill-warn mono" style={{ fontSize: 10, padding: '1px 6px' }}>
                                  {sc.warning_count}
                                </span>
                              ) : null}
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

        {/* Center Pane: React Flow Canvas or Code/Diff View */}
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

          {!detail ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
              좌측 목록에서 시나리오를 선택하거나 DS 코드(예: 1-1)를 조회하세요.
            </div>
          ) : viewMode === 'canvas' ? (
            <ScenarioCanvas
              scenario={detail}
              layoutMode={layoutMode}
              showOrphans={showOrphans}
              selectedNodeKey={selectedNodeKey}
              focusNodeKey={focusNodeKey}
              onSelectNode={(k) => {
                setSelectedNodeKey(k);
                setFocusNodeKey(k);
              }}
              onPlayVoice={onPlayVoice}
              onJumpScenario={handleJumpScenarioFile}
            />
          ) : (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 14, gap: 10, overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <SegmentedTabs
                  value={codeTab}
                  onChange={setCodeTab}
                  items={[
                    { value: 'diff', label: 'VXML 골든 Diff' },
                    { value: 'compiled', label: '컴파일 VXML' },
                    { value: 'reference', label: 'DS 원본 VXML' },
                    { value: 'xml', label: '설계 원본 XML' },
                  ]}
                />
                {detail.golden && (
                  <div className="mono" style={{ display: 'flex', gap: 6, fontSize: 11.5 }}>
                    <span className="pill pill-ok">정확 {detail.golden.exact_match_forms}</span>
                    {detail.golden.oracle_deferred_forms > 0 && (
                      <span className="pill pill-chip">DB참조대기 {detail.golden.oracle_deferred_forms}</span>
                    )}
                    {detail.golden.diff_forms > 0 && (
                      <span className="pill pill-err">차이 {detail.golden.diff_forms}</span>
                    )}
                  </div>
                )}
              </div>

              <pre className="code-console" style={{ flex: 1, margin: 0 }}>
                {codeTab === 'diff'
                  ? detail.golden?.unified_diff || '차이 없음 (100% 일치)'
                  : codeTab === 'compiled'
                  ? detail.compiled_vxml
                  : codeTab === 'reference'
                  ? detail.reference_vxml || detail.vxml_error || 'DS 원본 VXML 없음'
                  : detail.raw_xml}
              </pre>
            </div>
          )}
        </main>

        {/* Right Inspector Drawer (Progressive Disclosure on node selection) */}
        {selectedNode && detail && viewMode === 'canvas' && (
          <NodeInspector
            node={selectedNode}
            outgoingEdges={selectedOutgoing}
            warnings={selectedWarnings}
            compiledFormVxml={detail.compiled_forms[selectedNode.key] || null}
            onClose={() => setSelectedNodeKey(null)}
            onPlayVoice={onPlayVoice}
            onFocusNode={(k) => {
              setSelectedNodeKey(k);
              setFocusNodeKey(k);
            }}
            onJumpScenario={handleJumpScenarioFile}
          />
        )}
      </div>

      {/* Warnings Draggable Modal */}
      {warningsModalOpen && detail && (
        <div className="modal-backdrop" onClick={() => setWarningsModalOpen(false)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <AlertTriangle size={16} style={{ color: 'var(--warn-fg)' }} />
                검증 경고 · <span className="mono">{detail.file_name}</span> ({detail.warnings.length}건)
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
                    {detail.warnings.map((w, idx) => (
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
    </div>
  );
};
