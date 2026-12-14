import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  GitCompare,
  Play,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { TablePagination } from '../components/TablePagination';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { ScanProgressDto, ScanReportDto } from '../types/studio';

interface AnalyzerPageProps {
  onOpenScenario: (siteCode: number, scenarioCode: number, nodeKey?: string | null) => void;
}

type AnalyzerTab = 'tablekinds' | 'golden' | 'holidays' | 'orphans';
type GoldenFilter = 'all' | 'diff' | 'perfect';
type IssueKindFilter = 'all' | 'missing_voice' | 'orphan';

export const AnalyzerPage: React.FC<AnalyzerPageProps> = ({ onOpenScenario }) => {
  const { user } = useAuth();
  const toast = useToast();
  const [report, setReport] = useState<ScanReportDto | null>(null);
  const [progress, setProgress] = useState<ScanProgressDto | null>(null);
  const [tab, setTab] = useState<AnalyzerTab>('tablekinds');
  const [goldenFilter, setGoldenFilter] = useState<GoldenFilter>('all');
  const [goldenQuery, setGoldenQuery] = useState('');
  const [holidayQuery, setHolidayQuery] = useState('');
  const [issueKind, setIssueKind] = useState<IssueKindFilter>('all');
  const [issueQuery, setIssueQuery] = useState('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [startingScan, setStartingScan] = useState(false);
  const canScan = user?.role === 'ADMIN' || user?.role === 'EDITOR';
  const tableWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPage(1);
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
  }, [tab, goldenFilter, goldenQuery, holidayQuery, issueKind, issueQuery]);

  const loadLatest = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.latestScan();
      setReport(res.report);
      if (res.progress) setProgress(res.progress);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '리포트 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadLatest();
  }, [loadLatest]);

  // Sequential polling while background scan is running (prevents overlapping in-flight requests)
  useEffect(() => {
    if (!progress?.running) return;
    let cancelled = false;
    let timerId: number | null = null;
    const pollOnce = async () => {
      try {
        const p = await api.scanProgress();
        if (cancelled) return;
        setProgress(p);
        if (!p.running) {
          const latest = await api.latestScan();
          if (cancelled) return;
          setReport(latest.report);
          if (p.last_error) {
            toast.push('err', `스캔 오류: ${p.last_error}`);
          } else if (latest.report) {
            toast.push(
              'ok',
              `전수 스캔 완료 · ${latest.report.scanned_ok}/${latest.report.total_scenarios} · 골든 ${latest.report.golden_summary.overall_match_rate}%`
            );
          }
          return;
        }
      } catch {
        // transient poll error ignored
      }
      if (!cancelled) {
        timerId = window.setTimeout(pollOnce, 1500);
      }
    };
    timerId = window.setTimeout(pollOnce, 1500);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [progress?.running, toast]);

  const startScan = async (forceRefresh = false) => {
    if (startingScan || progress?.running) return;
    setStartingScan(true);
    try {
      const res = await api.runBatchScan({ force_refresh: forceRefresh, background: true });
      if (res.progress) setProgress(res.progress);
      toast.push('ok', forceRefresh ? 'DS 강제 갱신 전수 스캔 시작' : '시나리오 전수 스캔 시작');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '스캔 시작 실패');
    } finally {
      setStartingScan(false);
    }
  };

  const filteredGolden = useMemo(() => {
    if (!report) return [];
    const q = goldenQuery.trim().toLowerCase();
    return report.golden_scenarios.filter((g) => {
      if (goldenFilter === 'diff' && g.diff_forms === 0 && !g.parse_error) return false;
      if (goldenFilter === 'perfect' && (g.diff_forms > 0 || Boolean(g.parse_error))) return false;
      if (q && !g.file_name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [report, goldenFilter, goldenQuery]);

  const filteredHolidayWarnings = useMemo(() => {
    if (!report) return [];
    const q = holidayQuery.trim().toLowerCase();
    if (!q) return report.holiday_warnings;
    return report.holiday_warnings.filter(
      (w) =>
        w.file_name.toLowerCase().includes(q) ||
        String(w.node_key).includes(q) ||
        (w.message || '').toLowerCase().includes(q)
    );
  }, [report, holidayQuery]);

  const filteredIssues = useMemo(() => {
    if (!report) return [];
    const base =
      issueKind === 'missing_voice'
        ? report.missing_voices
        : issueKind === 'orphan'
        ? report.orphan_nodes
        : [...report.missing_voices, ...report.orphan_nodes];
    const q = issueQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (w) =>
        w.file_name.toLowerCase().includes(q) ||
        String(w.node_key).includes(q) ||
        (w.message || '').toLowerCase().includes(q)
    );
  }, [report, issueKind, issueQuery]);

  const maxNodes = report?.tablekind_stats?.[0]?.node_count || 1;
  const totalNodeSum = useMemo(
    () => (report?.tablekind_stats || []).reduce((acc, t) => acc + t.node_count, 0) || 1,
    [report]
  );

  const activeTabTotal =
    tab === 'tablekinds'
      ? report?.tablekind_stats.length || 0
      : tab === 'golden'
      ? filteredGolden.length
      : tab === 'holidays'
      ? filteredHolidayWarnings.length
      : filteredIssues.length;
  const totalPages = Math.max(1, Math.ceil(activeTabTotal / pageSize));
  const safePage = Math.min(page, totalPages);
  const sliceStart = (safePage - 1) * pageSize;
  const sliceEnd = safePage * pageSize;
  const pageTableKinds = useMemo(
    () => (report?.tablekind_stats || []).slice(sliceStart, sliceEnd),
    [report, sliceStart, sliceEnd]
  );
  const pageGolden = useMemo(() => filteredGolden.slice(sliceStart, sliceEnd), [filteredGolden, sliceStart, sliceEnd]);
  const pageHolidayWarnings = useMemo(
    () => filteredHolidayWarnings.slice(sliceStart, sliceEnd),
    [filteredHolidayWarnings, sliceStart, sliceEnd]
  );
  const pageIssues = useMemo(() => filteredIssues.slice(sliceStart, sliceEnd), [filteredIssues, sliceStart, sliceEnd]);

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
  };

  const handlePageSizeChange = (nextSize: number) => {
    setPageSize(nextSize);
    setPage(1);
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
  };

  const isScanning = Boolean(progress?.running) || startingScan;
  const scanPct =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>전수 스캔 · 골든 테스트</span>
          {report && (
            <span className="pill pill-chip mono">
              {report.scanned_ok}/{report.total_scenarios} · 골든 {report.golden_summary.overall_match_rate}%
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {canScan && (
            <>
              <button type="button" className="studio-btn is-sm is-primary" disabled={isScanning} onClick={() => startScan(false)}>
                <Play size={12} fill="currentColor" />
                {isScanning ? `스캔 중 (${progress?.done}/${progress?.total})` : '전수 스캔 실행'}
              </button>
              <button
                type="button"
                className="studio-btn is-sm"
                disabled={isScanning}
                onClick={() => startScan(true)}
                title="DS에서 전체 시나리오 강제 재다운로드"
              >
                <RefreshCw size={12} className={isScanning ? 'animate-spin' : ''} />
                DS 강제 갱신
              </button>
            </>
          )}
        </div>
      </header>

      <div className="studio-toolbar">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          items={[
            {
              value: 'tablekinds',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <BarChart3 size={12} /> 노드 통계
                </span>
              ),
            },
            {
              value: 'golden',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <GitCompare size={12} /> 골든 테스트
                </span>
              ),
            },
            {
              value: 'holidays',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <AlertTriangle size={12} /> 휴일 누락 ({report?.holiday_warning_count ?? 0})
                </span>
              ),
            },
            {
              value: 'orphans',
              label: `음성 · 고아 (${(report?.missing_voice_count ?? 0) + (report?.orphan_count ?? 0)})`,
            },
          ]}
        />

        {/* Compact Single-Line Summary Pills (Progressive Disclosure) */}
        {report && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="pill pill-ok mono" style={{ fontSize: 10.5 }}>
              100% 일치 {report.golden_summary.perfect_scenarios}/{report.golden_summary.tested_scenarios}
            </span>
            <span className={`pill mono ${report.missing_voice_count > 0 ? 'pill-warn' : 'pill-muted'}`} style={{ fontSize: 10.5 }}>
              미등록 음성 {report.missing_voice_count}
            </span>
            <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>
              고아 {report.orphan_count}
            </span>
          </div>
        )}
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Live Background Scan Progress Banner */}
        {isScanning && progress && (
          <div className="studio-card" style={{ padding: '11px 15px', display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 700, fontSize: 12.5 }}>
                전수 스캔 진행 중 · <span className="mono">{progress.current_file}</span>
              </span>
              <span className="pill pill-chip mono">
                {progress.done} / {progress.total} ({scanPct}%)
              </span>
            </div>
            <div style={{ height: 7, borderRadius: 999, background: 'var(--surface-alt)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${scanPct}%`,
                  height: '100%',
                  background: 'var(--primary)',
                  borderRadius: 999,
                  transition: 'width 240ms ease',
                }}
              />
            </div>
          </div>
        )}

        {!report ? (
          <div className="studio-card" style={{ padding: 28, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 14 }}>스캔 리포트 대기</div>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>
                {loading ? '조회 중...' : isScanning ? '첫 전수 스캔이 완료되면 결과가 자동 표시됩니다.' : '실행된 스캔 리포트가 없습니다.'}
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Tab 1: Node Type Distribution */}
            {tab === 'tablekinds' && (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th style={{ width: 76 }}>kind</th>
                      <th style={{ width: 135 }}>코드</th>
                      <th style={{ width: 145 }}>노드명</th>
                      <th style={{ width: 92 }}>시나리오</th>
                      <th style={{ width: 92 }}>노드 수</th>
                      <th style={{ width: 72 }}>비중</th>
                      <th>분포</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageTableKinds.map((tk) => {
                      const pctBar = Math.max(2, Math.round((tk.node_count / maxNodes) * 100));
                      const share = ((tk.node_count / totalNodeSum) * 100).toFixed(1);
                      return (
                        <tr key={tk.tablekind}>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {tk.tablekind}
                          </td>
                          <td className="mono">{tk.code}</td>
                          <td style={{ fontWeight: 700 }}>{tk.label}</td>
                          <td className="mono">{tk.scenario_count}</td>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {tk.node_count.toLocaleString()}
                          </td>
                          <td className="mono" style={{ color: 'var(--muted)' }}>
                            {share}%
                          </td>
                          <td>
                            <div style={{ height: 9, borderRadius: 999, background: 'var(--surface-alt)', overflow: 'hidden' }}>
                              <div style={{ width: `${pctBar}%`, height: '100%', background: 'var(--primary)', borderRadius: 999 }} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
                <TablePagination
                  totalItems={report.tablekind_stats.length}
                  page={safePage}
                  pageSize={pageSize}
                  onPageChange={handlePageChange}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            )}

            {/* Tab 2: Golden Test per Scenario */}
            {tab === 'golden' && (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <SegmentedTabs
                    value={goldenFilter}
                    onChange={setGoldenFilter}
                    items={[
                      { value: 'all', label: `전체 (${report.golden_scenarios.length})` },
                      { value: 'perfect', label: `100% 일치 (${report.golden_summary.perfect_scenarios})` },
                      {
                        value: 'diff',
                        label: `차이/오류 (${report.golden_scenarios.length - report.golden_summary.perfect_scenarios})`,
                      },
                    ]}
                  />
                  <div style={{ position: 'relative' }}>
                    <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                    <input
                      type="text"
                      className="studio-input mono"
                      style={{ width: 190, paddingLeft: 28 }}
                      placeholder="파일명 (예: 1-4)"
                      value={goldenQuery}
                      onChange={(e) => setGoldenQuery(e.target.value)}
                    />
                  </div>
                </div>

                <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>시나리오</th>
                        <th>DS Forms</th>
                        <th>컴파일</th>
                        <th>정확 일치</th>
                        <th>차이</th>
                        <th>일치율</th>
                        <th style={{ width: 90 }}>열기</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageGolden.map((g) => (
                        <tr key={g.file_name}>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {g.file_name}
                          </td>
                          <td className="mono">{g.ref_forms}</td>
                          <td className="mono">{g.compiled_forms}</td>
                          <td className="mono">{g.exact_forms}</td>
                          <td className="mono">
                            {g.parse_error ? (
                              <span className="pill pill-err" title={g.parse_error}>
                                오류
                              </span>
                            ) : g.diff_forms > 0 ? (
                              <span className="pill pill-warn">
                                {g.diff_forms} ({g.diff_form_ids.slice(0, 4).join(', ')}
                                {g.diff_form_ids.length > 4 ? '…' : ''})
                              </span>
                            ) : (
                              <span className="pill pill-ok">
                                <CheckCircle2 size={11} /> 0
                              </span>
                            )}
                          </td>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {g.match_rate}%
                          </td>
                          <td>
                            <button
                              type="button"
                              className="studio-btn is-sm is-primary"
                              onClick={() => onOpenScenario(g.site_code, g.scenario_code)}
                            >
                              <ExternalLink size={12} />
                              보기
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  totalItems={filteredGolden.length}
                  page={safePage}
                  pageSize={pageSize}
                  onPageChange={handlePageChange}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            )}

            {/* Tab 3: Holiday Omissions */}
            {tab === 'holidays' && (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <div style={{ position: 'relative' }}>
                    <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                    <input
                      type="text"
                      className="studio-input"
                      style={{ width: 220, paddingLeft: 28 }}
                      placeholder="시나리오 · 노드 · 내용 검색"
                      value={holidayQuery}
                      onChange={(e) => setHolidayQuery(e.target.value)}
                    />
                  </div>
                </div>
                <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>시나리오</th>
                        <th>노드</th>
                        <th>코드</th>
                        <th>내용</th>
                        <th style={{ width: 90 }}>이동</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageHolidayWarnings.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: 26, color: 'var(--muted)' }}>
                            휴일 분기 누락 없음
                          </td>
                        </tr>
                      ) : (
                        pageHolidayWarnings.map((w, i) => (
                          <tr key={i}>
                            <td className="mono" style={{ fontWeight: 700 }}>
                              {w.file_name}
                            </td>
                            <td className="mono">#{w.node_key}</td>
                            <td>
                              <span className="pill pill-warn mono">{w.code}</span>
                            </td>
                            <td>{w.message}</td>
                            <td>
                              <button
                                type="button"
                                className="studio-btn is-sm is-primary"
                                onClick={() => onOpenScenario(w.site_code, w.scenario_code, w.node_key)}
                              >
                                <ExternalLink size={12} />
                                이동
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  totalItems={filteredHolidayWarnings.length}
                  page={safePage}
                  pageSize={pageSize}
                  onPageChange={handlePageChange}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            )}

            {/* Tab 4: Missing Voices & Orphans (Separated Filter) */}
            {tab === 'orphans' && (
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <SegmentedTabs
                    value={issueKind}
                    onChange={setIssueKind}
                    items={[
                      { value: 'all', label: `전체 (${report.missing_voices.length + report.orphan_nodes.length})` },
                      { value: 'missing_voice', label: `미등록 음성 (${report.missing_voices.length})` },
                      { value: 'orphan', label: `고아 노드 (${report.orphan_nodes.length})` },
                    ]}
                  />
                  <div style={{ position: 'relative' }}>
                    <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
                    <input
                      type="text"
                      className="studio-input"
                      style={{ width: 220, paddingLeft: 28 }}
                      placeholder="시나리오 · 노드 · 내용 검색"
                      value={issueQuery}
                      onChange={(e) => setIssueQuery(e.target.value)}
                    />
                  </div>
                </div>
                <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
                  <table className="studio-table">
                    <thead>
                      <tr>
                        <th>시나리오</th>
                        <th>노드</th>
                        <th>구분</th>
                        <th>내용</th>
                        <th style={{ width: 90 }}>이동</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageIssues.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: 26, color: 'var(--muted)' }}>
                            해당 항목 없음
                          </td>
                        </tr>
                      ) : (
                        pageIssues.map((w, i) => (
                          <tr key={i}>
                            <td className="mono" style={{ fontWeight: 700 }}>
                              {w.file_name}
                            </td>
                            <td className="mono">#{w.node_key}</td>
                            <td>
                              <span className={`pill mono ${w.code === 'ORPHAN_NODE' ? 'pill-muted' : 'pill-warn'}`}>
                                {w.code === 'ORPHAN_NODE' ? '고아 노드' : '미등록 음성'}
                              </span>
                            </td>
                            <td>{w.message}</td>
                            <td>
                              <button
                                type="button"
                                className="studio-btn is-sm"
                                onClick={() => onOpenScenario(w.site_code, w.scenario_code, w.node_key)}
                              >
                                <ExternalLink size={12} />
                                이동
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  totalItems={filteredIssues.length}
                  page={safePage}
                  pageSize={pageSize}
                  onPageChange={handlePageChange}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
