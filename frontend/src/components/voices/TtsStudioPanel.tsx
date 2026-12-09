import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  KeyRound,
  Mic,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { api, buildTtsAudioUrl } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import {
  TtsClipDto,
  TtsStatusDto,
  TtsSynthesizeResponse,
  TtsVoiceItemDto,
} from '../../types/studio';
import { useToast } from '../Toast';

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

export const TtsStudioPanel: React.FC = () => {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [status, setStatus] = useState<TtsStatusDto | null>(null);
  const [voices, setVoices] = useState<TtsVoiceItemDto[]>([]);
  const [clips, setClips] = useState<TtsClipDto[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  // Progressive Disclosure toggles — everything secondary starts tucked away cleanly!
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [keyEditorOpen, setKeyEditorOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [ssmlToolsOpen, setSsmlToolsOpen] = useState(false);
  const [audioOptionsOpen, setAudioOptionsOpen] = useState(false);
  const [saveClipFormOpen, setSaveClipFormOpen] = useState(false);
  const [clipsOpen, setClipsOpen] = useState(false);

  // API key form (ADMIN)
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [loadingVoices, setLoadingVoices] = useState(false);

  // Synthesis controls
  const [scriptText, setScriptText] = useState(SAMPLE_PROMPTS[0].text);
  const [voiceName, setVoiceName] = useState('ko-KR-Standard-A');
  const [speakingRate, setSpeakingRate] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [telephonyOpt, setTelephonyOpt] = useState(true);
  const [synthesizing, setSynthesizing] = useState(false);

  // Active preview & A/B toggle ('ivr' = real 8kHz G.711 A-law .vce | 'orig' = 8kHz PCM WAV)
  const [result, setResult] = useState<TtsSynthesizeResponse | null>(null);
  const [previewFmt, setPreviewFmt] = useState<'ivr' | 'orig'>('ivr');
  const [clipTitle, setClipTitle] = useState('');
  const [savingClip, setSavingClip] = useState(false);

  // Controlled single-play audio refs (never relies on DOM autoPlay)
  const [playingClipId, setPlayingClipId] = useState<number | null>(null);
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAutoPlayUrlRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const playPreviewExplicitly = useCallback((url: string) => {
    if (clipAudioRef.current) {
      clipAudioRef.current.pause();
      setPlayingClipId(null);
    }
    const el = previewAudioRef.current;
    if (!el) {
      pendingAutoPlayUrlRef.current = url;
      return;
    }
    pendingAutoPlayUrlRef.current = null;
    el.pause();
    el.src = url;
    el.currentTime = 0;
    el.load();
    el.play().catch(() => {
      /* browser autoplay guard ignored */
    });
  }, []);

  useEffect(() => {
    const pendingUrl = pendingAutoPlayUrlRef.current;
    if (pendingUrl && previewAudioRef.current) {
      playPreviewExplicitly(pendingUrl);
    }
  }, [result, previewFmt, playPreviewExplicitly]);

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
      if (clipAudioRef.current) {
        clipAudioRef.current.pause();
        clipAudioRef.current.src = '';
      }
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
      setPreviewFmt('ivr');
      setSaveClipFormOpen(false);
      playPreviewExplicitly(url);
      setStatus((prev) => (prev ? { ...prev, usage: res.usage } : prev));
      toast.push(
        'ok',
        res.from_cache
          ? `캐시 적중 · 0자 과금 (${res.duration_sec}초, ${(res.vce_bytes_len / 1024).toFixed(1)}KB .vce)`
          : `생성 완료 · ${res.char_count}자 (${res.duration_sec}초, ${(res.vce_bytes_len / 1024).toFixed(1)}KB .vce)`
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
    if (!result) return;
    setSavingClip(true);
    try {
      const saved = await api.saveTtsClip({
        title:
          clipTitle.trim() ||
          `${result.voice_name.replace('ko-KR-', '')} · ${scriptText.trim().replace(/<[^>]+>/g, '').slice(0, 22)}`,
        script_text: scriptText.trim(),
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
      setClipsOpen(true);
      toast.push('ok', `비교 클립 "${saved.title}" 저장 완료`);
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : '클립 저장 실패');
    } finally {
      setSavingClip(false);
    }
  };

  const handlePlaySavedClip = (clip: TtsClipDto) => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    if (playingClipId === clip.id && clipAudioRef.current) {
      clipAudioRef.current.pause();
      setPlayingClipId(null);
      return;
    }
    if (!clipAudioRef.current) clipAudioRef.current = new Audio();
    const audio = clipAudioRef.current;
    audio.onended = () => setPlayingClipId(null);
    audio.onerror = () => {
      setPlayingClipId(null);
      toast.push('err', '오디오 재생 실패 (캐시 만료 시 다시 생성하세요)');
    };
    setPlayingClipId(clip.id);
    audio.src = buildTtsAudioUrl(clip.cache_key, 'ivr');
    audio.play().catch(() => setPlayingClipId(null));
  };

  const handleDeleteClip = async (clipId: number) => {
    try {
      await api.deleteTtsClip(clipId);
      setClips((prev) => prev.filter((c) => c.id !== clipId));
      if (playingClipId === clipId && clipAudioRef.current) {
        clipAudioRef.current.pause();
        setPlayingClipId(null);
      }
      toast.push('ok', '클립 삭제 완료');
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

  const audioOptionSummary = [
    `속도 ${speakingRate.toFixed(2)}x`,
    pitchUnsupported ? '피치 미지원' : `피치 ${pitch > 0 ? `+${pitch.toFixed(1)}` : pitch.toFixed(1)}`,
    telUnsupported ? '전화망 EQ 미지원' : telephonyOpt ? '전화망 EQ 켜짐' : '전화망 EQ 꺼짐',
  ].join(' · ');

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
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
          {/* 1. Slim Single-Line Status Strip (Progressive Disclosure for Quota & Key Config) */}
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
                {/* Connection controls */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {status?.ready ? (
                      <>
                        등록된 키: <span className="mono" style={{ color: 'var(--text)', fontWeight: 600 }}>{status.masked_key}</span> (
                        {status.key_source === 'db' ? '로컬 DB' : '.env'})
                      </>
                    ) : (
                      'Google Cloud Text-to-Speech API 키를 등록하면 바로 테스트할 수 있습니다.'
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
                    <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
                      · 저장 전 무료 엔드포인트(<code className="mono">/v1/voices</code>, 0원)로 확인하며, 키는 <code className="mono">wise-240</code> 로컬 DB에만 보관됩니다.
                    </div>
                  </form>
                )}

                {/* Monthly free-tier breakdown (Compact K/M + Pure %) */}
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

          {/* 2. Calm Focal Synthesis Card (Text -> Voice -> Generate, Secondary Options Collapsed) */}
          <div className="studio-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Prompt header + compact sample disclosure */}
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

            {/* Clean Script Textarea */}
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
                placeholder="안내 멘트를 입력하세요. (Ctrl+Enter로 바로 생성)"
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

            {/* Primary Voice + Generate Action Row */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="studio-select mono"
                style={{ flex: '1 1 320px', height: 38, fontSize: 12.5 }}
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

              <button
                type="button"
                className="studio-btn is-primary"
                style={{ height: 38, padding: '0 18px', fontSize: 13, fontWeight: 700, flexShrink: 0 }}
                disabled={!status?.ready || synthesizing || !scriptText.trim()}
                onClick={handleSynthesize}
              >
                <Sparkles size={14} />
                {synthesizing ? '생성 중...' : '음성 생성 · 미리듣기'}
              </button>
            </div>

            {/* Collapsed Secondary Audio Tuning Row */}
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
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <SlidersHorizontal size={12} />
                  <strong style={{ color: 'var(--text)', fontWeight: 600 }}>세부 음향 옵션</strong>
                  <span className="mono">· {audioOptionSummary}</span>
                </span>
                {audioOptionsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>

              {audioOptionsOpen && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: 'var(--surface-alt)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span style={{ color: 'var(--muted)', fontWeight: 600 }}>말하기 속도</span>
                        <span className="mono" style={{ fontWeight: 700 }}>{speakingRate.toFixed(2)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.6}
                        max={1.4}
                        step={0.05}
                        value={speakingRate}
                        onChange={(e) => setSpeakingRate(parseFloat(e.target.value))}
                      />
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, opacity: pitchUnsupported ? 0.45 : 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <span style={{ color: 'var(--muted)', fontWeight: 600 }}>
                          음높이 (Pitch){pitchUnsupported ? ' · 미지원' : ''}
                        </span>
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {pitch > 0 ? `+${pitch.toFixed(1)}` : pitch.toFixed(1)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-6}
                        max={6}
                        step={0.5}
                        disabled={pitchUnsupported}
                        value={pitchUnsupported ? 0 : pitch}
                        onChange={(e) => setPitch(parseFloat(e.target.value))}
                      />
                    </div>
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
                      <strong>전화망 최적화 (Telephony EQ)</strong> — 8kHz 콜센터 전화 회선에서 또렷하게 들리도록 보정
                    </span>
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* 3. Collapsible Saved Comparison Clips Drawer */}
          <div className="studio-card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              onClick={() => setClipsOpen((v) => !v)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                color: 'var(--text)',
              }}
            >
              <span style={{ fontWeight: 700, fontSize: 12.5 }}>
                저장된 비교 클립 ({clips.length})
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--muted)' }}>
                목소리별 8kHz .vce 비교 청취
                {clipsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </span>
            </button>

            {clipsOpen && (
              clips.length === 0 ? (
                <div style={{ padding: '10px 4px', textAlign: 'center', fontSize: 11.5, color: 'var(--muted)' }}>
                  하단 플레이어에서 <strong>클립 저장</strong>을 눌러 두면 여기서 목소리별로 바로 비교 청취할 수 있습니다.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                  {clips.map((c) => {
                    const isPlaying = playingClipId === c.id;
                    return (
                      <div
                        key={c.id}
                        style={{
                          padding: '7px 10px',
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
                          title="8kHz .vce 전화 음질 재생"
                        >
                          {isPlaying ? <Volume2 size={12} /> : <Play size={11} fill="currentColor" />}
                        </button>
                        <div
                          style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                          title="클릭하여 편집기에 설정 불러오기"
                          onClick={() => {
                            setScriptText(c.script_text);
                            setVoiceName(c.voice_name);
                            setSpeakingRate(c.speaking_rate);
                            setPitch(c.pitch);
                            setTelephonyOpt(c.telephony_opt);
                          }}
                        >
                          <div style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.title}
                          </div>
                          <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                            {c.voice_name} · {c.speaking_rate.toFixed(2)}x · {c.duration_sec}초 · {(c.vce_bytes_len / 1024).toFixed(1)}KB
                          </div>
                        </div>
                        <a
                          href={buildTtsAudioUrl(c.cache_key, 'vce', true)}
                          className="studio-btn is-sm is-icon"
                          style={{ width: 26, height: 26, textDecoration: 'none' }}
                          title=".vce 다운로드"
                        >
                          <Download size={12} />
                        </a>
                        <button
                          type="button"
                          className="studio-btn is-sm is-icon"
                          style={{ width: 26, height: 26, color: 'var(--err-fg)' }}
                          title="클립 삭제"
                          onClick={() => handleDeleteClip(c.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Docked Bottom TTS Media Player Bar (separate from scrollable cards above) */}
      {result && (
        <div
          style={{
            flexShrink: 0,
            background: 'var(--header-bg)',
            borderTop: '1px solid var(--border)',
            padding: '8px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 -4px 16px rgba(15, 23, 42, 0.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {/* Track meta */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 165, flex: '1 1 180px' }}>
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  background: 'var(--chip-bg)',
                  color: 'var(--chip-fg)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Volume2 size={15} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span className="mono" style={{ fontWeight: 700, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {result.voice_name}
                  </span>
                  <span className={`pill mono ${result.from_cache ? 'pill-ok' : 'pill-muted'}`} style={{ fontSize: 9.5, padding: '0 5px' }}>
                    {result.from_cache ? '캐시' : `${result.char_count}자`}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  {result.duration_sec}초 · {(result.vce_bytes_len / 1024).toFixed(1)} KB
                </div>
              </div>
            </div>

            {/* Audio scrubber */}
            <audio
              ref={previewAudioRef}
              controls
              preload="auto"
              style={{ height: 32, width: 290, maxWidth: '40vw', flex: '0 1 290px' }}
            />

            {/* A/B Format + Export + Save + Dismiss */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginLeft: 'auto' }}>
              <button
                type="button"
                className={`studio-btn is-sm ${previewFmt === 'ivr' ? 'is-primary' : ''}`}
                style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                onClick={() => {
                  setPreviewFmt('ivr');
                  playPreviewExplicitly(buildTtsAudioUrl(result.cache_key, 'ivr'));
                }}
              >
                전화 .vce
              </button>
              <button
                type="button"
                className={`studio-btn is-sm ${previewFmt === 'orig' ? 'is-primary' : ''}`}
                style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                onClick={() => {
                  setPreviewFmt('orig');
                  playPreviewExplicitly(buildTtsAudioUrl(result.cache_key, 'orig'));
                }}
              >
                PCM
              </button>

              <a
                href={buildTtsAudioUrl(result.cache_key, 'vce', true)}
                className="studio-btn is-sm"
                style={{ height: 26, padding: '0 8px', fontSize: 11, textDecoration: 'none' }}
                title="8kHz G.711 A-law .vce 다운로드"
              >
                <Download size={11} />
                .vce
              </a>
              <a
                href={buildTtsAudioUrl(result.cache_key, 'ivr', true)}
                className="studio-btn is-sm"
                style={{ height: 26, padding: '0 8px', fontSize: 11, textDecoration: 'none' }}
                title=".wav 다운로드"
              >
                <Download size={11} />
                .wav
              </a>
              <button
                type="button"
                className={`studio-btn is-sm ${saveClipFormOpen ? 'is-primary' : ''}`}
                style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                onClick={() => setSaveClipFormOpen((v) => !v)}
              >
                <BookmarkPlus size={11} />
                클립 저장
              </button>
              <button
                type="button"
                className="studio-btn is-icon"
                style={{ width: 26, height: 26 }}
                aria-label="TTS 플레이어 닫기"
                onClick={() => {
                  if (previewAudioRef.current) {
                    previewAudioRef.current.pause();
                    previewAudioRef.current.src = '';
                  }
                  setResult(null);
                  setSaveClipFormOpen(false);
                }}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {saveClipFormOpen && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
              <input
                type="text"
                autoFocus
                className="studio-input"
                style={{ width: 260, maxWidth: '60vw', height: 28, fontSize: 11.5 }}
                placeholder="클립 이름 (비우면 자동 생성)"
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
                저장
              </button>
              <button
                type="button"
                className="studio-btn is-sm"
                onClick={() => setSaveClipFormOpen(false)}
              >
                취소
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
