import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Braces, Search, X } from 'lucide-react';

export interface MasterVariableItem {
  name: string;
  type?: string;
  length?: number | string;
  desc?: string;
}

export interface VariableInputProps {
  value: string;
  onChange: (next: string) => void;
  onCommit?: (next: string) => void;
  variables: MasterVariableItem[];
  siteName?: string;
  mode?: 'identifier' | 'expression';
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  inputRef?: React.RefObject<HTMLInputElement>;
  style?: React.CSSProperties;
  inputStyle?: React.CSSProperties;
}

const IDENT_END_RE = /[A-Za-z0-9_$가-힣]+$/;
const IDENT_START_RE = /^[A-Za-z0-9_$가-힣]*/;

function extractActiveToken(text: string, caret: number): {
  insideString: boolean;
  start: number;
  end: number;
  token: string;
} {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);

  // Detect whether caret is inside a single- or double-quoted literal
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < before.length; i += 1) {
    const ch = before[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    }
  }
  if (quote) {
    return { insideString: true, start: safeCaret, end: safeCaret, token: '' };
  }

  const mBefore = before.match(IDENT_END_RE);
  const start = mBefore ? safeCaret - mBefore[0].length : safeCaret;
  const after = text.slice(safeCaret);
  const mAfter = after.match(IDENT_START_RE);
  const end = safeCaret + (mAfter ? mAfter[0].length : 0);
  return {
    insideString: false,
    start,
    end,
    token: text.slice(start, safeCaret),
  };
}

function rankVariables(items: MasterVariableItem[], query: string, limit = 80): MasterVariableItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, limit);

  const prefix: MasterVariableItem[] = [];
  const nameSub: MasterVariableItem[] = [];
  const descSub: MasterVariableItem[] = [];

  for (const item of items) {
    const n = item.name.toLowerCase();
    const d = (item.desc || '').toLowerCase();
    if (n.startsWith(q)) prefix.push(item);
    else if (n.includes(q)) nameSub.push(item);
    else if (d.includes(q)) descSub.push(item);
  }
  return [...prefix, ...nameSub, ...descSub].slice(0, limit);
}

function renderHighlighted(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark
        style={{
          background: 'color-mix(in srgb, var(--primary) 18%, transparent)',
          color: 'var(--primary)',
          fontWeight: 800,
          borderRadius: 3,
          padding: '0 1px',
        }}
      >
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
    </>
  );
}

function formatTypeBadge(v: MasterVariableItem): string {
  const t = (v.type || '').trim();
  const len = v.length != null && String(v.length).trim() !== '' && String(v.length) !== '0' ? String(v.length) : '';
  if (t && len) return `${t}(${len})`;
  return t || len;
}

