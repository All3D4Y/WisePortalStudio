import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Play, RefreshCw, Search, Volume2, X } from 'lucide-react';
import { api } from '../api/client';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { useToast } from '../components/Toast';
import { VoiceCatalogItem, VoiceCatalogResponse } from '../types/studio';

interface VoicesPageProps {
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onOpenScenarioNode: (siteCode: number, scenarioCode: number, nodeKey: string) => void;
}

type UsageFilter = 'all' | 'used' | 'unused';

export const VoicesPage: React.FC<VoicesPageProps> = ({ onPlayVoice, onOpenScenarioNode }) => {
  const toast = useToast();
  const [data, setData] = useState<VoiceCatalogResponse | null>(null);
  const [search, setSearch] = useState('');
  const [usageFilter, setUsageFilter] = useState<UsageFilter>('all');
  const [loading, setLoading] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<VoiceCatalogItem | null>(null);

  const load = useCallback(
    async (q = '') => {
      setLoading(true);
      try {
        setData(await api.voices(q));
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

  const filtered = useMemo(() => {
    if (!data) return [];
    if (usageFilter === 'used') return data.items.filter((i) => i.usage_count > 0);
    if (usageFilter === 'unused') return data.items.filter((i) => i.usage_count === 0);
    return data.items;
  }, [data, usageFilter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header className="studio-subheader">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>음성 카탈로그 · 역추적</span>
          {data && (
            <span className="pill pill-chip mono">
              {filtered.length} / {data.total}건 ({data.source_mode === 'oracle+ds' ? 'Oracle 1,493+' : 'DS 스캔 추출'})
            </span>
          )}
        </div>

        <SegmentedTabs
          value={usageFilter}
          onChange={setUsageFilter}
          items={[
            { value: 'all', label: '전체' },
            { value: 'used', label: '사용 중' },
            { value: 'unused', label: '미사용' },
          ]}
        />

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              load(search);
            }}
            style={{ display: 'flex', gap: 6 }}
          >
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--muted)' }} />
              <input
                type="text"
                className="studio-input"
                style={{ width: 250, paddingLeft: 28 }}
                placeholder="파일명 · 멘트 원고 · @코드 검색"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="studio-btn is-primary" disabled={loading}>
              검색
            </button>
          </form>
          <button type="button" className="studio-btn is-icon" onClick={() => load(search)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <div className="studio-scroll">
        <div className="studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 68 }}>재생</th>
                <th style={{ width: 84 }}>코드</th>
                <th>음성 파일 경로 (.vce)</th>
                <th>멘트 원고 (RECORD_FILE_DESC)</th>
                <th style={{ width: 110 }}>사용처</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                    {loading ? '조회 중...' : '표시할 음성 파일이 없습니다.'}
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.file_path}>
                    <td>
                      <button
                        type="button"
                        className="studio-btn is-sm is-primary"
                        onClick={() => onPlayVoice(item.file_path, item.script_text, item.record_file_code)}
                      >
                        <Play size={11} fill="currentColor" />
                      </button>
                    </td>
                    <td className="mono">{item.record_file_code != null ? `@${item.record_file_code}` : '-'}</td>
                    <td>
                      <div className="mono" style={{ fontWeight: 600 }}>
                        {item.file_name}
                      </div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {item.record_dir}
                      </div>
                    </td>
                    <td style={{ maxWidth: 440, lineHeight: 1.45 }}>
                      {item.script_text ? (
                        item.script_text
                      ) : (
                        <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>Oracle 연동 후 원고 표시</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`pill mono ${item.usage_count > 0 ? 'pill-chip' : 'pill-muted'}`}
                        style={{ cursor: item.usage_count > 0 ? 'pointer' : 'default' }}
                        disabled={item.usage_count === 0}
                        onClick={() => setSelectedVoice(item)}
                      >
                        {item.usage_count}건 역추적
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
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
                <div className="studio-card" style={{ padding: '10px 12px', marginBottom: 12, background: 'var(--surface-alt)' }}>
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
    </div>
  );
};
