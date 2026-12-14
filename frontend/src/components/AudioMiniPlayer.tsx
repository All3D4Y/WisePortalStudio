import React, { useEffect, useRef } from 'react';
import { Volume2, X } from 'lucide-react';
import { buildVoiceStreamUrl, refreshAccessToken } from '../api/client';
import { useToast } from './Toast';

export interface ActiveAudioTrack {
  filePath: string;
  scriptText?: string | null;
  recordCode?: number | null;
  playNonce?: number;
}

interface AudioMiniPlayerProps {
  track: ActiveAudioTrack | null;
  onClose: () => void;
}

export const AudioMiniPlayer: React.FC<AudioMiniPlayerProps> = ({ track, onClose }) => {
  const toast = useToast();
  const audioRef = useRef<HTMLAudioElement>(null);
  const retriedAuthRef = useRef(false);

  useEffect(() => {
    const onStopOthers = (ev: Event) => {
      const except = (ev as CustomEvent<{ except?: string }>).detail?.except;
      if (except === 'mini') return;
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener('wise-audio-stop', onStopOthers);
    return () => window.removeEventListener('wise-audio-stop', onStopOthers);
  }, []);

  useEffect(() => {
    if (!track || !audioRef.current) return;
    window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'mini' } }));
    retriedAuthRef.current = false;
    audioRef.current.src = buildVoiceStreamUrl(track.filePath, false, String(track.playNonce ?? Date.now()));
    audioRef.current.load();
    audioRef.current.play().catch(() => {
      // Browser autoplay policy fallback: user can press native play button
    });
  }, [track]);

  const handleAudioError = async () => {
    const el = audioRef.current;
    if (!track || !el) return;
    if (!retriedAuthRef.current) {
      retriedAuthRef.current = true;
      const refreshed = await refreshAccessToken();
      if (refreshed && audioRef.current) {
        audioRef.current.src = buildVoiceStreamUrl(track.filePath, false, String(Date.now()));
        audioRef.current.load();
        audioRef.current.play().catch(() => {});
        return;
      }
    }
    toast.push('err', `음성 재생 실패: ${track.filePath}`);
  };

  if (!track) return null;

  return (
    <div
      style={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '7px 16px',
        background: 'var(--header-bg)',
        borderTop: '1px solid var(--border)',
      }}
    >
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
        <Volume2 size={16} />
      </div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {track.recordCode != null && (
            <span className="pill pill-chip mono" style={{ fontSize: 10.5 }}>
              @{track.recordCode}
            </span>
          )}
          <span className="mono" style={{ fontWeight: 700, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {track.filePath}
          </span>
        </div>
        {track.scriptText && (
          <div style={{ fontSize: 11.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1 }}>
            {track.scriptText}
          </div>
        )}
      </div>
      <audio
        ref={audioRef}
        controls
        onPlay={() => window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'mini' } }))}
        onError={handleAudioError}
        style={{ height: 32, width: 320, maxWidth: '42vw' }}
      />
      <button type="button" className="studio-btn is-icon" onClick={onClose} aria-label="플레이어 닫기">
        <X size={14} />
      </button>
    </div>
  );
};
