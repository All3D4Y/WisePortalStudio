import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Clock,
  ExternalLink,
  PhoneForwarded,
  PhoneOff,
  Play,
  PlayCircle,
  RotateCcw,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { buildVoiceStreamUrl } from '../../api/client';
import {
  extractScenarioDnisCandidates,
  SimConfig,
  SimHolidayMode,
  SimTraceResult,
} from '../../editor/flowSimulator';
import { ScenarioEdgeDto } from '../../types/studio';

interface FlowSimulatorPanelProps {
  config: SimConfig;
  trace: SimTraceResult;
  edges: ScenarioEdgeDto[];
  oracleHolidayLoaded: boolean;
  activeStepIndex: number | null;
  onChangeConfig: (updater: (prev: SimConfig) => SimConfig) => void;
  onFocusStep: (stepIndex: number, nodeKey: string) => void;
  onPlaySingleVoice: (filePath: string, scriptText?: string | null, recordCode?: number | null) => void;
  onClose: () => void;
}

const HOLIDAY_MODES: Array<{ value: SimHolidayMode; label: string }> = [
  { value: 'auto', label: '자동' },
  { value: 'normal', label: '평일' },
  { value: 'holiday', label: '공휴일' },
  { value: 'define', label: '지정휴일' },
];

export const FlowSimulatorPanel: React.FC<FlowSimulatorPanelProps> = ({
  config,
  trace,
  edges,
  oracleHolidayLoaded,
  activeStepIndex,
  onChangeConfig,
  onFocusStep,
  onPlaySingleVoice,
  onClose,
}) => {
  const dnisCandidates = useMemo(() => extractScenarioDnisCandidates(edges), [edges]);

  // Sequential audio playback along the entire simulated call path
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [seqPlayingIdx, setSeqPlayingIdx] = useState<number | null>(null);
  const [seqError, setSeqError] = useState<string | null>(null);

  const stopSequential = () => {
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setSeqPlayingIdx(null);
  };

  useEffect(() => {
    const onStopOthers = (ev: Event) => {
      const except = (ev as CustomEvent<{ except?: string }>).detail?.except;
      if (except === 'sim') return;
      stopSequential();
    };
    window.addEventListener('wise-audio-stop', onStopOthers);
    return () => {
      window.removeEventListener('wise-audio-stop', onStopOthers);
      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
        audioRef.current.removeAttribute('src');
        audioRef.current.load();
      }
    };
  }, []);

  // Stop playback when the simulated path changes
  useEffect(() => {
    stopSequential();
  }, [trace.traversedEdgeIds.join(','), trace.steps.length]);

  const playVoiceAtQueueIndex = (idx: number) => {
    const queue = trace.allPlayableVoices;
    if (idx < 0 || idx >= queue.length) {
      stopSequential();
      return;
    }
    const entry = queue[idx];
    setSeqError(null);
    setSeqPlayingIdx(idx);
    onFocusStep(entry.stepIndex, entry.nodeKey);

    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    const audio = audioRef.current;
    window.dispatchEvent(new CustomEvent('wise-audio-stop', { detail: { except: 'sim' } }));
    audio.onended = () => {
      playVoiceAtQueueIndex(idx + 1);
    };
    audio.onerror = () => {
      setSeqError(`재생 실패: ${entry.voice.file_path.split('/').pop()}`);
      playVoiceAtQueueIndex(idx + 1);
    };
    audio.src = buildVoiceStreamUrl(entry.voice.file_path);
    audio.play().catch(() => {
      setSeqError(`브라우저 오디오 재생 차단 또는 파일 없음`);
      setSeqPlayingIdx(null);
    });
  };

  const applyQuickPreset = (preset: 'weekday' | 'lunch' | 'night' | 'holiday') => {
    stopSequential();
    if (preset === 'weekday') {
      onChangeConfig((c) => ({ ...c, time: '10:00', holidayMode: 'normal', manualDecisions: {} }));
    } else if (preset === 'lunch') {
      onChangeConfig((c) => ({ ...c, time: '12:30', holidayMode: 'normal', manualDecisions: {} }));
    } else if (preset === 'night') {
      onChangeConfig((c) => ({ ...c, time: '20:00', holidayMode: 'normal', manualDecisions: {} }));
    } else if (preset === 'holiday') {
      onChangeConfig((c) => ({ ...c, time: '10:00', holidayMode: 'holiday', manualDecisions: {} }));
    }
  };

  const statusBadge = () => {
    switch (trace.finalStatus) {
      case 'transfer':
        return <span className="pill pill-ok" style={{ fontSize: 10 }}>상담사 전환</span>;
      case 'ended':
        return <span className="pill pill-muted" style={{ fontSize: 10 }}>통화 종료</span>;
      case 'link_scenario':
        return <span className="pill pill-chip" style={{ fontSize: 10 }}>타 시나리오 이동</span>;
      case 'waiting_input':
        return <span className="pill pill-warn" style={{ fontSize: 10 }}>입력 대기</span>;
      case 'dead_end':
        return <span className="pill pill-err" style={{ fontSize: 10 }}>분기 끊김</span>;
      case 'loop':
        return <span className="pill pill-err" style={{ fontSize: 10 }}>루프 감지</span>;
      default:
        return null;
    }
  };

  return (
    <aside
      style={{
        position: 'absolute',
        top: 50,
        left: 10,
        bottom: 54,
        width: 326,
        maxWidth: 'calc(100% - 24px)',
        zIndex: 24,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 13,
        background: 'var(--surface)',
        border: '1px solid color-mix(in srgb, var(--ok-fg) 38%, var(--border))',
        boxShadow: 'var(--shadow-modal)',
        overflow: 'hidden',
      }}
    >
      {/* Panel Header */}
      <div
        style={{
          padding: '9px 12px',
          background: 'var(--surface-alt)',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <PlayCircle size={15} style={{ color: 'var(--ok-fg)' }} />
          <span style={{ fontSize: 12.5, fontWeight: 800 }}>가상 콜 시뮬레이터</span>
          {statusBadge()}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 24, height: 24, border: 'none' }}
            title="선택 초기화"
            onClick={() => {
              stopSequential();
              onChangeConfig((c) => ({ ...c, dtmfSequence: '', manualDecisions: {} }));
            }}
          >
            <RotateCcw size={12} />
          </button>
          <button
            type="button"
            className="studio-btn is-sm is-icon"
            style={{ width: 24, height: 24, border: 'none' }}
            title="시뮬레이터 닫기"
            onClick={() => {
              stopSequential();
              onClose();
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Compact Test Conditions */}
      <div
        style={{
          padding: '9px 11px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          background: 'var(--surface)',
        }}
      >
        {/* Quick Time/Day Scenarios */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {[
            { id: 'weekday' as const, label: '평일 10:00' },
            { id: 'lunch' as const, label: '점심 12:30' },
            { id: 'night' as const, label: '야간 20:00' },
            { id: 'holiday' as const, label: '공휴일' },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              className="studio-btn is-sm"
              style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
              onClick={() => applyQuickPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Date & Time Row */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 102px', gap: 6 }}>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Calendar size={12} style={{ position: 'absolute', left: 8, color: 'var(--muted)', pointerEvents: 'none' }} />
            <input
              type="date"
              className="studio-input mono"
              style={{ width: '100%', height: 28, fontSize: 11.5, paddingLeft: 25, paddingRight: 6 }}
              value={config.date}
              onChange={(e) => onChangeConfig((c) => ({ ...c, date: e.target.value, manualDecisions: {} }))}
            />
          </div>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Clock size={12} style={{ position: 'absolute', left: 8, color: 'var(--muted)', pointerEvents: 'none' }} />
            <input
              type="time"
              className="studio-input mono"
              style={{ width: '100%', height: 28, fontSize: 11.5, paddingLeft: 24, paddingRight: 4 }}
              value={config.time}
              onChange={(e) => onChangeConfig((c) => ({ ...c, time: e.target.value, manualDecisions: {} }))}
            />
          </div>
        </div>

        {/* Holiday Mode Selector + Live Detected Day Pill */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
          <div style={{ display: 'flex', gap: 3 }}>
            {HOLIDAY_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                className={`studio-btn is-sm ${config.holidayMode === m.value ? 'is-primary' : ''}`}
                style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                onClick={() => onChangeConfig((c) => ({ ...c, holidayMode: m.value, manualDecisions: {} }))}
              >
                {m.label}
              </button>
            ))}
          </div>
          <span
            className="pill pill-muted"
            style={{ fontSize: 10, padding: '1px 6px', maxWidth: 118, overflow: 'hidden', textOverflow: 'ellipsis' }}
            title={
              trace.dayInfo.source === 'oracle'
                ? `Oracle 휴일 DB 일치: ${trace.dayInfo.label}`
                : oracleHolidayLoaded
                ? trace.dayInfo.label
                : trace.dayInfo.label
            }
          >
            {trace.dayInfo.label}
          </span>
        </div>

        {/* DNIS row (shown cleanly only when scenario uses FLOWDNIS) */}
        {dnisCandidates.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--muted)', width: 38 }}>DNIS</span>
              <input
                type="text"
                className="studio-input mono"
                style={{ flex: 1, height: 26, fontSize: 11.5 }}
                placeholder="착신번호 (비우면 이외)"
                value={config.dnis}
                onChange={(e) => onChangeConfig((c) => ({ ...c, dnis: e.target.value, manualDecisions: {} }))}
              />
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingLeft: 44 }}>
              {dnisCandidates.slice(0, 6).map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`studio-btn is-sm mono ${config.dnis === d ? 'is-primary' : ''}`}
                  style={{ height: 20, padding: '0 6px', fontSize: 10 }}
                  onClick={() => onChangeConfig((c) => ({ ...c, dnis: c.dnis === d ? '' : d, manualDecisions: {} }))}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* DTMF Pre-input + Sequential Audio Play Button */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="text"
            className="studio-input mono"
            style={{ flex: 1, height: 26, fontSize: 11.5 }}
            placeholder="DTMF 키 순서 (예: 1,2)"
            value={config.dtmfSequence}
            onChange={(e) => onChangeConfig((c) => ({ ...c, dtmfSequence: e.target.value, manualDecisions: {} }))}
          />
          {trace.allPlayableVoices.length > 0 && (
            <button
              type="button"
              className={`studio-btn is-sm ${seqPlayingIdx !== null ? '' : 'is-primary'}`}
              style={{ height: 26, padding: '0 8px', fontSize: 11, flexShrink: 0 }}
              onClick={() => {
                if (seqPlayingIdx !== null) stopSequential();
                else playVoiceAtQueueIndex(0);
              }}
              title="시뮬레이션 경로의 음성 멘트를 순서대로 연속 재생"
            >
              {seqPlayingIdx !== null ? (
                <>
                  <Square size={10} fill="currentColor" />
                  정지
                </>
              ) : (
                <>
                  <Volume2 size={12} />
                  멘트 ({trace.allPlayableVoices.length})
                </>
              )}
            </button>
          )}
        </div>

        {seqError && (
          <div style={{ fontSize: 10.5, color: 'var(--warn-fg)' }}>{seqError}</div>
        )}
      </div>

      {/* Step-by-Step Trace Timeline */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {trace.steps.map((st) => {
          const isFocused = activeStepIndex === st.stepIndex;
          const isSpeakingThis =
            seqPlayingIdx !== null && trace.allPlayableVoices[seqPlayingIdx]?.stepIndex === st.stepIndex;

          return (
            <div
              key={`${st.stepIndex}-${st.node.key}`}
              onClick={() => onFocusStep(st.stepIndex, st.node.key)}
              style={{
                padding: '7px 9px',
                borderRadius: 10,
                background: isSpeakingThis || isFocused ? 'var(--chip-bg)' : 'var(--surface-alt)',
                border: `1.5px solid ${
                  isSpeakingThis
                    ? 'var(--ok-fg)'
                    : isFocused
                    ? 'var(--primary)'
                    : st.status === 'waiting_input'
                    ? 'var(--warn-border)'
                    : st.status === 'dead_end' || st.status === 'loop'
                    ? 'var(--err-border)'
                    : 'var(--border)'
                }`,
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span
                    className="mono"
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 999,
                      background: isSpeakingThis ? 'var(--ok-fg)' : 'var(--primary)',
                      color: '#fff',
                      fontSize: 10,
                      fontWeight: 800,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {st.stepIndex}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {st.node.kind_label}
                  </span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    #{st.node.key}
                  </span>
                </div>
                {st.status === 'transfer' && <PhoneForwarded size={12} style={{ color: 'var(--ok-fg)' }} />}
                {st.status === 'ended' && <PhoneOff size={12} style={{ color: 'var(--muted)' }} />}
                {st.status === 'link_scenario' && <ExternalLink size={12} style={{ color: 'var(--primary)' }} />}
              </div>

              {st.node.memo && (
                <div style={{ fontSize: 11, color: 'var(--text)', fontWeight: 600, paddingLeft: 25 }}>
                  {st.node.memo}
                </div>
              )}

              {/* Playable voice prompts on this step */}
              {st.voices.length > 0 && (
                <div style={{ paddingLeft: 25, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {st.voices.map((v, vi) => (
                    <button
                      key={`${v.file_path}-${vi}`}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        stopSequential();
                        onPlaySingleVoice(v.file_path, v.script_text, v.record_file_code);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 7px',
                        borderRadius: 7,
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--text)',
                        fontSize: 10.5,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                      title={v.file_path}
                    >
                      <Play size={10} fill="currentColor" style={{ color: 'var(--primary)', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                        {v.script_text || v.file_path.split('/').pop()}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Transition reason */}
              <div
                style={{
                  fontSize: 11,
                  paddingLeft: 25,
                  color:
                    st.status === 'dead_end' || st.status === 'loop'
                      ? 'var(--err-fg)'
                      : st.status === 'waiting_input'
                      ? 'var(--warn-fg)'
                      : 'var(--muted)',
                  fontWeight: st.status === 'waiting_input' || st.status === 'dead_end' ? 700 : 500,
                }}
              >
                {st.reason}
              </div>

              {/* Interactive Keypad / Condition Branch Picker */}
              {st.status === 'waiting_input' && st.availableChoices && st.availableChoices.length > 0 && (
                <div
                  style={{
                    paddingLeft: 25,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    marginTop: 2,
                  }}
                >
                  {st.availableChoices.map((ch) => (
                    <button
                      key={ch.edge.id}
                      type="button"
                      className="studio-btn is-sm"
                      style={{
                        justifyContent: 'space-between',
                        height: 'auto',
                        padding: '5px 8px',
                        fontSize: 11,
                        textAlign: 'left',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onChangeConfig((c) => ({
                          ...c,
                          manualDecisions: { ...c.manualDecisions, [st.decisionKey]: ch.edge.id },
                        }));
                      }}
                    >
                      <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{ch.label}</span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10,
                          color: 'var(--muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: 135,
                        }}
                      >
                        → {ch.targetSummary}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Compact Summary Footer */}
      <div
        style={{
          padding: '7px 11px',
          borderTop: '1px solid var(--border)',
          background: 'var(--surface-alt)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 11,
          color: 'var(--muted)',
        }}
      >
        <span className="mono">
          경로 {trace.steps.length}단계 · 멘트 {trace.allPlayableVoices.length}건
        </span>
        {Object.keys(config.manualDecisions).length > 0 && (
          <button
            type="button"
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--primary)',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              padding: 0,
            }}
            onClick={() => onChangeConfig((c) => ({ ...c, manualDecisions: {} }))}
          >
            분기 선택 리셋
          </button>
        )}
      </div>
    </aside>
  );
};
