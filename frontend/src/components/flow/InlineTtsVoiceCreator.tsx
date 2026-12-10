import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Play,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { api, buildTtsAudioUrl } from '../../api/client';
import {
  TtsVoiceItemDto,
  VoiceCatalogItem,
  VoiceFolderItem,
  VoiceRefDto,
} from '../../types/studio';
import { useToast } from '../Toast';

interface InlineTtsVoiceCreatorProps {
  siteCode: number;
  siteName?: string;
  sourceField: string;
  voicesCatalog: VoiceCatalogItem[];
  voiceFolders?: VoiceFolderItem[];
  onApplied: (voiceRef: VoiceRefDto, createdItem: VoiceCatalogItem) => void;
  onClose: () => void;
}

const TIER_GROUP_ORDER = [
  { tier: 'standard', label: 'Standard (기본 · 무료 4M)' },
  { tier: 'neural2', label: 'Neural2 (IVR 추천 · 무료 1M)' },
  { tier: 'wavenet', label: 'WaveNet (가성비 · 무료 1M)' },
  { tier: 'chirp3_hd', label: 'Chirp 3: HD (자연음성 · 무료 1M)' },
];

export const InlineTtsVoiceCreator: React.FC<InlineTtsVoiceCreatorProps> = ({
  siteCode,
  siteName = '',
  sourceField,
  voicesCatalog,
  voiceFolders = [],
  onApplied,
  onClose,
}) => {
  const toast = useToast();

  // Derive site-preferred folder list
  const folderChoices = useMemo(() => {
    const map = new Map<string, { dir: string; siteMatch: boolean; isLocal: boolean }>();
    for (const f of voiceFolders) {
      if (!f.record_dir) continue;
      const k = f.record_dir.toLowerCase();
      map.set(k, {
        dir: f.record_dir,
        siteMatch: f.site_code === siteCode,
        isLocal: f.is_local_folder,
      });
    }
    for (const it of voicesCatalog) {
      if (!it.record_dir) continue;
      const k = it.record_dir.toLowerCase();
      if (!map.has(k)) {
        map.set(k, {
          dir: it.record_dir,
          siteMatch: it.site_code === siteCode,
          isLocal: false,
        });
      } else if (it.site_code === siteCode) {
        map.get(k)!.siteMatch = true;
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.siteMatch !== b.siteMatch) return a.siteMatch ? -1 : 1;
      return a.dir.localeCompare(b.dir);
    });
  }, [voiceFolders, voicesCatalog, siteCode]);

  const defaultDir = useMemo(() => {
    const match = folderChoices.find((f) => f.siteMatch);
    if (match) return match.dir;
    if (folderChoices.length > 0) return folderChoices[0].dir;
    return `sound/site_${siteCode}`;
  }, [folderChoices, siteCode]);

  const [ttsReady, setTtsReady] = useState<boolean | null>(null);
  const [ttsVoices, setTtsVoices] = useState<TtsVoiceItemDto[]>([]);

  const [scriptText, setScriptText] = useState('');
  const [selectedDir, setSelectedDir] = useState(defaultDir);
  const [customDirMode, setCustomDirMode] = useState(false);
  const [customDir, setCustomDir] = useState('');
  const [fileName, setFileName] = useState('');

  // Merged collapsible voice + audio tuning (Progressive Disclosure)
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [voiceName, setVoiceName] = useState('ko-KR-Standard-A');
  const [speakingRate, setSpeakingRate] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [telephonyOpt, setTelephonyOpt] = useState(true);

  // Preview cache so preview -> apply reuses exact cache_key with 0 extra Google API calls
  const [previewCache, setPreviewCache] = useState<{ sig: string; cacheKey: string; durationSec: number } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setSelectedDir((prev) => prev || defaultDir);
  }, [defaultDir]);

  useEffect(() => {
    let active = true;
    Promise.all([api.ttsStatus(), api.ttsVoices(false)])
      .then(([st, vc]) => {
        if (!active) return;
        setTtsReady(st.ready);
        setTtsVoices(vc.items || []);
        if (st.defaults?.default_voice) setVoiceName(st.defaults.default_voice);
        if (Number.isFinite(st.defaults?.default_rate)) setSpeakingRate(st.defaults.default_rate);
        if (Number.isFinite(st.defaults?.default_pitch)) setPitch(st.defaults.default_pitch);
        if (typeof st.defaults?.default_telephony === 'boolean') setTelephonyOpt(st.defaults.default_telephony);
      })
      .catch(() => {
        if (active) setTtsReady(false);
      });
    return () => {
      active = false;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
    };
  }, []);

  const selectedVoiceMeta = useMemo(
    () => ttsVoices.find((v) => v.name === voiceName) || null,
    [ttsVoices, voiceName]
  );
  const groupedVoices = useMemo(() => {
    return TIER_GROUP_ORDER.map((grp) => ({
      ...grp,
      items: ttsVoices.filter((v) => v.tier === grp.tier),
    })).filter((grp) => grp.items.length > 0);
  }, [ttsVoices]);

  const pitchUnsupported = selectedVoiceMeta?.supports_pitch === false;
  const telUnsupported = selectedVoiceMeta?.supports_telephony === false;

  const currentSig = `${scriptText.trim()}|${voiceName}|${speakingRate}|${pitchUnsupported ? 0 : pitch}|${telUnsupported ? false : telephonyOpt}`;
  const validPreviewKey = previewCache && previewCache.sig === currentSig ? previewCache.cacheKey : null;
  const targetDir = (customDirMode ? customDir : selectedDir).trim().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');

  const handlePreview = async () => {
    const cleaned = scriptText.trim();
    if (!cleaned) {
      toast.push('warn', '안내 멘트를 먼저 입력하세요.');
      return;
    }
    setPreviewing(true);
    try {
      const res = await api.synthesizeTts({
        text: cleaned,
        voice_name: voiceName,
        speaking_rate: speakingRate,
        pitch: pitchUnsupported ? 0 : pitch,
        telephony_opt: telUnsupported ? false : telephonyOpt,
      });
      setPreviewCache({ sig: currentSig, cacheKey: res.cache_key, durationSec: res.duration_sec });
      if (!audioRef.current) audioRef.current = new Audio();
      const el = audioRef.current;
      el.pause();
      el.src = buildTtsAudioUrl(res.cache_key, 'ivr');
      el.currentTime = 0;
      el.play().catch(() => {});
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'TTS 미리듣기 실패');
    } finally {
      setPreviewing(false);
    }
  };

  const handleCreateAndApply = async () => {
    const cleaned = scriptText.trim();
    if (!cleaned) {
      toast.push('warn', '안내 멘트를 입력하세요.');
      return;
    }
    if (!targetDir) {
      toast.push('warn', '저장할 폴더를 선택하거나 입력하세요.');
      return;
    }
    setApplying(true);
    try {
      const res = await api.createVoiceFromTts({
        text: cleaned,
        voice_name: voiceName,
        speaking_rate: speakingRate,
        pitch: pitchUnsupported ? 0 : pitch,
        telephony_opt: telUnsupported ? false : telephonyOpt,
        cache_key: validPreviewKey,
        record_dir: targetDir,
        file_name: fileName.trim() || undefined,
        site_code: siteCode,
        site_name: siteName,
      });
      const item = res.item;
      const newVoiceRef: VoiceRefDto = {
        record_file_code: item.record_file_code,
        seq: 1,
        kind: 'File',
        subkind: 'VOICE_FILE',
        file_path: item.file_path,
        var_name: '',
        source_field: sourceField,
        script_text: item.script_text || cleaned,
      };
      toast.push('ok', `TTS 생성 · 저장 · 노드 적용 완료 (${item.file_path}, ${res.duration_sec}초)`);
      onApplied(newVoiceRef, item);
      onClose();
    } catch (err) {
      toast.push('err', err instanceof Error ? err.message : 'TTS 음성 저장 및 적용 실패');
    } finally {
      setApplying(false);
    }
  };

  const optionSummary = `${voiceName.replace('ko-KR-', '')} · ${speakingRate.toFixed(2)}x${telUnsupported ? '' : telephonyOpt ? ' · EQ' : ''}`;

  return (
    <div
      style={{
        marginBottom: 8,
        padding: 10,
        borderRadius: 10,
        background: 'color-mix(in srgb, var(--primary) 5%, var(--surface-alt))',
        border: '1px solid color-mix(in srgb, var(--primary) 35%, var(--border))',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 0 }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            fontWeight: 800,
            color: 'var(--primary)',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <Sparkles size={12} style={{ flexShrink: 0 }} />
          TTS 생성 · 적용
        </span>
        <button
          type="button"
          className="studio-btn is-sm is-icon"
          style={{ width: 22, height: 22 }}
          onClick={onClose}
          title="닫기"
        >
          <X size={12} />
        </button>
      </div>

      {ttsReady === false && (
        <div
          style={{
            padding: '7px 9px',
            borderRadius: 8,
            background: 'var(--warn-bg)',
            border: '1px solid var(--warn-border)',
            color: 'var(--warn-fg)',
            fontSize: 11,
            lineHeight: 1.45,
          }}
        >
          Google TTS API 키가 미설정 상태입니다. 좌측 <strong>멘트 → TTS</strong>에서 먼저 키를 등록하세요.
        </div>
      )}

      {/* Script textarea */}
      <textarea
        autoFocus
        className="studio-input"
        rows={3}
        style={{ width: '100%', height: 'auto', padding: '7px 9px', fontSize: 12, lineHeight: 1.5, resize: 'vertical' }}
        value={scriptText}
        onChange={(e) => setScriptText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && ttsReady && !applying && scriptText.trim()) {
            e.preventDefault();
            handleCreateAndApply();
          }
        }}
        placeholder="안내할 멘트를 입력하세요."
      />

      {/* Compact Folder & Filename */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', gap: 5 }}>
          {!customDirMode ? (
            <select
              className="studio-select mono"
              style={{ flex: 1, minWidth: 0, height: 28, fontSize: 11 }}
              value={selectedDir}
              onChange={(e) => {
                if (e.target.value === '__NEW__') {
                  setCustomDirMode(true);
                  setCustomDir('');
                } else {
                  setSelectedDir(e.target.value);
                }
              }}
            >
              {folderChoices.map((f) => (
                <option key={f.dir} value={f.dir}>
                  {f.siteMatch ? '★ ' : ''}
                  {f.dir}
                </option>
              ))}
              {!folderChoices.some((f) => f.dir === selectedDir) && selectedDir && (
                <option value={selectedDir}>{selectedDir}</option>
              )}
              <option value="__NEW__">+ 새 폴더 직접 입력...</option>
            </select>
          ) : (
            <div style={{ display: 'flex', gap: 4, flex: 1 }}>
              <input
                type="text"
                className="studio-input mono"
                style={{ flex: 1, minWidth: 0, height: 28, fontSize: 11 }}
                placeholder="예: sound/new_folder"
                value={customDir}
                onChange={(e) => setCustomDir(e.target.value)}
              />
              <button
                type="button"
                className="studio-btn is-sm"
                style={{ height: 28, padding: '0 7px', fontSize: 10.5 }}
                onClick={() => setCustomDirMode(false)}
              >
                목록
              </button>
            </div>
          )}
        </div>

        <input
          type="text"
          className="studio-input mono"
          style={{ width: '100%', height: 28, fontSize: 11 }}
          placeholder="파일명 (자동 생성)"
          value={fileName}
          onChange={(e) => setFileName(e.target.value)}
        />
      </div>

      {/* Merged Collapsible Voice & Audio Options */}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 6 }}>
        <button
          type="button"
          onClick={() => setOptionsOpen((v) => !v)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            fontSize: 11,
            color: 'var(--muted)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <SlidersHorizontal size={11} style={{ flexShrink: 0 }} />
            <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {optionSummary}
            </span>
          </span>
          {optionsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>

        {optionsOpen && (
          <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <select
              className="studio-select mono"
              style={{ width: '100%', height: 28, fontSize: 11 }}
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

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--muted)' }}>
                  <span>속도</span>
                  <span className="mono">{speakingRate.toFixed(2)}x</span>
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, opacity: pitchUnsupported ? 0.45 : 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--muted)' }}>
                  <span>피치</span>
                  <span className="mono">{pitch > 0 ? `+${pitch.toFixed(1)}` : pitch.toFixed(1)}</span>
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
                gap: 6,
                fontSize: 11,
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
              전화망 EQ
            </label>
          </div>
        )}
      </div>

      {/* Action Buttons: Preview + 1-Shot Create/Save/Apply */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0 }}>
        <button
          type="button"
          className="studio-btn is-sm"
          style={{ flex: '1 1 82px', minWidth: 0, height: 29, padding: '0 8px', fontSize: 11, justifyContent: 'center' }}
          disabled={ttsReady === false || previewing || applying || !scriptText.trim()}
          onClick={handlePreview}
        >
          {validPreviewKey ? <Volume2 size={12} style={{ flexShrink: 0 }} /> : <Play size={11} fill="currentColor" style={{ flexShrink: 0 }} />}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {previewing ? '생성 중...' : validPreviewKey ? `다시 듣기 (${previewCache?.durationSec}초)` : '미리듣기'}
          </span>
        </button>
        <button
          type="button"
          className="studio-btn is-sm is-primary"
          style={{ flex: '1.3 1 96px', minWidth: 0, height: 29, padding: '0 8px', fontSize: 11, fontWeight: 700, justifyContent: 'center' }}
          disabled={ttsReady === false || previewing || applying || !scriptText.trim() || !targetDir}
          onClick={handleCreateAndApply}
        >
          <Sparkles size={12} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {applying ? '적용 중...' : '생성 · 적용'}
          </span>
        </button>
      </div>
    </div>
  );
};
