export type ThemeId =
  | 'midnight-slate'
  | 'amoled-black'
  | 'clean-daylight'
  | 'cyber-neon'
  | 'nordic-frost'
  | 'emerald-carbon';

export type AccentSwatchId =
  | 'indigo'
  | 'emerald'
  | 'cyan'
  | 'rose'
  | 'amber'
  | 'violet';

export type UiDensity = 'compact' | 'comfortable' | 'spacious';

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  description: string;
  mode: 'dark' | 'light';
  defaultAccent: AccentSwatchId;
  colors: {
    canvas: string;
    surface: string;
    elevated: string;
    hover: string;
    border: string;
    borderStrong: string;
    primary: string;
    primaryHover: string;
    accent: string;
    ink: string;
    muted: string;
    subtle: string;
  };
  preview: {
    topBar: string;
    sidebar: string;
    card: string;
    dot1: string;
    dot2: string;
  };
}

export interface AccentSwatch {
  id: AccentSwatchId;
  name: string;
  primary: string;
  primaryHover: string;
  accent: string;
  glow: string;
}

export const ACCENT_SWATCHES: AccentSwatch[] = [
  {
    id: 'indigo',
    name: 'Indigo',
    primary: '#6366F1',
    primaryHover: '#4F46E5',
    accent: '#10B981',
    glow: 'rgba(99, 102, 241, 0.35)',
  },
  {
    id: 'emerald',
    name: 'Emerald',
    primary: '#10B981',
    primaryHover: '#059669',
    accent: '#34D399',
    glow: 'rgba(16, 185, 129, 0.35)',
  },
  {
    id: 'cyan',
    name: 'Cyan',
    primary: '#0EA5E9',
    primaryHover: '#0284C7',
    accent: '#2DD4BF',
    glow: 'rgba(14, 165, 233, 0.35)',
  },
  {
    id: 'rose',
    name: 'Rose',
    primary: '#F43F5E',
    primaryHover: '#E11D48',
    accent: '#FB7185',
    glow: 'rgba(244, 63, 94, 0.35)',
  },
  {
    id: 'amber',
    name: 'Amber',
    primary: '#F59E0B',
    primaryHover: '#D97706',
    accent: '#FBBF24',
    glow: 'rgba(245, 158, 11, 0.35)',
  },
  {
    id: 'violet',
    name: 'Violet',
    primary: '#A855F7',
    primaryHover: '#9333EA',
    accent: '#EC4899',
    glow: 'rgba(168, 85, 247, 0.35)',
  },
];

export const THEMES: ThemeDefinition[] = [
  {
    id: 'midnight-slate',
    name: 'Midnight Slate',
    description: 'Default dark slate · Indigo & Emerald',
    mode: 'dark',
    defaultAccent: 'indigo',
    colors: {
      canvas: '#0F1117',
      surface: '#161923',
      elevated: '#1E2230',
      hover: '#262B3D',
      border: '#262B3D',
      borderStrong: '#343B54',
      primary: '#6366F1',
      primaryHover: '#4F46E5',
      accent: '#10B981',
      ink: '#F1F5F9',
      muted: '#94A3B8',
      subtle: '#64748B',
    },
    preview: {
      topBar: '#161923',
      sidebar: '#12151E',
      card: '#1E2230',
      dot1: '#6366F1',
      dot2: '#10B981',
    },
  },
  {
    id: 'amoled-black',
    name: 'AMOLED Pitch Black',
    description: 'True black for OLED displays',
    mode: 'dark',
    defaultAccent: 'indigo',
    colors: {
      canvas: '#000000',
      surface: '#0A0A0D',
      elevated: '#121218',
      hover: '#1A1A23',
      border: '#1C1C24',
      borderStrong: '#2C2C38',
      primary: '#6366F1',
      primaryHover: '#4F46E5',
      accent: '#10B981',
      ink: '#F4F4F5',
      muted: '#A1A1AA',
      subtle: '#71717A',
    },
    preview: {
      topBar: '#0A0A0D',
      sidebar: '#050507',
      card: '#121218',
      dot1: '#6366F1',
      dot2: '#10B981',
    },
  },
  {
    id: 'clean-daylight',
    name: 'Clean Daylight (Light Mode)',
    description: 'High-contrast light mode interface',
    mode: 'light',
    defaultAccent: 'indigo',
    colors: {
      canvas: '#F8FAFC',
      surface: '#FFFFFF',
      elevated: '#F1F5F9',
      hover: '#E2E8F0',
      border: '#E2E8F0',
      borderStrong: '#CBD5E1',
      primary: '#4F46E5',
      primaryHover: '#4338CA',
      accent: '#059669',
      ink: '#0F172A',
      muted: '#475569',
      subtle: '#64748B',
    },
    preview: {
      topBar: '#FFFFFF',
      sidebar: '#F1F5F9',
      card: '#FFFFFF',
      dot1: '#4F46E5',
      dot2: '#059669',
    },
  },
  {
    id: 'cyber-neon',
    name: 'Cyber Neon Purple',
    description: 'Neon cyberpunk aesthetic',
    mode: 'dark',
    defaultAccent: 'violet',
    colors: {
      canvas: '#0D091A',
      surface: '#16102B',
      elevated: '#211840',
      hover: '#2B2052',
      border: '#32245E',
      borderStrong: '#463382',
      primary: '#A855F7',
      primaryHover: '#9333EA',
      accent: '#EC4899',
      ink: '#F5F3FF',
      muted: '#B4A7D6',
      subtle: '#7C6DA8',
    },
    preview: {
      topBar: '#16102B',
      sidebar: '#110C22',
      card: '#211840',
      dot1: '#A855F7',
      dot2: '#EC4899',
    },
  },
  {
    id: 'nordic-frost',
    name: 'Nordic Frost Blue',
    description: 'Cool arctic palette · Muted slate',
    mode: 'dark',
    defaultAccent: 'cyan',
    colors: {
      canvas: '#1B222C',
      surface: '#232C38',
      elevated: '#2C3746',
      hover: '#354356',
      border: '#3B495C',
      borderStrong: '#4E6078',
      primary: '#38BDF8',
      primaryHover: '#0EA5E9',
      accent: '#2DD4BF',
      ink: '#EFF6FF',
      muted: '#9FB3C8',
      subtle: '#7188A1',
    },
    preview: {
      topBar: '#232C38',
      sidebar: '#1E2631',
      card: '#2C3746',
      dot1: '#38BDF8',
      dot2: '#2DD4BF',
    },
  },
  {
    id: 'emerald-carbon',
    name: 'Emerald Carbon',
    description: 'Dark carbon · Rich emerald accents',
    mode: 'dark',
    defaultAccent: 'emerald',
    colors: {
      canvas: '#0C1412',
      surface: '#121E1B',
      elevated: '#192A26',
      hover: '#213631',
      border: '#243D36',
      borderStrong: '#31544A',
      primary: '#10B981',
      primaryHover: '#059669',
      accent: '#34D399',
      ink: '#ECFDF5',
      muted: '#8FB5A8',
      subtle: '#5E8578',
    },
    preview: {
      topBar: '#121E1B',
      sidebar: '#0E1815',
      card: '#192A26',
      dot1: '#10B981',
      dot2: '#34D399',
    },
  },
];

