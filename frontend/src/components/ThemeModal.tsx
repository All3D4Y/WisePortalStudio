import React from 'react';
import { Check, Moon, Palette, Sun, X } from 'lucide-react';
import { STUDIO_THEME_FAMILIES, useTheme } from '../context/ThemeContext';

interface ThemeModalProps {
  open: boolean;
  onClose: () => void;
}

export const ThemeModal: React.FC<ThemeModalProps> = ({ open, onClose }) => {
  const { familyId, isDark, setThemeFamily, toggleLightDark } = useTheme();
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
            <Palette size={16} style={{ color: 'var(--primary)' }} />
            테마 설정
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="studio-btn is-sm" onClick={toggleLightDark}>
              {isDark ? <Sun size={14} /> : <Moon size={14} />}
              {isDark ? '라이트 모드' : '다크 모드'}
            </button>
            <button type="button" className="studio-btn is-icon" onClick={onClose} aria-label="닫기">
              <X size={15} />
            </button>
          </div>
        </div>
        <div className="modal-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            {STUDIO_THEME_FAMILIES.map((fam) => {
              const active = fam.familyId === familyId;
              const sw = isDark ? fam.swatches.dark : fam.swatches.light;
              return (
                <button
                  key={fam.familyId}
                  type="button"
                  onClick={() => setThemeFamily(fam.familyId)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '11px 12px',
                    borderRadius: 11,
                    border: active ? '2px solid var(--primary)' : '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                    color: 'var(--text)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      {fam.name}
                      {fam.isDefault && (
                        <span className="pill pill-chip" style={{ marginLeft: 6, fontSize: 10 }}>
                          기본
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 5, marginTop: 7 }}>
                      {[sw.bg, sw.surface, sw.primary, sw.accent].map((hex, i) => (
                        <span
                          key={i}
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 6,
                            background: hex,
                            border: '1px solid var(--border)',
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  {active && <Check size={16} style={{ color: 'var(--primary)' }} />}
                </button>
              );
            })}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="studio-btn is-primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
