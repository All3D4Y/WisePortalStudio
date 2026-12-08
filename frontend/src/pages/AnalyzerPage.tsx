import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  GitCompare,
  Play,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { ScanReportDto } from '../types/studio';

interface AnalyzerPageProps {
  onOpenScenario: (siteCode: number, scenarioCode: number, nodeKey?: string | null) => void;
}

type AnalyzerTab = 'tablekinds' | 'golden' | 'holidays' | 'orphans';

export const AnalyzerPage: React.FC<AnalyzerPageProps> = ({ onOpenScenario }) => {
  const { user } = useAuth();
  const toast = useToast();
  const [report, setReport] = useState<ScanReportDto | null>(null);
  const [tab, setTab] = useState<AnalyzerTab>('tablekinds');
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const canScan = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  const loadLatest = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.latestScan();
      setReport(res.report);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '리포트 조회 실패');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadLatest();
  }, [loadLatest]);

  const runScan = async (forceRefresh = false) => {
    setScanning(true);
    try {
      const res = await api.runBatchScan({ force_refresh: forceRefresh, crawl_links: true, max_crawl: 60 });
      setReport(res);
      toast.push(
        'ok',
        `스캔 완료 · ${res.scanned_ok}개 시나리오 · 골든 일치율 ${res.golden_summary.overall_match_rate}%`
      );
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '배치 스캔 실행 실패');
    } finally {
      setScanning(false);
    }
  };

  const maxNodes = report?.tablekind_stats?.[0]?.node_count || 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>전수 스캔 · VXML 골든 테스트</span>
          {report && (
            <span className="pill pill-chip mono">
              {report.source_mode === 'oracle+ds' ? 'Oracle 204 전수' : 'DS 캐시 + 링크 크롤'} · #{report.report_id}
            </span>
          )}
        </div>

        <SegmentedTabs
          value={tab}
          onChange={setTab}
          items={[
            { value: 'tablekinds', label: <><BarChart3 size={13} /> tablekind 통계</> },
            { value: 'golden', label: <><GitCompare size={13} /> 골든 테스트</> },
            { value: 'holidays', label: <><AlertTriangle size={13} /> 휴일 누락 ({report?.holiday_warning_count ?? 0})</> },
            { value: 'orphans', label: <>고아 · 음성 ({(report?.orphan_count ?? 0) + (report?.missing_voice_count ?? 0)})</> },
          ]}
        />

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          {canScan && (
            <>
              <button type="button" className="studio-btn is-primary" disabled={scanning} onClick={() => runScan(false)}>
                <Play size={13} fill="currentColor" />
                {scanning ? '스캔 실행 중...' : '스캔 & 골든 테스트'}
              </button>
              <button
                type="button"
                className="studio-btn"
                disabled={scanning}
                onClick={() => runScan(true)}
                title="DS에서 최신 파일 재다운로드 후 스캔"
              >
                <RefreshCw size={13} className={scanning ? 'animate-spin' : ''} />
                DS 강제 갱신
              </button>
            </>
          )}
        </div>
      </header>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {!report ? (
          <div className="studio-card" style={{ padding: 28, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 14 }}>스캔 리포트 없음</div>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>
                {loading ? '조회 중...' : '스캔을 실행하면 tablekind 실측 통계, 고아/휴일 누락, VXML 골든 일치율을 산출합니다.'}
              </div>
            </div>
            {canScan && (
              <button type="button" className="studio-btn is-primary" disabled={scanning} onClick={() => runScan(false)}>
                <Play size={13} fill="currentColor" />
                최초 스캔 실행
              </button>
            )}
          </div>
        ) : (
          <>
            {/* KPI Strip */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
              <div className="studio-card" style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>스캔 시나리오</div>
                <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
                  {report.scanned_ok} / {report.total_scenarios}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  실패 {report.failed_count}건 · 사용 타입 {report.tablekind_stats.length}종
                </div>
              </div>

              <div className="studio-card" style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>VXML 골든 일치율</div>
                <div
                  className="mono"
                  style={{
                    fontSize: 22,
                    fontWeight: 800,
                    marginTop: 4,
                    color: report.golden_summary.overall_match_rate >= 95 ? 'var(--ok-fg)' : 'var(--warn-fg)',
                  }}
                >
                  {report.golden_summary.overall_match_rate}%
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  {report.golden_summary.matched_forms}/{report.golden_summary.total_ref_forms} forms · 100% 일치{' '}
                  {report.golden_summary.perfect_scenarios}/{report.golden_summary.tested_scenarios}건
                </div>
              </div>

              <div className="studio-card" style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>휴일 분기 누락 (FLOWDAY4)</div>
                <div
                  className="mono"
                  style={{
                    fontSize: 22,
                    fontWeight: 800,
                    marginTop: 4,
                    color: report.holiday_warning_count > 0 ? 'var(--warn-fg)' : 'var(--ok-fg)',
                  }}
                >
                  {report.holiday_warning_count}건
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>define/holiday 불일치 노드</div>
              </div>

              <div className="studio-card" style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>고아 노드 · 미등록 음성</div>
                <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
                  {report.orphan_count} / {report.missing_voice_count}
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>VXML 제외 대상 · 음성 점검</div>
              </div>
            </div>

            {/* Tab 1: tablekind Empirical Distribution */}
            {tab === 'tablekinds' && (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th style={{ width: 90 }}>tablekind</th>
                      <th style={{ width: 140 }}>코드</th>
                      <th style={{ width: 150 }}>노드명</th>
                      <th style={{ width: 100 }}>시나리오 수</th>
                      <th style={{ width: 100 }}>총 노드 수</th>
                      <th>분포 (M2 1계층 전용 UI 근거)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.tablekind_stats.map((tk) => {
                      const pct = Math.max(2, Math.round((tk.node_count / maxNodes) * 100));
                      return (
                        <tr key={tk.tablekind}>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {tk.tablekind}
                          </td>
                          <td className="mono">{tk.code}</td>
                          <td style={{ fontWeight: 700 }}>{tk.label}</td>
                          <td className="mono">{tk.scenario_count}</td>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {tk.node_count}
                          </td>
                          <td>
                            <div style={{ height: 10, borderRadius: 999, background: 'var(--surface-alt)', overflow: 'hidden' }}>
                              <div style={{ width: `${pct}%`, height: '100%', background: 'var(--primary)', borderRadius: 999 }} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Tab 2: Golden Test per Scenario */}
            {tab === 'golden' && (
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>시나리오</th>
                      <th>DS Forms</th>
                      <th>컴파일 Forms</th>
                      <th>정확 일치</th>
                      <th>DB참조 대기</th>
                      <th>차이</th>
                      <th>일치율</th>
                      <th style={{ width: 90 }}>열기</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.golden_scenarios.map((g) => (
                      <tr key={g.file_name}>
                        <td className="mono" style={{ fontWeight: 700 }}>
                          {g.file_name}
                        </td>
                        <td className="mono">{g.ref_forms}</td>
                        <td className="mono">{g.compiled_forms}</td>
                        <td className="mono">{g.exact_forms}</td>
                        <td className="mono">{g.oracle_deferred_forms}</td>
                        <td className="mono">
                          {g.diff_forms > 0 ? (
                            <span className="pill pill-err">
                              {g.diff_forms} ({g.diff_form_ids.join(', ')})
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
            )}

            {/* Tab 3: Holiday Omissions */}
            {tab === 'holidays' && (
              <div className="studio-table-wrap">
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
                    {report.holiday_warnings.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 26, color: 'var(--muted)' }}>
                          휴일 분기 누락 시나리오 없음
                        </td>
                      </tr>
                    ) : (
                      report.holiday_warnings.map((w, i) => (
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
            )}

            {/* Tab 4: Orphans & Missing Voices */}
            {tab === 'orphans' && (
              <div className="studio-table-wrap">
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
                    {[...report.missing_voices, ...report.orphan_nodes].length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 26, color: 'var(--muted)' }}>
                          고아 노드 및 누락 음성 없음
                        </td>
                      </tr>
                    ) : (
                      [...report.missing_voices, ...report.orphan_nodes].map((w, i) => (
                        <tr key={i}>
                          <td className="mono" style={{ fontWeight: 700 }}>
                            {w.file_name}
                          </td>
                          <td className="mono">#{w.node_key}</td>
                          <td>
                            <span className={`pill mono ${w.code === 'ORPHAN_NODE' ? 'pill-muted' : 'pill-warn'}`}>
                              {w.code}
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
            )}
          </>
        )}
      </div>
    </div>
  );
};