export function getThemeById(id: ThemeId): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function getAccentById(id: AccentSwatchId): AccentSwatch {
  return ACCENT_SWATCHES.find((a) => a.id === id) ?? ACCENT_SWATCHES[0];
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ThemeApplyOptions {
  theme: ThemeId;
  accent: AccentSwatchId;
  glassmorphism: boolean;
  density: UiDensity;
  followSystemTheme?: boolean;
}

export function resolveEffectiveTheme(
  theme: ThemeId,
  followSystemTheme: boolean,
  systemPrefersDark: boolean,
): ThemeId {
  if (!followSystemTheme) return theme;
  const def = getThemeById(theme);
  if (systemPrefersDark && def.mode === 'light') return 'midnight-slate';
  if (!systemPrefersDark && def.mode === 'dark') return 'clean-daylight';
  return theme;
}

export function applyThemeToDocument(opts: ThemeApplyOptions): ThemeId {
  const g = globalThis as unknown as {
    document?: {
      documentElement: {
        setAttribute(k: string, v: string): void;
        classList: { toggle(k: string, force?: boolean): void };
        style: { setProperty(k: string, v: string): void };
      };
    };
    window?: {
      matchMedia?: (q: string) => { matches: boolean };
    };
  };
  if (!g.document) return opts.theme;
  const systemPrefersDark = g.window?.matchMedia
    ? g.window.matchMedia('(prefers-color-scheme: dark)').matches
    : true;
  const effectiveId = resolveEffectiveTheme(
    opts.theme,
    Boolean(opts.followSystemTheme),
    systemPrefersDark,
  );
  const def = getThemeById(effectiveId);
  const swatch = getAccentById(opts.accent);
  const root = g.document.documentElement;

  root.setAttribute('data-theme', def.id);
  root.setAttribute('data-theme-mode', def.mode);
  root.setAttribute('data-density', opts.density);
  root.setAttribute('data-glass', opts.glassmorphism ? 'on' : 'off');
  root.classList.toggle('dark', def.mode === 'dark');

  const isLight = def.mode === 'light';
  const primary = opts.accent ? swatch.primary : def.colors.primary;
  const primaryHover = opts.accent ? swatch.primaryHover : def.colors.primaryHover;
  const accent = opts.accent ? swatch.accent : def.colors.accent;

  root.style.setProperty('--bg-canvas', def.colors.canvas);
  root.style.setProperty('--bg-surface', def.colors.surface);
  root.style.setProperty('--bg-elevated', def.colors.elevated);
  root.style.setProperty('--bg-hover', def.colors.hover);
  root.style.setProperty('--border', def.colors.border);
  root.style.setProperty('--border-strong', def.colors.borderStrong);
  root.style.setProperty('--primary', primary);
  root.style.setProperty('--primary-hover', primaryHover);
  root.style.setProperty('--primary-soft', hexToRgba(primary, isLight ? 0.12 : 0.18));
  root.style.setProperty('--primary-glow', hexToRgba(primary, isLight ? 0.2 : 0.35));
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-soft', hexToRgba(accent, isLight ? 0.12 : 0.18));
  root.style.setProperty('--text-primary', def.colors.ink);
  root.style.setProperty('--text-muted', def.colors.muted);
  root.style.setProperty('--text-subtle', def.colors.subtle);
  root.style.setProperty('--surface-glass', hexToRgba(def.colors.surface, isLight ? 0.78 : 0.72));
  root.style.setProperty('--elevated-glass', hexToRgba(def.colors.elevated, isLight ? 0.82 : 0.76));

  return effectiveId;
}
