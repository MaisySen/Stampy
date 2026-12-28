import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { StyleSheet, useColorScheme, type TextStyle } from "react-native";

const THEME_STORAGE_KEY = "stampies:theme_mode";

function getThemeStorage(): {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
} | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@react-native-async-storage/async-storage") as {
      default?: { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> };
    };
    if (mod?.default) return mod.default;
  } catch {
    // Fallback for Node unit tests
  }
  return null;
}

/**
 * Counterpress theme for Stampies.
 * Warm stoneware light mode (#F5F2EB) and roastery slate dark mode (#111110),
 * Stamp Forest (#154734) / Eucalyptus (#4EC492) primary accent, crisp 16px radii,
 * and tabular-nums alignment.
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
  background: "#111110",
  surface: "#191917",
  surface2: "#222220",
  border: "#2C2C28",
  text: "#F4F1EA",
  muted: "#A8A29E",
  faint: "#8C867F",
  lavender: "#4EC492",
  lavenderDeep: "#36A878",
  pink: "#E86F51",
  peach: "#E8B15C",
  green: "#4EC492",
  red: "#F27269",
  darkText: "#0B1D15",
  white: "#FFFFFF",
  pill: "#FFFFFF",
} as const;

export const lightColors: ThemeColors = {
  background: "#F5F2EB",
  surface: "#FFFFFF",
  surface2: "#ECE7DD",
  border: "#DDD6C8",
  text: "#141413",
  muted: "#57534E",
  faint: "#756F68",
  lavender: "#154734",
  lavenderDeep: "#154734",
  pink: "#C24124",
  peach: "#D99B52",
  green: "#156644",
  red: "#B42318",
  darkText: "#FFFFFF",
  white: "#FFFFFF",
  pill: "#141413",
};

export const gradientHero: readonly [string, string, string] = [
  "#EDE6D8",
  "#E6DFD0",
  "#DDD5C4",
];

export const gradientChart: readonly [string, string, string] = [
  "#154734",
  "#2A7B5C",
  "#4EC492",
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
  radiusCard: 16,
  radiusInner: 12,
  radiusPill: 10,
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
  const [preference, setPreferenceState] = useState<ThemeMode>(initialMode);

  useEffect(() => {
    let cancelled = false;
    const storage = getThemeStorage();
    if (!storage) return;
    Promise.resolve(storage.getItem(THEME_STORAGE_KEY))
      .then((saved) => {
        if (!cancelled && (saved === "dark" || saved === "light" || saved === "system")) {
          setPreferenceState(saved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const setPreference = useCallback((mode: ThemeMode) => {
    setPreferenceState(mode);
    const storage = getThemeStorage();
    if (storage) {
      Promise.resolve(storage.setItem(THEME_STORAGE_KEY, mode)).catch(() => {});
    }
  }, []);

  const theme = useMemo(
    () => getTheme(preference, systemScheme === "light" ? "light" : "dark"),
    [preference, systemScheme],
  );
  const value = useMemo(
    () => ({ preference, setPreference, theme }),
    [preference, setPreference, theme],
  );
  return React.createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
