import React, { createContext, useContext, useEffect, useState } from 'react';

export interface ThemeFamily {
  familyId: string;
  name: string;
  isDefault?: boolean;
  lightId: string;
  darkId: string;
  swatches: {
    light: { bg: string; surface: string; primary: string; accent: string };
    dark: { bg: string; surface: string; primary: string; accent: string };
  };
}

export interface ThemeOption {
  id: string;
  familyId: string;
  label: string;
  isDark: boolean;
}

export const STUDIO_THEME_FAMILIES: ThemeFamily[] = [
  {
    familyId: 'soft-violet',
    name: 'Soft Violet',
    isDefault: true,
    lightId: 'antigravity-light',
    darkId: 'antigravity-dark',
    swatches: {
      light: { bg: '#F3F4FA', surface: '#FFFFFF', primary: '#5B4EF5', accent: '#0EA5A4' },
      dark: { bg: '#0D0F18', surface: '#181B2C', primary: '#7265FF', accent: '#14B8A6' },
    },
  },
  {
    familyId: 'ocean-blue',
    name: 'Ocean Blue',
    lightId: 'ocean-blue-light',
    darkId: 'ocean-blue-dark',
    swatches: {
      light: { bg: '#EFF4FA', surface: '#FFFFFF', primary: '#1D6FE8', accent: '#0284C7' },
      dark: { bg: '#0E131D', surface: '#182131', primary: '#3B82F6', accent: '#38BDF8' },
    },
  },
  {
    familyId: 'emerald-green',
    name: 'Emerald Green',
    lightId: 'emerald-green-light',
    darkId: 'emerald-green-dark',
    swatches: {
      light: { bg: '#EFF6F3', surface: '#FFFFFF', primary: '#059669', accent: '#0D9488' },
      dark: { bg: '#0C1613', surface: '#162621', primary: '#10B981', accent: '#2DD4BF' },
    },
  },
  {
    familyId: 'slate-gray',
    name: 'Slate Gray',
    lightId: 'slate-gray-light',
    darkId: 'slate-gray-dark',
    swatches: {
      light: { bg: '#ECEEF2', surface: '#FFFFFF', primary: '#4A5568', accent: '#64748B' },
      dark: { bg: '#1B1E24', surface: '#262B34', primary: '#6E7B91', accent: '#94A3B8' },
    },
  },
  {
    familyId: 'vivid-violet',
    name: 'Vivid Violet',
    lightId: 'vivid-violet-light',
    darkId: 'vivid-violet-dark',
    swatches: {
      light: { bg: '#F5F0FA', surface: '#FFFFFF', primary: '#8932EA', accent: '#D946EF' },
      dark: { bg: '#1E1D29', surface: '#282738', primary: '#9D4EDD', accent: '#E879F9' },
    },
  },
  {
    familyId: 'warm-amber',
    name: 'Warm Amber',
    lightId: 'warm-amber-light',
    darkId: 'warm-amber-dark',
    swatches: {
      light: { bg: '#F5EEDB', surface: '#FFFDF6', primary: '#B45309', accent: '#0F766E' },
      dark: { bg: '#17130E', surface: '#231D15', primary: '#B85D09', accent: '#2AA198' },
    },
  },
];

export const STUDIO_THEMES: ThemeOption[] = STUDIO_THEME_FAMILIES.flatMap((fam) => [
  { id: fam.lightId, familyId: fam.familyId, label: `${fam.name} Light${fam.isDefault ? ' (기본)' : ''}`, isDark: false },
  { id: fam.darkId, familyId: fam.familyId, label: `${fam.name} Dark`, isDark: true },
]);

export const DEFAULT_THEME_ID = 'antigravity-light';
const THEME_STORAGE_KEY = `wise_ivr_studio_theme:${window.location.origin}`;

function resolveThemeId(raw?: string | null): string {
  if (!raw) return DEFAULT_THEME_ID;
  return STUDIO_THEMES.some((t) => t.id === raw) ? raw : DEFAULT_THEME_ID;
}

interface ThemeContextValue {
  themeId: string;
  familyId: string;
  themeLabel: string;
  isDark: boolean;
  setThemeId: (id: string) => void;
  setThemeFamily: (familyId: string, darkOverride?: boolean) => void;
  toggleLightDark: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  themeId: DEFAULT_THEME_ID,
  familyId: 'soft-violet',
  themeLabel: 'Soft Violet Light (기본)',
  isDark: false,
  setThemeId: () => {},
  setThemeFamily: () => {},
  toggleLightDark: () => {},
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [themeId, setThemeIdState] = useState<string>(() => resolveThemeId(localStorage.getItem(THEME_STORAGE_KEY)));
  const current = STUDIO_THEMES.find((t) => t.id === themeId) || STUDIO_THEMES[0];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', current.id);
    document.documentElement.setAttribute('data-color-mode', current.isDark ? 'dark' : 'light');
    localStorage.setItem(THEME_STORAGE_KEY, current.id);
  }, [current.id, current.isDark]);

  const setThemeId = (id: string) => setThemeIdState(resolveThemeId(id));

  const setThemeFamily = (familyId: string, darkOverride?: boolean) => {
    const fam = STUDIO_THEME_FAMILIES.find((f) => f.familyId === familyId);
    if (!fam) return;
    setThemeIdState((prev) => {
      const prevOpt = STUDIO_THEMES.find((t) => t.id === prev) || STUDIO_THEMES[0];
      const useDark = darkOverride !== undefined ? darkOverride : prevOpt.isDark;
      return useDark ? fam.darkId : fam.lightId;
    });
  };

  const toggleLightDark = () => {
    setThemeIdState((prev) => {
      const opt = STUDIO_THEMES.find((t) => t.id === prev) || STUDIO_THEMES[0];
      const fam = STUDIO_THEME_FAMILIES.find((f) => f.familyId === opt.familyId) || STUDIO_THEME_FAMILIES[0];
      return opt.isDark ? fam.lightId : fam.darkId;
    });
  };

  return (
    <ThemeContext.Provider
      value={{
        themeId: current.id,
        familyId: current.familyId,
        themeLabel: current.label,
        isDark: current.isDark,
        setThemeId,
        setThemeFamily,
        toggleLightDark,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);
