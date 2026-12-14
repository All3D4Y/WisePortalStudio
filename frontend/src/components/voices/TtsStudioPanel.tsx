import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Download,
  KeyRound,
  ListMusic,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, buildTtsAudioUrl, downloadAuthenticatedFile, refreshAccessToken } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import {
  TtsClipDto,
  TtsStatusDto,
  TtsSynthesizeResponse,
  TtsVoiceItemDto,
} from '../../types/studio';
import { useToast } from '../Toast';
import { TtsParamSlider } from './TtsParamSlider';

const SAMPLE_PROMPTS: Array<{ label: string; text: string }> = [
  {
    label: '운영시간 안내',
    text: '안녕하세요. 고객센터입니다. 평일 오전 9시부터 오후 6시까지 상담이 가능하며, 주말과 공휴일은 휴무입니다.',
  },
  {
    label: '점심시간 안내',
    text: '지금은 점심시간입니다. 오후 1시 이후 다시 연락해 주시면 친절히 안내해 드리겠습니다.',
  },
  {
    label: '상담사 연결',
    text: '상담사 연결을 선택하셨습니다. 통화 내용은 서비스 품질 향상을 위해 녹음됩니다. 잠시만 기다려 주세요.',
  },
  {
    label: 'SSML 쉼표 예시',
    text: '<speak>안녕하세요. <break time="300ms"/> 고객센터입니다. <break time="400ms"/> 상담사 연결은 <say-as interpret-as="digits">0</say-as>번을 눌러주세요.</speak>',
  },
];

const TIER_GROUP_ORDER = [
  { tier: 'standard', label: 'Standard (기본 · 무료 4M)' },
  { tier: 'neural2', label: 'Neural2 (IVR 추천 · 무료 1M)' },
  { tier: 'wavenet', label: 'WaveNet (가성비 · 무료 1M)' },
  { tier: 'chirp3_hd', label: 'Chirp 3: HD (최신 자연음성 · 무료 1M)' },
];

interface ActivePlayerTrack {
  cacheKey: string;
  title: string;
  voiceName: string;
  durationSec: number;
  vceBytesLen: number;
  sourceKind: 'result' | 'clip';
  clipId?: number;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) {
    return `${Number((n / 1_000_000).toFixed(1))}M`;
  }
  if (n >= 1_000) {
    return `${Number((n / 1_000).toFixed(1))}K`;
  }
  return String(n);
}

function formatPurePct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0%';
  if (pct < 1) return `${Number(pct.toFixed(2))}%`;
  return `${Number(pct.toFixed(1))}%`;
}

function formatAudioTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface TtsStudioPanelProps {
  isActive?: boolean;
}

