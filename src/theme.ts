import React, { createContext, useContext, useMemo, useState } from "react";
import { StyleSheet, useColorScheme, type TextStyle } from "react-native";

/**
 * Orbix theme for Stampies.
 * Dark near-black background or crisp light surface. Soft lavender, pink,
 * peach gradient. Huge numerals with tabular-nums. Rounded 24 to 28px cards.
 */

export type ThemeMode = "dark" | "light" | "system";
export type ResolvedThemeMode = "dark" | "light";

export interface ThemeColors {
  background: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  muted: string;
  faint: string;
  lavender: string;
  lavenderDeep: string;
  pink: string;
  peach: string;
  green: string;
  red: string;
  darkText: string;
  white: string;
  pill: string;
}

export const colors = {
  background: "#0A0A0F",
  surface: "#16161D",
  surface2: "#1E1E28",
  border: "#26262F",
  text: "#F5F5F7",
  muted: "#9C9CA8",
  faint: "#6E6E78",
  lavender: "#C9B8FF",
  lavenderDeep: "#A78BFA",
  pink: "#FFB3D9",
  peach: "#FFD9A8",
  green: "#3DDC97",
  red: "#FF7A7A",
  darkText: "#17171E",
  white: "#FFFFFF",
  pill: "#FFFFFF",
} as const;

export const lightColors: ThemeColors = {
  background: "#F5F5F9",
  surface: "#FFFFFF",
  surface2: "#ECECF3",
  border: "#DCDCE6",
  text: "#14141B",
  muted: "#57576A",
  faint: "#78788C",
  lavender: "#DDD3FF",
  lavenderDeep: "#6D4AFF",
  pink: "#FFB3D9",
  peach: "#FFD9A8",
  green: "#117A47",
  red: "#D92D20",
  darkText: "#17171E",
  white: "#FFFFFF",
  pill: "#16161D",
};

export const gradientHero: readonly [string, string, string] = [
  colors.lavender,
  colors.pink,
  colors.peach,
];

export const gradientChart: readonly [string, string, string] = [
  colors.lavenderDeep,
  colors.pink,
  colors.peach,
];

export interface AppTheme {
  mode: ResolvedThemeMode;
  isDark: boolean;
  colors: ThemeColors;
  gradientHero: readonly [string, string, string];
  gradientChart: readonly [string, string, string];
}

export function getTheme(
  mode: ThemeMode,
  systemScheme?: "dark" | "light" | null,
): AppTheme {
  const resolved: ResolvedThemeMode =
    mode === "system" ? (systemScheme === "light" ? "light" : "dark") : mode;
  const isDark = resolved === "dark";
  return {
    mode: resolved,
    isDark,
    colors: isDark ? colors : lightColors,
    gradientHero,
    gradientChart,
  };
}

export const type: Record<
  "hero" | "heroSmall" | "title" | "section" | "body" | "bodyStrong" | "caption" | "label",
  TextStyle
> = {
  hero: {
    fontSize: 56,
    fontWeight: "700",
    letterSpacing: -1.5,
    fontVariant: ["tabular-nums"],
  },
  heroSmall: {
    fontSize: 44,
    fontWeight: "700",
    letterSpacing: -1,
    fontVariant: ["tabular-nums"],
  },
  title: { fontSize: 28, fontWeight: "700", letterSpacing: -0.5 },
  section: { fontSize: 17, fontWeight: "700", letterSpacing: -0.2 },
  body: { fontSize: 15, fontWeight: "400", lineHeight: 22 },
  bodyStrong: { fontSize: 15, fontWeight: "600", lineHeight: 22 },
  caption: { fontSize: 12, fontWeight: "500", lineHeight: 16 },
  label: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
};

export const spacing = {
  screen: 20,
  card: 16,
  gap: 12,
  radiusCard: 26,
  radiusInner: 18,
  radiusPill: 999,
  touchMin: 48,
} as const;

export const shared = StyleSheet.create({
  screen: {
    backgroundColor: colors.background,
    flex: 1,
  },
  scroll: {
    paddingHorizontal: spacing.screen,
    paddingTop: 8,
    paddingBottom: 132,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    padding: spacing.card,
  },
  cardTitle: {
    color: colors.text,
    ...type.section,
  },
  cardMuted: {
    color: colors.muted,
    ...type.body,
  },
  pressed: {
    opacity: 0.85,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
  },
  rowBetween: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
});

interface ThemeContextValue {
  preference: ThemeMode;
  setPreference: (mode: ThemeMode) => void;
  theme: AppTheme;
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: "dark",
  setPreference: () => {},
  theme: getTheme("dark"),
});

export function ThemeProvider({
  initialMode = "dark",
  children,
}: {
  initialMode?: ThemeMode;
  children: React.ReactNode;
}) {
  const systemScheme = useColorScheme();
  const [preference, setPreference] = useState<ThemeMode>(initialMode);
  const theme = useMemo(
    () => getTheme(preference, systemScheme === "light" ? "light" : "dark"),
    [preference, systemScheme],
  );
  const value = useMemo(
    () => ({ preference, setPreference, theme }),
    [preference, theme],
  );
  return React.createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
