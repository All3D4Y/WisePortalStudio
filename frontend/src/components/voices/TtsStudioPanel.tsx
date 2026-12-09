import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  KeyRound,
  Mic,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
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
  { tier: 'neural2', label: 'Neural2 (IVR 추천 · 월 100만자 무료)' },
  { tier: 'wavenet', label: 'WaveNet (가성비 · 월 100만자 무료)' },
  { tier: 'chirp3_hd', label: 'Chirp 3: HD (최신 자연음성 · 월 100만자 무료)' },
  { tier: 'standard', label: 'Standard (기본 · 월 400만자 무료)' },
];

export const TtsStudioPanel: React.FC = () => {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [status, setStatus] = useState<TtsStatusDto | null>(null);
  const [voices, setVoices] = useState<TtsVoiceItemDto[]>([]);
  const [clips, setClips] = useState<TtsClipDto[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  // API Key config form (ADMIN)
  const [keyEditorOpen, setKeyEditorOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);

  // Synthesis controls
  const [scriptText, setScriptText] = useState(SAMPLE_PROMPTS[0].text);
  const [voiceName, setVoiceName] = useState('ko-KR-Neural2-A');
  const [speakingRate, setSpeakingRate] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [telephonyOpt, setTelephonyOpt] = useState(true);
  const [synthesizing, setSynthesizing] = useState(false);
  const [loadingVoices, setLoadingVoices] = useState(false);

  // Active preview & A/B format toggle ('ivr' = real 8kHz G.711 A-law .vce | 'orig' = 8kHz PCM WAV)
  const [result, setResult] = useState<TtsSynthesizeResponse | null>(null);
  const [previewFmt, setPreviewFmt] = useState<'ivr' | 'orig'>('ivr');
  const [clipTitle, setClipTitle] = useState('');
  const [savingClip, setSavingClip] = useState(false);

  // Quick clip player & controlled preview audio element (never relies on DOM autoPlay)
  const [playingClipId, setPlayingClipId] = useState<number | null>(null);
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAutoPlayUrlRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const playPreviewExplicitly = useCallback((url: string) => {
    // Pause any playing saved comparison clip so audio never overlaps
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
      if (!st.ready) setKeyEditorOpen(true);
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
        title: clipTitle.trim() || `${result.voice_name.replace('ko-KR-', '')} · ${scriptText.trim().replace(/<[^>]+>/g, '').slice(0, 22)}`,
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

  return (
    <div className="studio-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 1. Compact Connection & Monthly Free-Tier Status Bar */}
      <div
        className="studio-card"
        style={{
          padding: '10px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {status?.ready ? (
              <span className="pill pill-ok" style={{ fontWeight: 700 }}>
                <CheckCircle2 size={12} />
                Google Cloud TTS 연결됨
              </span>
            ) : (
              <span className="pill pill-warn" style={{ fontWeight: 700 }}>
                <KeyRound size={12} />
                API 키 미설정
              </span>
            )}
            {status?.masked_key && (
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                키: {status.masked_key} ({status.key_source === 'env' ? '.env' : '로컬 DB'})
              </span>
            )}
            {usage && (
              <span className="pill pill-chip mono" style={{ fontSize: 11 }}>
                {usage.month} · 과금대상 {usage.total_billed_chars.toLocaleString()}자 · 캐시 절감 {usage.cached_hits}회 · 예상 ${usage.estimated_usd.toFixed(2)}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="studio-btn is-sm"
              onClick={() => setUsageOpen((v) => !v)}
            >
              <ShieldCheck size={12} style={{ color: 'var(--ok-fg)' }} />
              무료 한도
              {usageOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
            {isAdmin && (
              <button
                type="button"
                className="studio-btn is-sm"
                onClick={() => setKeyEditorOpen((v) => !v)}
              >
                <KeyRound size={12} />
                {status?.ready ? 'API 키 변경' : 'API 키 등록'}
              </button>
            )}
          </div>
        </div>

        {/* Progressive-Disclosure API Key Input (shown automatically if unconfigured, or on click) */}
        {keyEditorOpen && isAdmin && (
          <form
            onSubmit={handleSaveKey}
            style={{
              padding: '10px 12px',
              borderRadius: 10,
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
                style={{ flex: '1 1 280px', height: 32, fontSize: 12.5 }}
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
              · 저장 시 Google 무료 엔드포인트(<code className="mono">/v1/voices</code>, 과금 0원)로 연결을 먼저 확인합니다. 키는 <code className="mono">wise-240</code> 서버 로컬 DB에만 보관되며 운영 Oracle/DS·Git에 저장되지 않습니다.
            </div>
          </form>
        )}

        {/* Progressive-Disclosure Monthly Quota Breakdown */}
        {usageOpen && usage && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
              gap: 8,
              paddingTop: 2,
            }}
          >
            {usage.tiers.map((t) => (
              <div
                key={t.tier}
                style={{
                  padding: '8px 10px',
                  borderRadius: 9,
                  background: 'var(--surface-alt)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700 }}>{t.label}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    초과 시 ${t.price_per_1m_usd}/100만자
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {t.used_chars.toLocaleString()} / {(t.free_chars / 10000).toLocaleString()}만자
                </div>
                <div style={{ height: 5, borderRadius: 999, background: 'var(--border)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(100, t.usage_pct)}%`,
                      height: '100%',
                      background: t.usage_pct > 85 ? 'var(--warn-fg)' : 'var(--ok-fg)',
                    }}
                  />
                </div>
                <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                  무료 한도 사용률 {t.usage_pct}% · 예상 ${t.estimated_usd.toFixed(2)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Two-Column Synthesis Studio + 8kHz .vce A/B Preview & Comparison Clips */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
          gap: 12,
          alignItems: 'start',
        }}
      >
        {/* Left: Prompt Editor & Voice Parameters */}
        <div className="studio-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13.5 }}>
              <Mic size={15} style={{ color: 'var(--primary)' }} />
              IVR 멘트 합성
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {SAMPLE_PROMPTS.map((sp) => (
                <button
                  key={sp.label}
                  type="button"
                  className="studio-btn is-sm"
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  onClick={() => setScriptText(sp.text)}
                >
                  {sp.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <textarea
              ref={textareaRef}
              className="studio-input"
              rows={5}
              style={{
                width: '100%',
                height: 'auto',
                padding: '9px 11px',
                lineHeight: 1.55,
                resize: 'vertical',
                fontSize: 13,
              }}
              value={scriptText}
              onChange={(e) => setScriptText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && status?.ready && !synthesizing) {
                  e.preventDefault();
                  handleSynthesize();
                }
              }}
              placeholder="안내 멘트를 입력하세요. <speak>로 시작하면 SSML(<break>, <say-as>)도 그대로 적용됩니다."
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="studio-btn is-sm"
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  onClick={() => handleInsertSsmlSnippet('<break time="300ms"/>')}
                >
                  + 0.3초 쉼
                </button>
                <button
                  type="button"
                  className="studio-btn is-sm"
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  onClick={() => handleInsertSsmlSnippet('<break time="500ms"/>')}
                >
                  + 0.5초 쉼
                </button>
                <button
                  type="button"
                  className="studio-btn is-sm"
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  onClick={() => handleInsertSsmlSnippet('<say-as interpret-as="digits">1588</say-as>')}
                >
                  + 번호 또박또박
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {scriptText.trimStart().startsWith('<speak') && (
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

          {/* Voice Picker */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                한국어 목소리 ({voices.length}종)
              </label>
              {status?.ready && (
                <button
                  type="button"
                  className="studio-btn is-sm"
                  style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                  disabled={loadingVoices}
                  onClick={handleRefreshVoices}
                >
                  <RefreshCw size={11} className={loadingVoices ? 'animate-spin' : ''} />
                  목록 갱신
                </button>
              )}
            </div>
            <select
              className="studio-select mono"
              style={{ width: '100%' }}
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

          {/* Sliders: Speaking Rate & Pitch + Telephony EQ */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
                <span style={{ fontWeight: 700, color: 'var(--muted)' }}>말하기 속도</span>
                <span className="mono" style={{ fontWeight: 700 }}>{speakingRate.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.35}
                step={0.05}
                value={speakingRate}
                onChange={(e) => setSpeakingRate(Number(e.target.value))}
                style={{ width: '100%', accentColor: 'var(--primary)' }}
              />
            </div>

            <div style={{ opacity: selectedVoiceMeta?.supports_pitch === false ? 0.45 : 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
                <span style={{ fontWeight: 700, color: 'var(--muted)' }}>음높이 (Pitch)</span>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {selectedVoiceMeta?.supports_pitch === false ? '미지원' : `${pitch > 0 ? '+' : ''}${pitch.toFixed(1)}`}
                </span>
              </div>
              <input
                type="range"
                min={-6}
                max={6}
                step={0.5}
                disabled={selectedVoiceMeta?.supports_pitch === false}
                value={selectedVoiceMeta?.supports_pitch === false ? 0 : pitch}
                onChange={(e) => setPitch(Number(e.target.value))}
                style={{ width: '100%', accentColor: 'var(--primary)' }}
              />
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12,
              cursor: selectedVoiceMeta?.supports_telephony === false ? 'not-allowed' : 'pointer',
              opacity: selectedVoiceMeta?.supports_telephony === false ? 0.5 : 1,
            }}
          >
            <input
              type="checkbox"
              disabled={selectedVoiceMeta?.supports_telephony === false}
              checked={selectedVoiceMeta?.supports_telephony === false ? false : telephonyOpt}
              onChange={(e) => setTelephonyOpt(e.target.checked)}
            />
            <span>
              <strong>전화망 최적화 (Telephony EQ)</strong> — 8kHz 콜센터 전화 회선에서 또렷하게 들리도록 보정
            </span>
          </label>

          <button
            type="button"
            className="studio-btn is-primary"
            style={{ height: 38, fontSize: 13, fontWeight: 700 }}
            disabled={!status?.ready || synthesizing || !scriptText.trim()}
            onClick={handleSynthesize}
          >
            <Sparkles size={14} />
            {synthesizing ? '음성 합성 및 8kHz .vce 변환 중...' : '음성 생성 · 8kHz .vce 미리듣기 (Ctrl+Enter)'}
          </button>
        </div>

        {/* Right: Active A/B Preview Player + Saved Comparison Clips */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="studio-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13.5 }}>
                <Volume2 size={15} style={{ color: 'var(--primary)' }} />
                생성 결과 · A/B 음질 비교
              </div>
              {result && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className={`studio-btn is-sm ${previewFmt === 'ivr' ? 'is-primary' : ''}`}
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    onClick={() => {
                      setPreviewFmt('ivr');
                      playPreviewExplicitly(buildTtsAudioUrl(result.cache_key, 'ivr'));
                    }}
                  >
                    전화 음질 (.vce)
                  </button>
                  <button
                    type="button"
                    className={`studio-btn is-sm ${previewFmt === 'orig' ? 'is-primary' : ''}`}
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    onClick={() => {
                      setPreviewFmt('orig');
                      playPreviewExplicitly(buildTtsAudioUrl(result.cache_key, 'orig'));
                    }}
                  >
                    원본 PCM
                  </button>
                </div>
              )}
            </div>

            {!result ? (
              <div
                style={{
                  padding: '24px 14px',
                  borderRadius: 10,
                  border: '1px dashed var(--border)',
                  textAlign: 'center',
                  color: 'var(--muted)',
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                좌측에서 멘트와 목소리를 선택한 뒤 <strong>음성 생성</strong>을 누르면
                <br />
                실제 WISE IVR 규격(<strong>8kHz G.711 A-law .vce</strong>)으로 변환된 음질을 바로 들을 수 있습니다.
              </div>
            ) : (
              <>
                <audio
                  ref={previewAudioRef}
                  controls
                  preload="auto"
                  style={{ width: '100%', height: 38 }}
                />

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span className="pill pill-chip mono">{result.voice_name}</span>
                  <span className="pill pill-muted mono">{result.duration_sec}초</span>
                  <span className="pill pill-muted mono">.vce {(result.vce_bytes_len / 1024).toFixed(1)} KB</span>
                  <span className={`pill mono ${result.from_cache ? 'pill-ok' : 'pill-muted'}`}>
                    {result.from_cache ? '캐시 적중 (0자)' : `신규 ${result.char_count}자`}
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <a
                    href={buildTtsAudioUrl(result.cache_key, 'vce', true)}
                    className="studio-btn is-sm is-primary"
                    style={{ textDecoration: 'none' }}
                  >
                    <Download size={12} />
                    .vce 다운로드
                  </a>
                  <a
                    href={buildTtsAudioUrl(result.cache_key, 'ivr', true)}
                    className="studio-btn is-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    <Download size={12} />
                    .wav 다운로드
                  </a>
                  <div style={{ display: 'flex', gap: 5, flex: '1 1 170px', marginLeft: 'auto' }}>
                    <input
                      type="text"
                      className="studio-input"
                      style={{ flex: 1, minWidth: 0, height: 28, fontSize: 11.5 }}
                      placeholder="클립 이름 (선택)"
                      value={clipTitle}
                      onChange={(e) => setClipTitle(e.target.value)}
                    />
                    <button
                      type="button"
                      className="studio-btn is-sm"
                      disabled={savingClip}
                      onClick={handleSaveClip}
                    >
                      <BookmarkPlus size={12} />
                      저장
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Saved Comparison Clips */}
          <div className="studio-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 800, fontSize: 13 }}>저장된 테스트 클립 ({clips.length})</span>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>목소리별 8kHz .vce 비교 청취</span>
            </div>

            {clips.length === 0 ? (
              <div style={{ padding: '14px 8px', textAlign: 'center', fontSize: 11.5, color: 'var(--muted)' }}>
                마음에 드는 합성 결과를 저장해 두면 여러 목소리를 한 자리에서 비교 청취할 수 있습니다.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {clips.map((c) => {
                  const isPlaying = playingClipId === c.id;
                  return (
                    <div
                      key={c.id}
                      style={{
                        padding: '8px 10px',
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