export const TtsStudioPanel: React.FC<TtsStudioPanelProps> = ({ isActive = true }) => {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const canEdit = user?.role === 'ADMIN' || user?.role === 'EDITOR';

  const [status, setStatus] = useState<TtsStatusDto | null>(null);
  const [voices, setVoices] = useState<TtsVoiceItemDto[]>([]);
  const [clips, setClips] = useState<TtsClipDto[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  // Progressive Disclosure toggles
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [keyEditorOpen, setKeyEditorOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [ssmlToolsOpen, setSsmlToolsOpen] = useState(false);
  const [audioOptionsOpen, setAudioOptionsOpen] = useState(false);
  const [saveClipFormOpen, setSaveClipFormOpen] = useState(false);
  const [clipsMenuOpen, setClipsMenuOpen] = useState(false);

  // API key form (ADMIN)
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [loadingVoices, setLoadingVoices] = useState(false);

  // Synthesis controls (Default: ko-KR-Standard-A)
  const [scriptText, setScriptText] = useState(SAMPLE_PROMPTS[0].text);
  const [voiceName, setVoiceName] = useState('ko-KR-Standard-A');
  const [speakingRate, setSpeakingRate] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [telephonyOpt, setTelephonyOpt] = useState(true);
  const [synthesizing, setSynthesizing] = useState(false);

  // Latest synthesis result & unified docked player state
  const [result, setResult] = useState<TtsSynthesizeResponse | null>(null);
  const [synthesizedText, setSynthesizedText] = useState<string>('');
  const [activeTrack, setActiveTrack] = useState<ActivePlayerTrack | null>(null);
  const [previewFmt, setPreviewFmt] = useState<'ivr' | 'orig'>('ivr');
  const [clipTitle, setClipTitle] = useState('');
  const [savingClip, setSavingClip] = useState(false);

  // Unified single-play audio element ref & custom wide player state
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAutoPlayUrlRef = useRef<string | null>(null);
  const audioRetriedAuthRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const clipsDropupRef = useRef<HTMLDivElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const playTrackExplicitly = useCallback((url: string) => {
    window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'tts' } }));
    audioRetriedAuthRef.current = false;
    const el = previewAudioRef.current;
    if (!el) {
      pendingAutoPlayUrlRef.current = url;
      return;
    }
    pendingAutoPlayUrlRef.current = null;
    el.pause();
    el.src = url;
    el.currentTime = 0;
    setCurrentTime(0);
    setDuration(0);
    el.load();
    el.play().catch(() => {
      setIsPlaying(false);
    });
  }, []);

  // Pause hidden TTS audio when navigating away from TTS tab or when another player starts
  useEffect(() => {
    if (!isActive && previewAudioRef.current && !previewAudioRef.current.paused) {
      previewAudioRef.current.pause();
    }
  }, [isActive]);

  useEffect(() => {
    const onStopOthers = (ev: Event) => {
      const except = (ev as CustomEvent<{ except?: string }>).detail?.except;
      if (except === 'tts') return;
      if (previewAudioRef.current && !previewAudioRef.current.paused) {
        previewAudioRef.current.pause();
      }
    };
    window.addEventListener('wise-audio-stop', onStopOthers);
    return () => window.removeEventListener('wise-audio-stop', onStopOthers);
  }, []);

  const handleDownloadTts = useCallback(
    async (cacheKey: string, fmt: 'vce' | 'ivr', fallbackName: string) => {
      try {
        await downloadAuthenticatedFile(
          `/api/tts/audio/${encodeURIComponent(cacheKey)}?fmt=${fmt}&download=true`,
          fallbackName
        );
      } catch (err) {
        toast.push('err', err instanceof Error ? err.message : '음성 파일 다운로드 실패');
      }
    },
    [toast]
  );

  const handlePreviewAudioError = useCallback(async () => {
    const el = previewAudioRef.current;
    if (!activeTrack || !el) return;
    if (!audioRetriedAuthRef.current) {
      audioRetriedAuthRef.current = true;
      const refreshed = await refreshAccessToken();
      if (refreshed && previewAudioRef.current) {
        previewAudioRef.current.src = buildTtsAudioUrl(
          activeTrack.cacheKey,
          previewFmt,
          false,
          String(Date.now())
        );
        previewAudioRef.current.load();
        previewAudioRef.current.play().catch(() => setIsPlaying(false));
        return;
      }
    }
    setIsPlaying(false);
    toast.push('err', 'TTS 음성 스트림 재생에 실패했습니다. (캐시 만료 또는 인증 확인)');
  }, [activeTrack, previewFmt, toast]);

  const handleTogglePlayPause = () => {
    const el = previewAudioRef.current;
    if (!el || !activeTrack) return;
    if (el.paused) {
      window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'tts' } }));
      if (el.ended || (duration > 0 && el.currentTime >= duration - 0.05)) {
        el.currentTime = 0;
        setCurrentTime(0);
      }
      el.play().catch(() => setIsPlaying(false));
    } else {
      el.pause();
    }
  };

  const handleRestartTrack = () => {
    const el = previewAudioRef.current;
    if (!el || !activeTrack) return;
    window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'tts' } }));
    el.currentTime = 0;
    setCurrentTime(0);
    el.play().catch(() => setIsPlaying(false));
  };

  const handleSeekTrack = (nextTime: number) => {
    const el = previewAudioRef.current;
    setCurrentTime(nextTime);
    if (el) el.currentTime = nextTime;
  };

  const handleToggleMute = () => {
    const el = previewAudioRef.current;
    const next = !isMuted;
    setIsMuted(next);
    if (el) el.muted = next;
  };

  useEffect(() => {
    const pendingUrl = pendingAutoPlayUrlRef.current;
    if (pendingUrl && previewAudioRef.current) {
      playTrackExplicitly(pendingUrl);
    }
  }, [activeTrack, previewFmt, playTrackExplicitly]);

  // Close drop-up clips menu on outside click or Escape
  useEffect(() => {
    if (!clipsMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (clipsDropupRef.current && !clipsDropupRef.current.contains(e.target as Node)) {
        setClipsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setClipsMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [clipsMenuOpen]);

  const loadAll = useCallback(async () => {
    setLoadingInit(true);
    try {
      const [st, vc, cl] = await Promise.all([api.ttsStatus(), api.ttsVoices(false), api.ttsClips()]);
      setStatus(st);
      setVoices(vc.items || []);
      setClips(cl.items || []);
      if (st.defaults?.default_voice) setVoiceName(st.defaults.default_voice);
      if (Number.isFinite(st.defaults?.default_rate)) setSpeakingRate(st.defaults.default_rate);
      if (Number.isFinite(st.defaults?.default_pitch)) setPitch(st.defaults.default_pitch);
      if (typeof st.defaults?.default_telephony === 'boolean') setTelephonyOpt(st.defaults.default_telephony);
      if (!st.ready) {
        setSettingsDrawerOpen(true);
        setKeyEditorOpen(true);
      }
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'TTS 상태 조회 실패');
    } finally {
      setLoadingInit(false);
    }
  }, [toast]);

  useEffect(() => {
    loadAll();
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.src = '';
      }
    };
  }, [loadAll]);

  const selectedVoiceMeta = useMemo(
    () => voices.find((v) => v.name === voiceName) || null,
    [voices, voiceName]
  );

  const groupedVoices = useMemo(() => {
    return TIER_GROUP_ORDER.map((grp) => ({
      ...grp,
      items: voices.filter((v) => v.tier === grp.tier),
    })).filter((grp) => grp.items.length > 0);
  }, [voices]);

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = apiKeyInput.trim();
    if (!cleaned) {
      toast.push('warn', 'Google Cloud TTS API 키를 입력하세요.');
      return;
    }
    setSavingKey(true);
    try {
      const nextStatus = await api.updateTtsConfig({ api_key: cleaned });
      setStatus(nextStatus);
      setApiKeyInput('');
      setKeyEditorOpen(false);
      setSettingsDrawerOpen(false);
      const vc = await api.ttsVoices(true);
      setVoices(vc.items || []);
      toast.push(
        'ok',
        `Google Cloud TTS 연결 완료 · 한국어 음성 ${nextStatus.verified_voice_count ?? vc.total}종 확인`
      );
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'API 키 검증 실패');
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearKey = async () => {
    if (!window.confirm('저장된 Google TTS API 키를 삭제할까요?')) return;
    setSavingKey(true);
    try {
      const nextStatus = await api.updateTtsConfig({ clear_key: true });
      setStatus(nextStatus);
      setKeyEditorOpen(true);
      setSettingsDrawerOpen(true);
      toast.push('ok', '저장된 API 키를 삭제했습니다.');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'API 키 삭제 실패');
    } finally {
      setSavingKey(false);
    }
  };

  const handleRefreshVoices = async () => {
    setLoadingVoices(true);
    try {
      const vc = await api.ttsVoices(true);
      setVoices(vc.items || []);
      toast.push('ok', `한국어 음성 목록 갱신 완료 (${vc.total}종)`);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '음성 목록 조회 실패');
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleSynthesize = async () => {
    if (!canEdit) {
      toast.push('warn', '조회 전용 계정은 TTS 음성을 생성할 수 없습니다.');
      return;
    }
    const cleaned = scriptText.trim();
    if (!cleaned) {
      toast.push('warn', '합성할 멘트 내용을 입력하세요.');
      return;
    }
    setSynthesizing(true);
    try {
      const res = await api.synthesizeTts({
        text: cleaned,
        voice_name: voiceName,
        speaking_rate: speakingRate,
        pitch: selectedVoiceMeta?.supports_pitch === false ? 0 : pitch,
        telephony_opt: selectedVoiceMeta?.supports_telephony === false ? false : telephonyOpt,
      });
      const url = buildTtsAudioUrl(res.cache_key, 'ivr');
      setResult(res);
      setSynthesizedText(cleaned);
      setPreviewFmt('ivr');
      setSaveClipFormOpen(false);
      setActiveTrack({
        cacheKey: res.cache_key,
        title: res.voice_name,
        voiceName: res.voice_name,
        durationSec: res.duration_sec,
        vceBytesLen: res.vce_bytes_len,
        sourceKind: 'result',
      });
      playTrackExplicitly(url);
      setStatus((prev) => (prev ? { ...prev, usage: res.usage } : prev));
      toast.push(
        'ok',
        res.from_cache
          ? `캐시 적중 · 0자 과금 (${res.duration_sec}초, ${(res.vce_bytes_len / 1024).toFixed(1)}KB)`
          : `생성 완료 · ${res.char_count}자 (${res.duration_sec}초, ${(res.vce_bytes_len / 1024).toFixed(1)}KB)`
      );
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'TTS 음성 생성 실패');
    } finally {
      setSynthesizing(false);
    }
  };

  const handleInsertSsmlSnippet = (snippet: string) => {
    const cur = scriptText.trim();
    const isSsml = cur.toLowerCase().startsWith('<speak');
    if (isSsml) {
      const idx = cur.toLowerCase().lastIndexOf('</speak>');
      if (idx >= 0) {
        setScriptText(`${cur.slice(0, idx)} ${snippet}${cur.slice(idx)}`);
        return;
      }
      setScriptText(`${cur} ${snippet}`);
      return;
    }
    setScriptText(`<speak>${cur ? `${cur} ` : ''}${snippet}</speak>`);
    textareaRef.current?.focus();
  };

  const handleSaveClip = async () => {
    if (!result || !canEdit) return;
    setSavingClip(true);
    try {
      const matchedScript = (synthesizedText || scriptText).trim();
      const saved = await api.saveTtsClip({
        title:
          clipTitle.trim() ||
          `${result.voice_name.replace('ko-KR-', '')} · ${matchedScript.replace(/<[^>]+>/g, '').slice(0, 22)}`,
        script_text: matchedScript,
        voice_name: result.voice_name,
        speaking_rate: result.speaking_rate,
        pitch: result.pitch,
        telephony_opt: result.telephony_opt,
        cache_key: result.cache_key,
        duration_sec: result.duration_sec,
        vce_bytes_len: result.vce_bytes_len,
      });
      setClips((prev) => [saved, ...prev]);
      setClipTitle('');
      setSaveClipFormOpen(false);
      toast.push('ok', `비교 클립 "${saved.title}" 저장 완료 (7일 후 자동 삭제)`);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '클립 저장 실패');
    } finally {
      setSavingClip(false);
    }
  };

  const handlePlaySavedClip = (clip: TtsClipDto) => {
    setPreviewFmt('ivr');
    setActiveTrack({
      cacheKey: clip.cache_key,
      title: clip.title,
      voiceName: clip.voice_name,
      durationSec: clip.duration_sec,
      vceBytesLen: clip.vce_bytes_len,
      sourceKind: 'clip',
      clipId: clip.id,
    });
    playTrackExplicitly(buildTtsAudioUrl(clip.cache_key, 'ivr'));
  };

  const handleDeleteClip = async (clipId: number) => {
    try {
      await api.deleteTtsClip(clipId);
      setClips((prev) => prev.filter((c) => c.id !== clipId));
      if (activeTrack?.clipId === clipId) {
        if (previewAudioRef.current) {
          previewAudioRef.current.pause();
          previewAudioRef.current.src = '';
        }
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setActiveTrack(null);
      }
      toast.push('ok', '비교 클립 삭제 완료');
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '클립 삭제 실패');
    }
  };

  if (loadingInit) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
        Google Cloud TTS 상태 확인 중...
      </div>
    );
  }

  const usage = status?.usage;
  const isSsmlText = scriptText.trimStart().toLowerCase().startsWith('<speak');
  const pitchUnsupported = selectedVoiceMeta?.supports_pitch === false;
  const telUnsupported = selectedVoiceMeta?.supports_telephony === false;

  const pitchSummaryStr = (() => {
    const s = Number.isInteger(pitch * 10) ? pitch.toFixed(1) : pitch.toFixed(2);
    return pitch > 0 ? `+${s}` : s;
  })();
  const audioOptionSummary = [
    voiceName,
    `${speakingRate.toFixed(2)}x`,
    pitchUnsupported ? '피치 미지원' : `피치 ${pitchSummaryStr}`,
    telUnsupported ? 'EQ 미지원' : telephonyOpt ? '전화망 EQ' : 'EQ 꺼짐',
  ].join(' · ');

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Main Calm Workspace (Only Status Bar + Focal Synthesis Card) */}
      <div className="studio-scroll" style={{ flex: 1, minHeight: 0 }}>
        <div
          style={{
            maxWidth: 880,
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* 1. Slim Single-Line Status Strip */}
          <div
            className="studio-card"
            style={{
              padding: '9px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: status?.ready ? 'var(--ok-fg)' : 'var(--warn-fg)',
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: status?.ready ? 'var(--ok-fg)' : 'var(--warn-fg)',
                    }}
                  />
                  {status?.ready ? 'Google TTS 연결됨' : 'API 키 미설정'}
                </span>
                {usage && (
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    이번 달 {formatCompactCount(usage.total_billed_chars)} · ${usage.estimated_usd.toFixed(2)}
                    {usage.cached_hits > 0 ? ` · 캐시 ${usage.cached_hits}회` : ''}
                  </span>
                )}
              </div>

              <button
                type="button"
                className="studio-btn is-sm"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => setSettingsDrawerOpen((v) => !v)}
              >
                <KeyRound size={12} />
                설정 · 무료 한도
                {settingsDrawerOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </div>

            {/* Disclosed Drawer: API Key Config + 4-Tier Monthly Quota */}
            {settingsDrawerOpen && (
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {status?.ready ? (
                      <>
                        등록된 키: <span className="mono" style={{ color: 'var(--text)', fontWeight: 600 }}>{status.masked_key}</span> (
                        {status.key_source === 'db' ? '로컬 DB' : '.env'})
                      </>
                    ) : (
                      'Google Cloud TTS API 키를 등록하세요.'
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {status?.ready && (
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        disabled={loadingVoices}
                        onClick={handleRefreshVoices}
                      >
                        <RefreshCw size={11} className={loadingVoices ? 'animate-spin' : ''} />
                        목소리 목록 갱신
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        onClick={() => setKeyEditorOpen((v) => !v)}
                      >
                        {status?.ready ? 'API 키 변경' : 'API 키 입력'}
                      </button>
                    )}
                  </div>
                </div>

                {isAdmin && (keyEditorOpen || !status?.ready) && (
                  <form
                    onSubmit={handleSaveKey}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 9,
                      background: 'var(--surface-alt)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <input
                        type="password"
                        autoComplete="off"
                        className="studio-input mono"
                        style={{ flex: '1 1 260px', height: 32, fontSize: 12.5 }}
                        placeholder="Google Cloud TTS API 키 붙여넣기 (AIzaSy...)"
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                      />
                      <button type="submit" className="studio-btn is-sm is-primary" disabled={savingKey || !apiKeyInput.trim()}>
                        {savingKey ? '연결 확인 중...' : '연결 테스트 · 저장'}
                      </button>
                      {status?.ready && status.key_source === 'db' && (
                        <button
                          type="button"
                          className="studio-btn is-sm"
                          style={{ color: 'var(--err-fg)' }}
                          disabled={savingKey}
                          onClick={handleClearKey}
                        >
                          키 삭제
                        </button>
                      )}
                    </div>
                  </form>
                )}

                {usage && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                      gap: 8,
                    }}
                  >
                    {usage.tiers.map((t) => (
                      <div
                        key={t.tier}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: 'var(--surface-alt)',
                          border: '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 11.5, fontWeight: 700 }}>{t.label}</span>
                          <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                            ${t.price_per_1m_usd}/1M
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                          <span className="mono" style={{ fontSize: 12, fontWeight: 700 }}>
                            {formatCompactCount(t.used_chars)}/{formatCompactCount(t.free_chars)}
                          </span>
                          <span
                            className="mono"
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              color: t.usage_pct > 85 ? 'var(--warn-fg)' : 'var(--muted)',
                            }}
                          >
                            {formatPurePct(t.usage_pct)}
                          </span>
                        </div>
                        <div style={{ height: 4, borderRadius: 999, background: 'var(--border)', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${Math.min(100, t.usage_pct)}%`,
                              height: '100%',
                              background: t.usage_pct > 85 ? 'var(--warn-fg)' : 'var(--ok-fg)',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. Calm Focal Synthesis Card + Bottom Export / Clip Save Bar */}
          <div className="studio-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13.5 }}>
                <Mic size={15} style={{ color: 'var(--primary)' }} />
                IVR 멘트 합성
              </div>
              <button
                type="button"
                className="studio-btn is-sm"
                style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                onClick={() => setSamplesOpen((v) => !v)}
              >
                예시 멘트
                {samplesOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            </div>

            {samplesOpen && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {SAMPLE_PROMPTS.map((sp) => (
                  <button
                    key={sp.label}
                    type="button"
                    className="studio-btn is-sm"
                    style={{ height: 25, fontSize: 11 }}
                    onClick={() => {
                      setScriptText(sp.text);
                      setSamplesOpen(false);
                    }}
                  >
                    {sp.label}
                  </button>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                ref={textareaRef}
                className="studio-input"
                rows={4}
                style={{
                  width: '100%',
                  height: 'auto',
                  padding: '10px 12px',
                  lineHeight: 1.6,
                  resize: 'vertical',
                  fontSize: 13.5,
                }}
                value={scriptText}
                onChange={(e) => setScriptText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && status?.ready && !synthesizing) {
                    e.preventDefault();
                    handleSynthesize();
                  }
                }}
                placeholder="안내 멘트를 입력하세요."
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="studio-btn is-sm"
                    style={{ height: 23, padding: '0 7px', fontSize: 10.5 }}
                    onClick={() => setSsmlToolsOpen((v) => !v)}
                  >
                    <Code2 size={11} />
                    SSML 도구
                    {ssmlToolsOpen ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                  </button>
                  {ssmlToolsOpen && (
                    <>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 23, padding: '0 7px', fontSize: 10.5 }}
                        onClick={() => handleInsertSsmlSnippet('<break time="300ms"/>')}
                      >
                        + 0.3초 쉼
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 23, padding: '0 7px', fontSize: 10.5 }}
                        onClick={() => handleInsertSsmlSnippet('<break time="500ms"/>')}
                      >
                        + 0.5초 쉼
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        style={{ height: 23, padding: '0 7px', fontSize: 10.5 }}
                        onClick={() => handleInsertSsmlSnippet('<say-as interpret-as="digits">1588</say-as>')}
                      >
                        + 번호 또박또박
                      </button>
                    </>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {isSsmlText && (
                    <span className="pill pill-info" style={{ fontSize: 10, padding: '1px 6px' }}>
                      SSML
                    </span>
                  )}
                  <span
                    className="mono"
                    style={{
                      fontSize: 11,
                      color: scriptText.length > (status?.max_chars || 2000) ? 'var(--err-fg)' : 'var(--muted)',
                    }}
                  >
                    {scriptText.trim().length.toLocaleString()} / {(status?.max_chars || 2000).toLocaleString()}자
                  </span>
                </div>
              </div>
            </div>

            {/* Primary Generate Button */}
            <button
              type="button"
              className="studio-btn is-primary"
              style={{ width: '100%', height: 40, fontSize: 13.5, fontWeight: 700 }}
              disabled={!canEdit || !status?.ready || synthesizing || !scriptText.trim()}
              title={!canEdit ? '조회 전용 계정은 TTS 합성을 실행할 수 없습니다.' : undefined}
              onClick={handleSynthesize}
            >
              <Sparkles size={14} />
              {!canEdit ? '조회 전용 계정 (TTS 생성 불가)' : synthesizing ? '생성 중...' : '음성 생성 · 미리듣기'}
            </button>

            {/* Merged Collapsible Voice & Audio Options */}
            <div
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: 9,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <button
                type="button"
                onClick={() => setAudioOptionsOpen((v) => !v)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  color: 'var(--muted)',
                  fontSize: 11.5,
                  gap: 8,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <SlidersHorizontal size={12} style={{ flexShrink: 0 }} />
                  <strong style={{ color: 'var(--text)', fontWeight: 600, flexShrink: 0 }}>목소리 · 세부 음향 옵션</strong>
                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    · {audioOptionSummary}
                  </span>
                </span>
                {audioOptionsOpen ? <ChevronUp size={13} style={{ flexShrink: 0 }} /> : <ChevronDown size={13} style={{ flexShrink: 0 }} />}
              </button>

              {audioOptionsOpen && (
                <div
                  style={{
                    padding: '11px 12px',
                    borderRadius: 9,
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 11,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>
                      한국어 목소리 ({voices.length}종)
                    </label>
                    <select
                      className="studio-select mono"
                      style={{ width: '100%', height: 34, fontSize: 12 }}
                      value={voiceName}
                      onChange={(e) => setVoiceName(e.target.value)}
                    >
                      {groupedVoices.map((grp) => (
                        <optgroup key={grp.tier} label={grp.label}>
                          {grp.items.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.recommended ? '★ ' : ''}
                              {v.name} — {v.hint}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
                    <TtsParamSlider
                      label="말하기 속도"
                      ariaLabel="말하기 속도"
                      value={speakingRate}
                      min={0.5}
                      max={2.0}
                      step={0.01}
                      decimals={2}
                      maxDecimals={2}
                      suffix="x"
                      onChange={setSpeakingRate}
                    />

                    <TtsParamSlider
                      label={`음높이 (Pitch)${pitchUnsupported ? ' · 미지원' : ''}`}
                      ariaLabel="음높이 (Pitch)"
                      value={pitchUnsupported ? 0 : pitch}
                      min={-12}
                      max={12}
                      step={0.1}
                      decimals={1}
                      maxDecimals={2}
                      showPlus
                      disabled={pitchUnsupported}
                      onChange={setPitch}
                    />
                  </div>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 12,
                      cursor: telUnsupported ? 'not-allowed' : 'pointer',
                      opacity: telUnsupported ? 0.5 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      disabled={telUnsupported}
                      checked={telUnsupported ? false : telephonyOpt}
                      onChange={(e) => setTelephonyOpt(e.target.checked)}
                    />
                    <span>
                      <strong>전화망 최적화 (Telephony EQ)</strong>
                    </span>
                  </label>
                </div>
              )}
            </div>

            {/* Bottom Export & Save-Clip Action Strip inside the Synthesis Card */}
            {result && (
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${canEdit ? 3 : 2}, minmax(0, 1fr))`, gap: 8 }}>
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ height: 34, justifyContent: 'center', fontWeight: 600 }}
                    title="8kHz G.711 A-law .vce 다운로드"
                    onClick={() => handleDownloadTts(result.cache_key, 'vce', `tts_${result.cache_key.slice(0, 10)}.vce`)}
                  >
                    <Download size={13} />
                    .vce 다운로드
                  </button>
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ height: 34, justifyContent: 'center', fontWeight: 600 }}
                    title="8kHz PCM .wav 다운로드"
                    onClick={() => handleDownloadTts(result.cache_key, 'ivr', `tts_${result.cache_key.slice(0, 10)}.wav`)}
                  >
                    <Download size={13} />
                    .wav 다운로드
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      className={`studio-btn ${saveClipFormOpen ? 'is-primary' : ''}`}
                      style={{ height: 34, justifyContent: 'center', fontWeight: 600 }}
                      onClick={() => setSaveClipFormOpen((v) => !v)}
                    >
                      <BookmarkPlus size={13} />
                      비교 클립 저장
                    </button>
                  )}
                </div>

                {canEdit && saveClipFormOpen && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 9,
                      background: 'var(--surface-alt)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        autoFocus
                        className="studio-input"
                        style={{ flex: '1 1 220px', height: 30, fontSize: 12 }}
                        placeholder="클립 이름 (비우면 목소리·멘트 앞부분으로 자동 생성)"
                        value={clipTitle}
                        onChange={(e) => setClipTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !savingClip) handleSaveClip();
                          if (e.key === 'Escape') setSaveClipFormOpen(false);
                        }}
                      />
                      <button
                        type="button"
                        className="studio-btn is-sm is-primary"
                        disabled={savingClip}
                        onClick={handleSaveClip}
                      >
                        {savingClip ? '저장 중...' : '저장'}
                      </button>
                      <button
                        type="button"
                        className="studio-btn is-sm"
                        onClick={() => setSaveClipFormOpen(false)}
                      >
                        취소
                      </button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--muted)' }}>
                      <Clock size={11} />
                      비교 클립은 저장 후 <strong>7일 뒤 자동 삭제</strong>됩니다.
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Tall Bottom Media Player Dock + Big Centered Custom Track Slider + Right Drop-Up Clips Menu */}
      <div
        style={{
          flexShrink: 0,
          background: 'var(--header-bg)',
          borderTop: '1px solid var(--border)',
          padding: '12px 22px 14px',
          minHeight: 96,
          display: 'grid',
          gridTemplateColumns: 'minmax(160px, 225px) minmax(260px, 1fr) auto',
          alignItems: 'center',
          gap: 20,
          boxShadow: '0 -4px 18px rgba(15, 23, 42, 0.06)',
        }}
      >
        {/* Hidden unified audio engine (single-play controlled, never relies on DOM autoPlay) */}
        <audio
          ref={previewAudioRef}
          preload="auto"
          muted={isMuted}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
            else if (activeTrack?.durationSec) setDuration(activeTrack.durationSec);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => {
            window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'tts' } }));
            setIsPlaying(true);
          }}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onError={handlePreviewAudioError}
          style={{ display: 'none' }}
        />

        {/* Left: Active Track Meta + A/B Format Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: activeTrack ? 'var(--chip-bg)' : 'var(--surface-alt)',
              color: activeTrack ? 'var(--chip-fg)' : 'var(--muted)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Volume2 size={18} />
          </div>
          {activeTrack ? (
            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                className="mono"
                title={activeTrack.title}
                style={{
                  fontWeight: 700,
                  fontSize: 12.5,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeTrack.title}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  {(activeTrack.vceBytesLen / 1024).toFixed(1)}KB
                </span>
                <button
                  type="button"
                  className={`pill mono ${previewFmt === 'ivr' ? 'pill-chip' : 'pill-muted'}`}
                  style={{ fontSize: 10, padding: '1px 7px', cursor: 'pointer', border: 'none' }}
                  onClick={() => {
                    setPreviewFmt('ivr');
                    playTrackExplicitly(buildTtsAudioUrl(activeTrack.cacheKey, 'ivr'));
                  }}
                >
                  .vce
                </button>
                <button
                  type="button"
                  className={`pill mono ${previewFmt === 'orig' ? 'pill-chip' : 'pill-muted'}`}
                  style={{ fontSize: 10, padding: '1px 7px', cursor: 'pointer', border: 'none' }}
                  onClick={() => {
                    setPreviewFmt('orig');
                    playTrackExplicitly(buildTtsAudioUrl(activeTrack.cacheKey, 'orig'));
                  }}
                >
                  PCM
                </button>
              </div>
            </div>
          ) : (
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--muted)' }}>재생 대기 중</div>
            </div>
          )}
        </div>

        {/* Center: Prominent Tactile Controls + Wide Centered Track Slider */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 7,
            width: '100%',
            maxWidth: 640,
            margin: '0 auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              style={{ width: 30, height: 30, borderRadius: '50%' }}
              disabled={!activeTrack}
              onClick={handleRestartTrack}
              title="처음부터 다시 재생"
            >
              <RotateCcw size={13} />
            </button>
            <button
              type="button"
              className={`studio-btn is-icon ${activeTrack ? 'is-primary' : ''}`}
              style={{ width: 38, height: 38, borderRadius: '50%' }}
              disabled={!activeTrack}
              onClick={handleTogglePlayPause}
              title={isPlaying ? '일시정지' : '재생'}
              aria-label={isPlaying ? '일시정지' : '재생'}
            >
              {isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" style={{ marginLeft: 1 }} />}
            </button>
            <button
              type="button"
              className="studio-btn is-sm is-icon"
              style={{ width: 30, height: 30, borderRadius: '50%' }}
              disabled={!activeTrack}
              onClick={handleToggleMute}
              title={isMuted ? '음소거 해제' : '음소거'}
            >
              {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)', minWidth: 32, textAlign: 'right' }}>
              {formatAudioTime(currentTime)}
            </span>
            {(() => {
              const maxDur = duration > 0 ? duration : activeTrack?.durationSec || 1;
              const curVal = Math.min(currentTime, maxDur);
              const trackPct = maxDur > 0 ? Math.max(0, Math.min(100, (curVal / maxDur) * 100)) : 0;
              return (
                <input
                  type="range"
                  aria-label="오디오 트랙 슬라이더"
                  className="studio-range"
                  min={0}
                  max={maxDur}
                  step={0.05}
                  disabled={!activeTrack}
                  value={curVal}
                  onChange={(e) => handleSeekTrack(parseFloat(e.target.value))}
                  style={
                    {
                      flex: 1,
                      '--range-pct': `${trackPct}%`,
                    } as React.CSSProperties
                  }
                />
              );
            })()}
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)', minWidth: 32 }}>
              {formatAudioTime(duration > 0 ? duration : activeTrack?.durationSec || 0)}
            </span>
          </div>
        </div>

        {/* Right: Upward Drop-Up Comparison Clips Dropdown */}
        <div ref={clipsDropupRef} style={{ position: 'relative', display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className={`studio-btn ${clipsMenuOpen ? 'is-primary' : ''}`}
            style={{ height: 36, padding: '0 12px', fontSize: 12, fontWeight: 700, gap: 6 }}
            onClick={() => setClipsMenuOpen((v) => !v)}
          >
            <ListMusic size={14} />
            비교 클립 ({clips.length})
            {clipsMenuOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>

          {clipsMenuOpen && (
            <div
              className="studio-card"
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 12px)',
                right: 0,
                width: 375,
                maxWidth: 'calc(100vw - 36px)',
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                boxShadow: 'var(--shadow-card)',
                zIndex: 80,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 12.5 }}>저장된 비교 클립 ({clips.length})</span>
                <span
                  className="pill pill-muted"
                  style={{ fontSize: 10, padding: '1px 7px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <Clock size={10} />
                  7일 후 자동 삭제
                </span>
              </div>

              {clips.length === 0 ? (
                <div style={{ padding: '18px 8px', textAlign: 'center', fontSize: 11.5, color: 'var(--muted)' }}>
                  저장된 비교 클립이 없습니다.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 300, overflowY: 'auto' }}>
                  {clips.map((c) => {
                    const isPlaying = activeTrack?.clipId === c.id;
                    const rem = c.days_remaining;
                    return (
                      <div
                        key={c.id}
                        style={{
                          padding: '7px 9px',
                          borderRadius: 9,
                          background: isPlaying ? 'var(--chip-bg)' : 'var(--surface-alt)',
                          border: `1px solid ${isPlaying ? 'var(--primary)' : 'var(--border)'}`,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          className={`studio-btn is-sm is-icon ${isPlaying ? 'is-primary' : ''}`}
                          style={{ width: 28, height: 28, flexShrink: 0 }}
                          onClick={() => handlePlaySavedClip(c)}
                          title="하단 플레이어에서 재생"
                        >
                          {isPlaying ? <Volume2 size={12} /> : <Play size={11} fill="currentColor" />}
                        </button>
                        <div
                          style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                          title="클릭하여 편집기에 멘트·목소리 설정 불러오기"
                          onClick={() => {
                            setScriptText(c.script_text);
                            setVoiceName(c.voice_name);
                            setSpeakingRate(c.speaking_rate);
                            setPitch(c.pitch);
                            setTelephonyOpt(c.telephony_opt);
                            handlePlaySavedClip(c);
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {c.title}
                            </span>
                            {typeof rem === 'number' && (
                              <span
                                className="mono"
                                style={{
                                  fontSize: 9.5,
                                  color: rem <= 1 ? 'var(--warn-fg)' : 'var(--muted)',
                                  flexShrink: 0,
                                }}
                              >
                                {rem === 0 ? '오늘 만료' : `D-${rem}`}
                              </span>
                            )}
                          </div>
                          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                            {c.voice_name} · {c.speaking_rate.toFixed(2)}x · {c.duration_sec}초
                          </div>
                        </div>
                        <button
                          type="button"
                          className="studio-btn is-sm is-icon"
                          style={{ width: 26, height: 26 }}
                          title=".vce 다운로드"
                          onClick={() => handleDownloadTts(c.cache_key, 'vce', `clip_${c.id}.vce`)}
                        >
                          <Download size={12} />
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            className="studio-btn is-sm is-icon"
                            style={{ width: 26, height: 26, color: 'var(--err-fg)' }}
                            title="클립 삭제"
                            onClick={() => handleDeleteClip(c.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
