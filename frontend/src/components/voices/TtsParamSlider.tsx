import React, { useEffect, useState } from 'react';

export interface TtsParamSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  decimals: number;
  maxDecimals?: number;
  suffix?: string;
  showPlus?: boolean;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  onChange: (next: number) => void;
}

function roundTo(val: number, places: number): number {
  const f = Math.pow(10, places);
  const rounded = Math.round(val * f) / f;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatParamValue(
  val: number,
  decimals: number,
  maxDecimals: number,
  showPlus: boolean
): string {
  const safe = roundTo(val, maxDecimals);
  // Show at least `decimals` digits, but keep finer precision up to `maxDecimals` when entered
  let str = safe.toFixed(maxDecimals);
  while (maxDecimals > decimals && str.includes('.') && str.endsWith('0')) {
    const frac = str.split('.')[1] || '';
    if (frac.length <= decimals) break;
    str = str.slice(0, -1);
  }
  if (showPlus && safe > 0) return `+${str}`;
  return str;
}

export const TtsParamSlider: React.FC<TtsParamSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  decimals,
  maxDecimals = decimals,
  suffix,
  showPlus = false,
  disabled = false,
  compact = false,
  ariaLabel,
  onChange,
}) => {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => formatParamValue(value, decimals, maxDecimals, showPlus));

  useEffect(() => {
    if (!focused) {
      setDraft(formatParamValue(value, decimals, maxDecimals, showPlus));
    }
  }, [value, focused, decimals, maxDecimals, showPlus]);

  const clamped = Math.max(min, Math.min(max, value));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;

  const commitDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/x$/i, '');
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || cleaned === '' || cleaned === '-' || cleaned === '+' || cleaned === '.') {
      setDraft(formatParamValue(value, decimals, maxDecimals, showPlus));
      return;
    }
    const next = roundTo(Math.max(min, Math.min(max, parsed)), maxDecimals);
    onChange(next);
    setDraft(formatParamValue(next, decimals, maxDecimals, showPlus));
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 5 : 6,
        opacity: disabled ? 0.45 : 1,
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          minWidth: 0,
        }}
      >
        <span
          style={{
            fontSize: compact ? 10.5 : 11.5,
            color: 'var(--muted)',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {label}
        </span>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            flexShrink: 0,
          }}
        >
          <input
            type="text"
            inputMode="decimal"
            data-esc-self="true"
            aria-label={`${ariaLabel || label} 직접 입력`}
            title={`${min} ~ ${max} 직접 입력 (↑/↓ ${step} 단위, Shift+↑/↓ ${(step * 10).toFixed(Math.max(0, decimals - 1))} 단위)`}
            disabled={disabled}
            className="studio-input mono"
            value={draft}
            style={{
              width: compact ? 50 : 62,
              height: compact ? 22 : 25,
              padding: compact ? '0 5px' : '0 7px',
              fontSize: compact ? 10.5 : 11.5,
              fontWeight: 700,
              textAlign: 'right',
              borderRadius: 6,
            }}
            onFocus={(e) => {
              setFocused(true);
              e.currentTarget.select();
            }}
            onChange={(e) => {
              const raw = e.target.value;
              // Allow intermediate typing states like "", "-", "+", "1.", "-0."
              if (!/^[+-]?\d*\.?\d*$/.test(raw.trim())) return;
              setDraft(raw);
              const parsed = Number(raw.trim());
              if (Number.isFinite(parsed) && raw.trim() !== '' && raw.trim() !== '-' && raw.trim() !== '+' && raw.trim() !== '.') {
                if (parsed >= min && parsed <= max) {
                  onChange(roundTo(parsed, maxDecimals));
                }
              }
            }}
            onBlur={() => {
              setFocused(false);
              commitDraft(draft);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitDraft(draft);
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDraft(formatParamValue(value, decimals, maxDecimals, showPlus));
                e.currentTarget.blur();
              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
                const next = roundTo(Math.max(min, Math.min(max, value + delta)), maxDecimals);
                onChange(next);
                setDraft(formatParamValue(next, decimals, maxDecimals, showPlus));
              }
            }}
          />
          {suffix && (
            <span
              className="mono"
              style={{
                fontSize: compact ? 10.5 : 11.5,
                fontWeight: 700,
                color: 'var(--muted)',
                userSelect: 'none',
              }}
            >
              {suffix}
            </span>
          )}
        </div>
      </div>

      <input
        type="range"
        aria-label={ariaLabel || label}
        className={`studio-range${compact ? ' is-compact' : ''}`}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={disabled ? (min <= 0 && max >= 0 ? 0 : clamped) : clamped}
        onChange={(e) => {
          const next = roundTo(parseFloat(e.target.value), maxDecimals);
          onChange(next);
        }}
        style={{ '--range-pct': `${pct}%` } as React.CSSProperties}
      />
    </div>
  );
};
