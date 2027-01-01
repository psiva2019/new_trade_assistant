export type ThemeMode = "black" | "light";

export interface Palette {
  mode: ThemeMode;
  bg: string;
  surface: string;
  surfaceAlt: string;
  surfaceAccent: string;
  border: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  primary: string;
  primaryText: string;
  success: string;
  successBg: string;
  danger: string;
  dangerBg: string;
  warning: string;
  warningBg: string;
  tabBg: string;
  inputBg: string;
}

export const BLACK_THEME: Palette = {
  mode: "black",
  bg: "#070b14",
  surface: "#0f172a",
  surfaceAlt: "#1e293b",
  surfaceAccent: "#172554",
  border: "rgba(148, 163, 184, 0.22)",
  text: "#f8fafc",
  textMuted: "#cbd5e1",
  textSubtle: "#94a3b8",
  primary: "#3b82f6",
  primaryText: "#ffffff",
  success: "#34d399",
  successBg: "rgba(6, 78, 59, 0.35)",
  danger: "#fb7185",
  dangerBg: "rgba(136, 19, 55, 0.32)",
  warning: "#fbbf24",
  warningBg: "rgba(120, 53, 15, 0.32)",
  tabBg: "#0b1120",
  inputBg: "#0b1222",
};

export const LIGHT_THEME: Palette = {
  mode: "light",
  bg: "#f1f5f9",
  surface: "#ffffff",
  surfaceAlt: "#f8fafc",
  surfaceAccent: "#eff6ff",
  border: "#e2e8f0",
  text: "#0f172a",
  textMuted: "#475569",
  textSubtle: "#64748b",
  primary: "#2563eb",
  primaryText: "#ffffff",
  success: "#059669",
  successBg: "#ecfdf5",
  danger: "#e11d48",
  dangerBg: "#fff1f2",
  warning: "#d97706",
  warningBg: "#fffbeb",
  tabBg: "#ffffff",
  inputBg: "#f8fafc",
};

export function getPalette(mode: ThemeMode): Palette {
  return mode === "black" ? BLACK_THEME : LIGHT_THEME;
}
