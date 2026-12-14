import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderPlus, Mic, Pencil, Play, RefreshCw, Search, UploadCloud, Volume2 } from 'lucide-react';
import { api } from '../api/client';
import { VoiceSyncModal } from '../components/deploy/VoiceSyncModal';
import { SegmentedTabs } from '../components/SegmentedTabs';
import { TablePagination } from '../components/TablePagination';
import { useToast } from '../components/Toast';
import { TtsStudioPanel } from '../components/voices/TtsStudioPanel';
import { VoiceDetailModal } from '../components/voices/VoiceDetailModal';
import { VoiceFolderModal } from '../components/voices/VoiceFolderModal';
import { useAuth } from '../context/AuthContext';
import { VoiceCatalogItem, VoiceCatalogResponse, VoiceFolderItem } from '../types/studio';

interface VoicesPageProps {
  isActive?: boolean;
  activeAudioPath?: string | null;
  onPlayVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onOpenScenarioNode: (siteCode: number, scenarioCode: number, nodeKey: string) => void;
}

type UsageFilter = 'all' | 'used' | 'unused';
type VoicesSubTab = 'catalog' | 'tts';

export const VoicesPage: React.FC<VoicesPageProps> = ({
  isActive = true,
  activeAudioPath,
  onPlayVoice,
  onOpenScenarioNode,
}) => {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';
  const [subTab, setSubTab] = useState<VoicesSubTab>('catalog');
  const [visitedTts, setVisitedTts] = useState(false);
  const [data, setData] = useState<VoiceCatalogResponse | null>(null);
  const [search, setSearch] = useState('');
  const [usageFilter, setUsageFilter] = useState<UsageFilter>('all');
  const [siteFilter, setSiteFilter] = useState<string>('');
  const [dirFilter, setDirFilter] = useState<string>('');
  const [pageSize, setPageSize] = useState<number>(50);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<VoiceCatalogItem | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const externalRefreshPendingRef = useRef(false);

  const load = useCallback(
    async (q = '', refresh = false) => {
      setLoading(true);
      try {
        setData(await api.voices(q, refresh));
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

  // Keep-Alive cross-tab sync when ScenarioDeployModal uploads voices
  useEffect(() => {
    const onVoicesChanged = (ev: Event) => {
      const src = (ev as CustomEvent<{ source?: string }>).detail?.source;
      if (src === 'voices') return;
      externalRefreshPendingRef.current = true;
      if (isActive) {
        externalRefreshPendingRef.current = false;
        load(search, false);
      }
    };
    window.addEventListener('wise-voices-changed', onVoicesChanged);
    return () => window.removeEventListener('wise-voices-changed', onVoicesChanged);
  }, [isActive, load, search]);

  useEffect(() => {
    if (isActive && externalRefreshPendingRef.current) {
      externalRefreshPendingRef.current = false;
      load(search, false);
    }
  }, [isActive, load, search]);

  const notifyVoicesChanged = () => {
    window.dispatchEvent(new CustomEvent('wise-voices-changed', { detail: { source: 'voices' } }));
  };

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

  const allFolders: VoiceFolderItem[] = useMemo(() => {
    if (!data) return [];
    if (data.folders && data.folders.length > 0) return data.folders;
    const map = new Map<string, VoiceFolderItem>();
    for (const it of data.items) {
      if (!it.record_dir) continue;
      const k = it.record_dir.toLowerCase();
      if (!map.has(k)) {
        map.set(k, {
          id: null,
          record_dir: it.record_dir,
          site_code: it.site_code,
          site_name: it.site_name || '',
          class_name: it.class_name || it.record_dir,
          description: '',
          is_local_folder: false,
          file_count: 0,
        });
      }
      map.get(k)!.file_count += 1;
    }
    return Array.from(map.values()).sort((a, b) => a.record_dir.localeCompare(b.record_dir));
  }, [data]);

  const dirOptions = useMemo(() => {
    if (!data) return [];
    return allFolders.filter((f) => {
      if (!siteFilter) return true;
      if (f.site_code == null) return f.is_local_folder;
      return String(f.site_code) === siteFilter;
    });
  }, [data, allFolders, siteFilter]);

  // Reset dirFilter automatically if the selected folder was deleted or filtered out
  useEffect(() => {
    if (data && dirFilter && !dirOptions.some((d) => d.record_dir === dirFilter)) {
      setDirFilter('');
      setPage(1);
    }
  }, [data, dirFilter, dirOptions]);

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

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pendingLocalVoiceCount = useMemo(() => {
    if (!data) return 0;
    if (typeof data.pending_change_count === 'number') {
      return data.pending_change_count;
    }
    const itemChanges = data.items.filter((i) => i.is_locally_modified || i.has_local_audio).length;
    const folderChanges = (data.folders || []).filter((f) => f.is_local_folder).length;
    return itemChanges + folderChanges;
  }, [data]);
  const pageItems = useMemo(
    () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filtered, safePage, pageSize]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <header
        className="studio-subheader"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
          alignItems: 'center',
        }}
      >
        <div className="studio-subheader-title" style={{ justifySelf: 'start' }}>
          <span style={{ fontWeight: 800, fontSize: 15.5, letterSpacing: '-0.02em' }}>멘트</span>
          {subTab === 'catalog' && data && (
            <span className="pill pill-chip mono">
              {filtered.length.toLocaleString()} / {data.total.toLocaleString()}건
            </span>
          )}
        </div>

        <div style={{ justifySelf: 'center' }}>
          <SegmentedTabs
            value={subTab}
            onChange={(next) => {
              if (next === 'tts') setVisitedTts(true);
              setSubTab(next);
            }}
            items={[
              {
                value: 'catalog',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Volume2 size={12} /> 음성
                  </span>
                ),
              },
              {
                value: 'tts',
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Mic size={12} /> TTS
                  </span>
                ),
              },
            ]}
          />
        </div>

        <div
          style={{
            justifySelf: 'end',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: 6,
            minWidth: 0,
          }}
        >
          {subTab === 'catalog' && (
            <>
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
              {canEdit && pendingLocalVoiceCount > 0 && (
                <button
                  type="button"
                  className="studio-btn is-sm is-primary"
                  onClick={() => setSyncModalOpen(true)}
                  title="로컬에서 생성·수정한 음성(.vce)과 폴더를 IVR 서버에 반영"
                >
                  <UploadCloud size={13} />
                  서버 반영 ({pendingLocalVoiceCount})
                </button>
              )}
              <button type="button" className="studio-btn is-sm" onClick={() => load(search, true)} disabled={loading}>
                <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                새로고침
              </button>
            </>
          )}
        </div>
      </header>

      {visitedTts && (
        <div
          style={{
            display: subTab === 'tts' ? 'flex' : 'none',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          <TtsStudioPanel isActive={isActive && subTab === 'tts'} />
        </div>
      )}

      <div
        style={{
          display: subTab === 'catalog' ? 'flex' : 'none',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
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
          <select
            className="studio-select mono"
            style={{ maxWidth: 215 }}
            value={dirFilter}
            onChange={(e) => {
              setDirFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">전체 폴더 ({dirOptions.length})</option>
            {dirOptions.map((d) => (
              <option key={d.record_dir} value={d.record_dir}>
                {d.record_dir}
                {d.is_local_folder ? ` (${d.file_count}건 · 새 폴더)` : ''}
              </option>
            ))}
          </select>
          {canEdit && (
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={() => setFolderModalOpen(true)}
              title="새 음성 폴더 생성 또는 로컬 폴더 관리"
            >
              <FolderPlus size={13} />
              새 폴더
            </button>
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
        <div ref={tableWrapRef} className="studio-table-wrap" style={{ flex: 1 }}>
          <table className="studio-table">
            <thead>
              <tr>
                <th style={{ width: 64 }}>재생</th>
                <th style={{ width: 130 }}>사이트</th>
                <th style={{ width: 76 }}>코드</th>
                <th style={{ width: 250 }}>음성 파일</th>
                <th>멘트 원고</th>
                <th style={{ width: 106 }}>역추적</th>
                <th style={{ width: 68 }}>관리</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                    {loading ? '조회 중...' : '표시할 음성 파일 없음'}
                  </td>
                </tr>
              ) : (
                pageItems.map((item, idx) => {
                  const isPlaying = activeAudioPath === item.file_path;
                  return (
                    <tr
                      key={`${item.site_code ?? 'x'}-${item.record_file_code ?? idx}-${item.file_path}`}
                      style={{
                        ...(isPlaying ? { background: 'var(--chip-bg)' } : {}),
                        cursor: 'pointer',
                      }}
                      onClick={() => setSelectedVoice(item)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                          <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                            {item.file_name}
                          </span>
                          {item.is_locally_modified && (
                            <span className="pill pill-info" style={{ fontSize: 9.5, padding: '0 5px' }}>
                              수정됨
                            </span>
                          )}
                          {item.has_local_audio && (
                            <span className="pill pill-ok" style={{ fontSize: 9.5, padding: '0 5px' }}>
                              음원교체
                            </span>
                          )}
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
                          style={{ cursor: 'pointer' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedVoice(item);
                          }}
                        >
                          {item.usage_count}건
                        </button>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="studio-btn is-sm is-icon"
                          title="세부정보 조회 · 수정 · 삭제"
                          onClick={() => setSelectedVoice(item)}
                        >
                          <Pencil size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <TablePagination
          totalItems={filtered.length}
          page={safePage}
          pageSize={pageSize}
          onPageChange={(nextPage) => {
            setPage(nextPage);
            if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
          }}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
            if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0;
          }}
        />
      </div>

      {/* Voice Detail + Edit + Delete Modal */}
      {selectedVoice && (
        <VoiceDetailModal
          voice={selectedVoice}
          folders={allFolders}
          onClose={() => setSelectedVoice(null)}
          onSavedOrDeleted={async () => {
            await load(search);
            notifyVoicesChanged();
          }}
          onPlayVoice={onPlayVoice}
          onOpenScenarioNode={onOpenScenarioNode}
        />
      )}

      {/* Create / Manage Local Voice Folders Modal */}
      {folderModalOpen && (
        <VoiceFolderModal
          siteOptions={siteOptions}
          defaultSiteCode={siteFilter}
          folders={allFolders}
          onClose={() => setFolderModalOpen(false)}
          onChanged={async (createdDir) => {
            await load(search);
            notifyVoicesChanged();
            if (createdDir) {
              setDirFilter(createdDir);
              setPage(1);
            }
          }}
        />
      )}

      <VoiceSyncModal
        open={syncModalOpen}
        onClose={() => setSyncModalOpen(false)}
        onSynced={async () => {
          await load(search, true);
          notifyVoicesChanged();
        }}
      />
      </div>
    </div>
  );
};
