import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { StaffRole } from "../lib/contracts";
import { spacing, useTheme } from "../theme";

export type TabKey = "scan" | "pass" | "stats" | "settings";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

interface TabDef {
  key: TabKey;
  label: string;
  icon: IconName;
  activeIcon: IconName;
  roles: StaffRole[];
}

const ALL_TABS: TabDef[] = [
  {
    key: "scan",
    label: "Scan",
    icon: "qr-code-outline",
    activeIcon: "qr-code",
    roles: ["owner", "admin", "manager", "staff"],
  },
  {
    key: "pass",
    label: "Pass",
    icon: "card-outline",
    activeIcon: "card",
    roles: ["owner", "admin", "manager"],
  },
  {
    key: "stats",
    label: "Stats",
    icon: "bar-chart-outline",
    activeIcon: "bar-chart",
    roles: ["owner", "admin", "manager", "viewer"],
  },
  {
    key: "settings",
    label: "Settings",
    icon: "settings-outline",
    activeIcon: "settings",
    roles: ["owner", "admin", "manager", "staff", "viewer"],
  },
];

export function allowedTabsForRole(role: StaffRole): TabKey[] {
  return ALL_TABS.filter((t) => t.roles.includes(role)).map((t) => t.key);
}

interface BottomNavProps {
  active: TabKey;
  role: StaffRole;
  onSelect: (tab: TabKey) => void;
}

export function BottomNav({ active, role, onSelect }: BottomNavProps) {
  const { theme } = useTheme();
  const visibleTabs = ALL_TABS.filter((t) => t.roles.includes(role));

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <View
        style={[
          styles.pill,
          {
            backgroundColor: theme.isDark ? theme.colors.pill : theme.colors.surface,
            borderColor: theme.isDark ? "transparent" : theme.colors.border,
            borderWidth: theme.isDark ? 0 : 1,
          },
        ]}
      >
        {visibleTabs.map((tab) => {
          const isActive = tab.key === active;
          const inactiveTint = theme.isDark ? theme.colors.faint : theme.colors.muted;
          return (
            <TouchableOpacity
              key={tab.key}
              accessibilityLabel={tab.label}
              accessibilityRole="button"
              accessibilityState={{ selected: isActive }}
              activeOpacity={0.85}
              onPress={() => onSelect(tab.key)}
              style={[
                styles.item,
                isActive && { backgroundColor: theme.colors.lavender },
              ]}
            >
              <Ionicons
                name={isActive ? tab.activeIcon : tab.icon}
                size={20}
                color={isActive ? theme.colors.darkText : inactiveTint}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.label,
                  { color: isActive ? theme.colors.darkText : inactiveTint },
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  item: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flex: 1,
    flexDirection: "row",
    gap: 5,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    paddingHorizontal: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
  },
  pill: {
    borderRadius: spacing.radiusPill,
    flexDirection: "row",
    padding: 6,
    shadowColor: "#000000",
    shadowOffset: { height: 8, width: 0 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 8,
  },
  wrap: {
    bottom: 24,
    left: 16,
    position: "absolute",
    right: 16,
  },
});
