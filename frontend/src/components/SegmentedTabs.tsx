import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedTabItem<T extends string> {
  value: T;
  label: React.ReactNode;
  title?: string;
  disabled?: boolean;
}

interface SegmentedTabsProps<T extends string> {
  value: T;
  onChange: (next: T) => void;
  items: SegmentedTabItem<T>[];
  className?: string;
  tone?: 'primary' | 'oxe';
  ariaLabel?: string;
}

export function SegmentedTabs<T extends string>({
  value,
  onChange,
  items,
  className = '',
  tone = 'primary',
  ariaLabel,
}: SegmentedTabsProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const [animateThumb, setAnimateThumb] = useState(false);

  const measureThumb = useCallback(() => {
    const activeBtn = btnRefs.current[value];
    if (!activeBtn) {
      setThumb(null);
      return;
    }
    setThumb({ left: activeBtn.offsetLeft, width: activeBtn.offsetWidth });
  }, [value]);

  useLayoutEffect(() => {
    measureThumb();
  }, [measureThumb, items]);

  useEffect(() => {
    if (animateThumb) return;
    const raf = window.requestAnimationFrame(() => setAnimateThumb(true));
    return () => window.cancelAnimationFrame(raf);
  }, [animateThumb]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureThumb());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureThumb]);

  return (
    <div ref={trackRef} role="tablist" aria-label={ariaLabel} className={`segmented ${className}`.trim()}>
      {thumb && (
        <span
          aria-hidden="true"
          className={`segmented-thumb${animateThumb ? ' is-animated' : ''}${tone === 'oxe' ? ' is-oxe' : ''}`}
          style={{ width: `${thumb.width}px`, transform: `translateX(${thumb.left}px)` }}
        />
      )}
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              btnRefs.current[item.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            title={item.title}
            className={`segmented-btn${active ? ' active' : ''}`}
            onClick={() => {
              if (!item.disabled) onChange(item.value);
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
