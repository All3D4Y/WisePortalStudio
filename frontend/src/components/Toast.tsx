import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, X, XCircle } from 'lucide-react';

type ToastTone = 'ok' | 'warn' | 'err';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  push: (tone: ToastTone, message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({ push: () => {} });

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const push = useCallback((tone: ToastTone, message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems((prev) => [...prev.slice(-3), { id, tone, message }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, 3800);
  }, []);

  const dismiss = (id: number) => setItems((prev) => prev.filter((x) => x.id !== id));
  const ctxValue = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={ctxValue}>
      {children}
      <div
        style={{
          position: 'fixed',
          right: 18,
          bottom: 18,
          zIndex: 1200,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          maxWidth: 380,
        }}
      >
        {items.map((it) => {
          const palette =
            it.tone === 'ok'
              ? { bg: 'var(--ok-bg)', fg: 'var(--ok-fg)', border: 'var(--ok-border)', Icon: CheckCircle2 }
              : it.tone === 'warn'
              ? { bg: 'var(--warn-bg)', fg: 'var(--warn-fg)', border: 'var(--warn-border)', Icon: AlertTriangle }
              : { bg: 'var(--err-bg)', fg: 'var(--err-fg)', border: 'var(--err-border)', Icon: XCircle };
          const Icon = palette.Icon;
          return (
            <div
              key={it.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                padding: '10px 12px',
                borderRadius: 11,
                background: palette.bg,
                color: palette.fg,
                border: `1px solid ${palette.border}`,
                boxShadow: 'var(--shadow-card)',
                fontWeight: 600,
                fontSize: 12.5,
              }}
            >
              <Icon size={16} style={{ flexShrink: 0 }} />
              <span style={{ flex: 1, lineHeight: 1.35 }}>{it.message}</span>
              <button
                type="button"
                onClick={() => dismiss(it.id)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: palette.fg,
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                }}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = () => useContext(ToastContext);
