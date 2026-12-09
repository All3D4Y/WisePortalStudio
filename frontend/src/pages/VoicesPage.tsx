import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Mic, Play, RefreshCw, Search, Volume2, X } from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { TtsStudioPanel } from '../components/voices/TtsStudioPanel';
import { VoiceCatalogItem, VoiceCatalogResponse } from '../types/studio';

interface VoicesPageProps {
  activeAudioPath?: string | null;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onOpenScenarioNode: (siteCode: number, scenarioCode: number, nodeKey: string) => void;
}

type UsageFilter = 'all' | 'used' | 'unused';
type VoicesSubTab = 'catalog' | 'tts';
const PAGE_SIZE = 50;

export const VoicesPage: React.FC<VoicesPageProps> = ({ activeAudioPath, onPlayVoice, onOpenScenarioNode }) => {
  const toast = useToast();
  const [subTab, setSubTab] = useState<VoicesSubTab>('catalog');
  const [data, setData] = useState<VoiceCatalogResponse | null>(null);
  const [search, setSearch] = useState('');
  const [usageFilter, setUsageFilter] = useState<UsageFilter>('all');
  const [siteFilter, setSiteFilter] = useState<string>('');
  const [dirFilter, setDirFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<VoiceCatalogItem | null>(null);

  const load = useCallback(
    async (q = '') => {
      setLoading(true);
      try {
        setData(await api.voices(q));
        setPage(1);
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '음성 목록 조회 실패');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    load('');
  }, [load]);

  const siteOptions = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, string>();
    for (const it of data.items) {
      if (it.site_code != null) {
        map.set(String(it.site_code), it.site_name || `Site ${it.site_code}`);
      }
    }
    return Array.from(map.entries()).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [data]);

  const dirOptions = useMemo(() => {
    if (!data) return [];
    const set = new Set<string>();
    for (const it of data.items) {
      if (siteFilter && String(it.site_code ?? '') !== siteFilter) continue;
      if (it.record_dir) set.add(it.record_dir);
    }
    return Array.from(set).sort();
  }, [data, siteFilter]);

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.items.filter((i) => {
      if (usageFilter === 'used' && i.usage_count === 0) return false;
      if (usageFilter === 'unused' && i.usage_count > 0) return false;
      if (siteFilter && String(i.site_code ?? '') !== siteFilter) return false;
      if (dirFilter && i.record_dir !== dirFilter) return false;
      return true;
    });
  }, [data, usageFilter, siteFilter, dirFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div className="studio-subheader-title">
          <span style={{ fontWeight: 800, fontSize: 15 }}>음성 · 역추적</span>
          {subTab === 'catalog' && data && (
            <span className="pill pill-chip mono">
              {filtered.length.toLocaleString()} / {data.total.toLocaleString()}건
            </span>
          )}
        </div>

        <SegmentedTabs
          value={subTab}
          onChange={setSubTab}
          items={[
            {
              value: 'catalog',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Volume2 size={12} /> 음성 카탈로그
                </span>
              ),
            },
            {
              value: 'tts',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Mic size={12} /> 구글 TTS 테스트
                </span>
              ),
            },
          ]}
        />

        {subTab === 'catalog' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SegmentedTabs
              value={usageFilter}
              onChange={(v) => {
                setUsageFilter(v);
                setPage(1);
              }}
              items={[
                { value: 'all', label: '전체' },
                { value: 'used', label: '사용 중' },
                { value: 'unused', label: '미사용' },
              ]}
            />
            <button type="button" className="studio-btn is-sm" onClick={() => load(search)} disabled={loading}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              새로고침
            </button>
          </div>
        ) : (
          <span className="pill pill-muted" style={{ fontSize: 11 }}>
            로컬 8kHz .vce 테스트 (운영 서버 미반영)
          </span>
        )}
      </header>

      {subTab === 'tts' ? (
        <TtsStudioPanel />
      ) : (
        <>
      <div className="studio-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {siteOptions.length > 0 && (
            <select
              className="studio-select"
              style={{ maxWidth: 185 }}
              value={siteFilter}
              onChange={(e) => {
                setSiteFilter(e.target.value);
                setDirFilter('');
                setPage(1);
              }}
            >
              <option value="">전체 사이트 ({siteOptions.length})</option>
              {siteOptions.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {dirOptions.length > 0 && (
            <select
              className="studio-select mono"
              style={{ maxWidth: 195 }}
              value={dirFilter}
              onChange={(e) => {
                setDirFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">전체 폴더 ({dirOptions.length})</option>
              {dirOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            load(search);
          }}
          style={{ display: 'flex', gap: 6, flex: '1 1 240px', maxWidth: 380, justifyContent: 'flex-end' }}
        >
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
            <input
              type="text"
              className="studio-input"
              style={{ width: '100%', paddingLeft: 28 }}
              placeholder="파일명 · 멘트 원고 · @코드"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button type="submit" className="studio-btn is-primary" disabled={loading}>
            검색
          </button>
        </form>
      </div>

      <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="studio-table-wrap" style={{ flex: 1 }}>
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 64 }}>재생</th>
                <th style={{ width: 130 }}>사이트</th>
                <th style={{ width: 76 }}>코드</th>
                <th style={{ width: 250 }}>음성 파일 (.vce)</th>
                <th>멘트 원고 (RECORD_FILE_DESC)</th>
                <th style={{ width: 106 }}>역추적</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                    {loading ? '조회 중...' : '표시할 음성 파일 없음'}
                  </td>
                </tr>
              ) : (
                pageItems.map((item, idx) => {
                  const isPlaying = activeAudioPath === item.file_path;
                  return (
                    <tr
                      key={`${item.site_code ?? 'x'}-${item.record_file_code ?? idx}-${item.file_path}`}
                      style={isPlaying ? { background: 'var(--chip-bg)' } : undefined}
                    >
                      <td>
                        <button
                          type="button"
                          className={`studio-btn is-sm ${isPlaying ? 'is-primary' : ''}`}
                          onClick={() => onPlayVoice(item.file_path, item.script_text, item.record_file_code)}
                        >
                          {isPlaying ? <Volume2 size={12} /> : <Play size={11} fill="currentColor" />}
                        </button>
                      </td>
                      <td style={{ fontSize: 11.5, color: 'var(--muted)', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.site_name || (item.site_code != null ? `#${item.site_code}` : '-')}
                      </td>
                      <td className="mono">{item.record_file_code != null ? `@${item.record_file_code}` : '-'}</td>
                      <td>
                        <div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                          {item.file_name}
                        </div>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                          {item.record_dir}
                        </div>
                      </td>
                      <td style={{ lineHeight: 1.45, fontSize: 12.5 }}>
                        {item.script_text || <span style={{ color: 'var(--muted)' }}>-</span>}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`pill mono ${item.usage_count > 0 ? 'pill-chip' : 'pill-muted'}`}
                          style={{ cursor: item.usage_count > 0 ? 'pointer' : 'default' }}
                          disabled={item.usage_count === 0}
                          onClick={() => setSelectedVoice(item)}
                        >
                          {item.usage_count}건
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Compact Pagination Bar */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} / {filtered.length.toLocaleString()}건
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="studio-btn is-sm"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={13} />
                이전
              </button>
              <span className="mono" style={{ fontSize: 12, fontWeight: 700, padding: '0 6px' }}>
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                className="studio-btn is-sm"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                다음
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Reverse Usage Modal */}
      {selectedVoice && (
        <div className="modal-backdrop" onClick={() => setSelectedVoice(null)}>
          <div className="modal-card is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <Volume2 size={16} style={{ color: 'var(--primary)' }} />
                사용 시나리오 역추적 · <span className="mono">{selectedVoice.file_path}</span> ({selectedVoice.usage_count}건)
              </div>
              <button type="button" className="studio-btn is-icon" onClick={() => setSelectedVoice(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              {selectedVoice.script_text && (
                <div className="studio-card" style={{ padding: '10px 12px', marginBottom: 12, background: 'var(--surface-alt)', lineHeight: 1.5 }}>
                  {selectedVoice.script_text}
                </div>
              )}
              <div className="studio-table-wrap">
                <table className="studio-table">
                  <thead>
                    <tr>
                      <th>시나리오</th>
                      <th>노드</th>
                      <th>필드</th>
                      <th>메모</th>
                      <th style={{ width: 92 }}>이동</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedVoice.usages.map((u, idx) => (
                      <tr key={idx}>
                        <td className="mono" style={{ fontWeight: 700 }}>
                          {u.file_name}
                        </td>
                        <td className="mono">
                          [{u.node_key}] {u.node_label}
                          {u.is_orphan && (
                            <span className="pill pill-muted" style={{ marginLeft: 5, fontSize: 10 }}>
                              고아
                            </span>
                          )}
                        </td>
                        <td className="mono">{u.source_field}</td>
                        <td>{u.node_memo || '-'}</td>
                        <td>
                          <button
                            type="button"
                            className="studio-btn is-sm is-primary"
                            onClick={() => {
                              setSelectedVoice(null);
                              onOpenScenarioNode(u.site_code, u.scenario_code, u.node_key);
                            }}
                          >
                            <ExternalLink size={12} />
                            열기
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="studio-btn"
                onClick={() => onPlayVoice(selectedVoice.file_path, selectedVoice.script_text, selectedVoice.record_file_code)}
              >
                <Play size={13} fill="currentColor" />
                음성 재생
              </button>
              <button type="button" className="studio-btn is-primary" onClick={() => setSelectedVoice(null)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