export const VariableInput: React.FC<VariableInputProps> = ({
  value,
  onChange,
  onCommit,
  variables,
  siteName,
  mode = 'identifier',
  placeholder,
  disabled = false,
  autoFocus = false,
  inputRef: externalRef,
  style,
  inputStyle,
}) => {
  const internalRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef || internalRef;
  const wrapRef = useRef<HTMLDivElement>(null);
  const acListRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);

  const [caret, setCaret] = useState<number>(value.length);
  const [acOpen, setAcOpen] = useState(false);
  const [acManual, setAcManual] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [anchorPos, setAnchorPos] = useState<{
    left: number;
    top: number;
    width: number;
    openUp: boolean;
  }>({ left: 0, top: 0, width: 260, openUp: false });

  // Deduplicate variables by name while keeping richest metadata
  const uniqueVars = useMemo(() => {
    const map = new Map<string, MasterVariableItem>();
    for (const v of variables) {
      const name = (v.name || '').trim();
      if (!name) continue;
      const prev = map.get(name);
      if (!prev || (!prev.desc && v.desc)) {
        map.set(name, { ...v, name });
      }
    }
    return Array.from(map.values());
  }, [variables]);

  const tokenInfo = useMemo(() => {
    if (mode === 'identifier') {
      return { insideString: false, start: 0, end: value.length, token: value.trim() };
    }
    return extractActiveToken(value, caret);
  }, [mode, value, caret]);

  const acMatches = useMemo(() => {
    if (!acOpen || uniqueVars.length === 0) return [];
    if (mode === 'expression' && tokenInfo.insideString && !acManual) return [];
    const q = tokenInfo.token;
    if (!q && !acManual) return [];
    const ranked = rankVariables(uniqueVars, q, 30);
    // Avoid keeping popup open when the only match is already typed verbatim (unless manually opened)
    if (!acManual && ranked.length === 1 && ranked[0].name === q) return [];
    return ranked;
  }, [acOpen, uniqueVars, mode, tokenInfo, acManual]);

  const pickerMatches = useMemo(
    () => rankVariables(uniqueVars, pickerQuery, 200),
    [uniqueVars, pickerQuery]
  );

  useEffect(() => {
    setAcIndex(0);
  }, [tokenInfo.token, acOpen]);

  // Keep highlighted autocomplete row scrolled into view
  useEffect(() => {
    if (!acOpen || !acListRef.current) return;
    const activeEl = acListRef.current.querySelector<HTMLElement>(`[data-ac-idx="${acIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [acIndex, acOpen]);

  const updatePosition = useCallback((desiredWidth: number, estimatedHeight: number) => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(rect.width, desiredWidth), vw - 20);
    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUp = spaceBelow < Math.min(estimatedHeight, 210) && spaceAbove > spaceBelow;
    const left = Math.max(10, Math.min(rect.left, vw - width - 10));
    const top = openUp ? Math.max(10, rect.top - 6) : Math.min(vh - 10, rect.bottom + 4);
    setAnchorPos({ left, top, width, openUp });
  }, []);

  useLayoutEffect(() => {
    if (!acOpen && !pickerOpen) return;
    const recompute = () => updatePosition(pickerOpen ? 308 : 272, pickerOpen ? 310 : 230);
    recompute();
    window.addEventListener('resize', recompute);
    window.addEventListener('scroll', recompute, true);
    return () => {
      window.removeEventListener('resize', recompute);
      window.removeEventListener('scroll', recompute, true);
    };
  }, [acOpen, pickerOpen, updatePosition]);

  // Focus picker search input when opened
  useEffect(() => {
    if (!pickerOpen) return;
    const id = window.setTimeout(() => pickerSearchRef.current?.focus(), 10);
    return () => window.clearTimeout(id);
  }, [pickerOpen]);

  // Close picker on outside click & Escape (capture so parent modals/inline popups stay open!)
  useEffect(() => {
    if (!pickerOpen && !acOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t)) return;
      if (pickerRef.current?.contains(t)) return;
      if (acListRef.current?.contains(t)) return;
      setPickerOpen(false);
      setAcOpen(false);
      setAcManual(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        if (pickerOpen || (acOpen && acMatches.length > 0)) {
          e.preventDefault();
          e.stopPropagation();
          setPickerOpen(false);
          setAcOpen(false);
          setAcManual(false);
          inputRef.current?.focus();
        }
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [pickerOpen, acOpen, acMatches.length, inputRef]);

  const applyVariable = useCallback(
    (varName: string, fromPicker = false) => {
      let nextVal = varName;
      let nextCaret = varName.length;
      if (mode === 'expression') {
        const curCaret = inputRef.current?.selectionStart ?? caret;
        const tok = extractActiveToken(value, curCaret);
        if (!tok.insideString && tok.token.length > 0 && !fromPicker) {
          nextVal = value.slice(0, tok.start) + varName + value.slice(tok.end);
          nextCaret = tok.start + varName.length;
        } else if (!tok.insideString && tok.token.length > 0 && fromPicker) {
          nextVal = value.slice(0, tok.start) + varName + value.slice(tok.end);
          nextCaret = tok.start + varName.length;
        } else {
          const safePos = Math.max(0, Math.min(curCaret, value.length));
          const selEnd = inputRef.current?.selectionEnd ?? safePos;
          nextVal = value.slice(0, safePos) + varName + value.slice(Math.max(safePos, selEnd));
          nextCaret = safePos + varName.length;
        }
      }
      onChange(nextVal);
      setCaret(nextCaret);
      setAcOpen(false);
      setAcManual(false);
      setPickerOpen(false);
      if (mode === 'identifier') {
        onCommit?.(nextVal);
      }
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          try {
            el.setSelectionRange(nextCaret, nextCaret);
          } catch {
            // ignore unsupported input types
          }
        }
      });
    },
    [mode, value, caret, onChange, onCommit, inputRef]
  );

  const syncCaret = () => {
    const pos = inputRef.current?.selectionStart;
    if (typeof pos === 'number') setCaret(pos);
  };

  const hasVars = uniqueVars.length > 0;
  const showAutocomplete = !disabled && acOpen && !pickerOpen && acMatches.length > 0;

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        width: '100%',
        minWidth: 0,
        ...style,
      }}
    >
      <input
        ref={inputRef}
        type="text"
        className="studio-input mono"
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        style={{
          width: '100%',
          minWidth: 0,
          paddingRight: !disabled && hasVars ? 30 : undefined,
          ...inputStyle,
        }}
        onChange={(e) => {
          const next = e.target.value;
          const pos = e.target.selectionStart ?? next.length;
          onChange(next);
          setCaret(pos);
          if (hasVars) {
            if (mode === 'identifier') {
              setAcOpen(next.trim().length > 0);
              setAcManual(false);
            } else {
              const tok = extractActiveToken(next, pos);
              setAcOpen(!tok.insideString && tok.token.length > 0);
              setAcManual(false);
            }
          }
        }}
        onClick={() => {
          syncCaret();
        }}
        onKeyUp={(e) => {
          if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
            syncCaret();
          }
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          // Ctrl+Space opens IDE autocomplete anywhere (VS Code style)
          if (e.ctrlKey && e.code === 'Space') {
            e.preventDefault();
            syncCaret();
            if (hasVars) {
              setPickerOpen(false);
              setAcManual(true);
              setAcOpen(true);
            }
            return;
          }
          if (showAutocomplete) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAcIndex((prev) => (prev + 1) % acMatches.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAcIndex((prev) => (prev - 1 + acMatches.length) % acMatches.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              const hit = acMatches[acIndex];
              if (hit) {
                e.preventDefault();
                e.stopPropagation();
                applyVariable(hit.name, false);
                return;
              }
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setAcOpen(false);
              setAcManual(false);
              return;
            }
          }
        }}
        onBlur={() => {
          syncCaret();
          setAcOpen(false);
          setAcManual(false);
          onCommit?.(value);
        }}
      />

      {/* Trailing {x} Variable List Picker Button */}
      {!disabled && hasVars && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="변수 목록 열기"
          title={`변수 목록 (${uniqueVars.length}개) · 입력 중 Ctrl+Space 자동완성`}
          onMouseDown={(e) => {
            // Keep input caret position intact before opening picker
            syncCaret();
            e.preventDefault();
          }}
          onClick={() => {
            setAcOpen(false);
            setAcManual(false);
            setPickerQuery('');
            setPickerOpen((v) => !v);
          }}
          style={{
            position: 'absolute',
            right: 4,
            top: '50%',
            transform: 'translateY(-50%)',
            width: 22,
            height: 22,
            borderRadius: 6,
            border: pickerOpen ? '1px solid var(--primary)' : '1px solid transparent',
            background: pickerOpen ? 'var(--chip-bg)' : 'transparent',
            color: pickerOpen ? 'var(--primary)' : 'var(--muted)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            padding: 0,
            transition: 'color 120ms ease, background-color 120ms ease',
          }}
        >
          <Braces size={12.5} />
        </button>
      )}

      {/* 1. IDE Typing Autocomplete Dropdown (Portaled to body) */}
      {showAutocomplete &&
        createPortal(
          <div
            ref={acListRef}
            data-var-picker-portal="true"
            role="listbox"
            aria-label="변수 자동완성"
            style={{
              position: 'fixed',
              left: anchorPos.left,
              top: anchorPos.openUp ? undefined : anchorPos.top,
              bottom: anchorPos.openUp ? window.innerHeight - anchorPos.top : undefined,
              width: anchorPos.width,
              maxHeight: 236,
              overflowY: 'auto',
              padding: 4,
              borderRadius: 10,
              background: 'var(--surface)',
              border: '1px solid color-mix(in srgb, var(--primary) 42%, var(--border))',
              boxShadow: 'var(--shadow-modal)',
              zIndex: 1300,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            {acMatches.map((item, idx) => {
              const active = idx === acIndex;
              const typeBadge = formatTypeBadge(item);
              return (
                <button
                  key={item.name}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-ac-idx={idx}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyVariable(item.name, false);
                  }}
                  onMouseEnter={() => setAcIndex(idx)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 7,
                    border: 'none',
                    background: active ? 'var(--chip-bg)' : 'transparent',
                    color: active ? 'var(--chip-fg)' : 'var(--text)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontFamily: 'inherit',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          width: 15,
                          height: 15,
                          borderRadius: 4,
                          background: active ? 'var(--primary)' : 'var(--surface-alt)',
                          color: active ? '#ffffff' : 'var(--primary)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        x
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {renderHighlighted(item.name, tokenInfo.token)}
                      </span>
                    </div>
                    {item.desc && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: 'var(--muted)',
                          paddingLeft: 20,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          marginTop: 1,
                        }}
                      >
                        {renderHighlighted(item.desc, tokenInfo.token)}
                      </div>
                    )}
                  </div>
                  {typeBadge && (
                    <span
                      className="mono"
                      style={{
                        fontSize: 10,
                        color: 'var(--muted)',
                        flexShrink: 0,
                      }}
                    >
                      {typeBadge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}

      {/* 2. Clickable Group Variable List Picker Popover (Portaled to body) */}
      {pickerOpen &&
        createPortal(
          <div
            ref={pickerRef}
            data-var-picker-portal="true"
            role="dialog"
            aria-label="변수 목록 선택"
            style={{
              position: 'fixed',
              left: anchorPos.left,
              top: anchorPos.openUp ? undefined : anchorPos.top,
              bottom: anchorPos.openUp ? window.innerHeight - anchorPos.top : undefined,
              width: anchorPos.width,
              maxHeight: 330,
              borderRadius: 12,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--shadow-modal)',
              zIndex: 1300,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* Header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '7px 10px',
                background: 'var(--surface-alt)',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <Braces size={12} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 800,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {siteName ? `${siteName} 변수` : '변수 목록'}
                </span>
                <span className="pill pill-muted mono" style={{ fontSize: 10, padding: '0 5px' }}>
                  {pickerMatches.length}
                </span>
              </div>
              <button
                type="button"
                className="studio-btn is-sm is-icon"
                style={{ width: 20, height: 20, border: 'none' }}
                onClick={() => setPickerOpen(false)}
                aria-label="변수 목록 닫기"
              >
                <X size={12} />
              </button>
            </div>

            {/* Filter Input */}
            <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ position: 'relative' }}>
                <Search size={12} style={{ position: 'absolute', left: 8, top: 8, color: 'var(--muted)' }} />
                <input
                  ref={pickerSearchRef}
                  type="text"
                  className="studio-input"
                  style={{ width: '100%', height: 28, fontSize: 11.5, paddingLeft: 26 }}
                  placeholder="변수명 · 설명 검색"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && pickerMatches.length > 0) {
                      e.preventDefault();
                      applyVariable(pickerMatches[0].name, true);
                    }
                  }}
                />
              </div>
            </div>

            {/* Scrollable Variable Rows */}
            <div style={{ flex: 1, overflowY: 'auto', padding: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
              {pickerMatches.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 11.5, color: 'var(--muted)' }}>
                  일치하는 변수가 없습니다.
                </div>
              ) : (
                pickerMatches.map((item) => {
                  const typeBadge = formatTypeBadge(item);
                  return (
                    <button
                      key={item.name}
                      type="button"
                      className="ctx-menu-item"
                      onClick={() => applyVariable(item.name, true)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 7,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontFamily: 'inherit',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          className="mono"
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {renderHighlighted(item.name, pickerQuery)}
                        </div>
                        {item.desc && (
                          <div
                            style={{
                              fontSize: 10.5,
                              color: 'var(--muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              marginTop: 1,
                            }}
                          >
                            {renderHighlighted(item.desc, pickerQuery)}
                          </div>
                        )}
                      </div>
                      {typeBadge && (
                        <span className="pill pill-muted mono" style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}>
                          {typeBadge}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
