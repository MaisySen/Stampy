import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { LocationRecord, MerchantSummary } from "../lib/contracts";
import { spacing, type, useTheme } from "../theme";

interface LocationSwitcherModalProps {
  visible: boolean;
  merchants: MerchantSummary[];
  activeMerchantId: string;
  locations: LocationRecord[];
  activeLocationId: string | null;
  onSelectMerchant: (businessId: string) => void;
  onSelectLocation: (locationId: string) => void;
  onClose: () => void;
}

export function LocationSwitcherModal({
  visible,
  merchants,
  activeMerchantId,
  locations,
  activeLocationId,
  onSelectMerchant,
  onSelectLocation,
  onClose,
}: LocationSwitcherModalProps) {
  const { theme } = useTheme();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.header}>
            <Text style={[styles.title, { color: theme.colors.text }]}>
              Switch Business & Location
            </Text>
            <TouchableOpacity
              accessibilityLabel="Close switcher"
              accessibilityRole="button"
              onPress={onClose}
              style={[
                styles.closeBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="close" size={20} color={theme.colors.text} />
            </TouchableOpacity>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.content}
          >
            <Text style={[styles.sectionLabel, { color: theme.colors.muted }]}>
              BUSINESSES
            </Text>
            {merchants.map((m) => {
              const selected = m.businessId === activeMerchantId;
              return (
                <TouchableOpacity
                  key={m.businessId}
                  accessibilityRole="button"
                  onPress={() => onSelectMerchant(m.businessId)}
                  style={[
                    styles.item,
                    {
                      backgroundColor: selected
                        ? theme.colors.lavender
                        : theme.colors.surface2,
                      borderColor: selected
                        ? theme.colors.lavenderDeep
                        : theme.colors.border,
                    },
                  ]}
                >
                  <View style={styles.itemText}>
                    <Text
                      style={[
                        styles.itemTitle,
                        {
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.text,
                        },
                      ]}
                    >
                      {m.name}
                    </Text>
                    <Text
                      style={[
                        styles.itemSub,
                        {
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.muted,
                        },
                      ]}
                    >
                      {m.category} - {String(m.role || "staff").toUpperCase()} -{" "}
                      {m.billingStatus ?? (m as { plan?: string }).plan ?? "trial"}
                    </Text>
                  </View>
                  {selected ? (
                    <Ionicons
                      name="checkmark-circle"
                      size={22}
                      color={theme.colors.darkText}
                    />
                  ) : null}
                </TouchableOpacity>
              );
            })}

            <Text
              style={[
                styles.sectionLabel,
                { color: theme.colors.muted, marginTop: 12 },
              ]}
            >
              LOCATIONS
            </Text>
            {locations.length === 0 ? (
              <Text style={[styles.emptyText, { color: theme.colors.muted }]}>
                No locations configured yet.
              </Text>
            ) : (
              locations.map((loc) => {
                const selected = loc.id === activeLocationId;
                return (
                  <TouchableOpacity
                    key={loc.id}
                    accessibilityRole="button"
                    onPress={() => {
                      onSelectLocation(loc.id);
                      onClose();
                    }}
                    style={[
                      styles.item,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: selected
                          ? theme.colors.lavenderDeep
                          : theme.colors.border,
                      },
                    ]}
                  >
                    <View style={styles.itemText}>
                      <Text
                        style={[
                          styles.itemTitle,
                          {
                            color: selected
                              ? theme.colors.darkText
                              : theme.colors.text,
                          },
                        ]}
                      >
                        {loc.name}
                      </Text>
                      <Text
                        style={[
                          styles.itemSub,
                          {
                            color: selected
                              ? theme.colors.darkText
                              : theme.colors.muted,
                          },
                        ]}
                      >
                        {loc.address} ({loc.timeZone})
                      </Text>
                    </View>
                    {selected ? (
                      <Ionicons
                        name="location"
                        size={20}
                        color={theme.colors.darkText}
                      />
                    ) : null}
                  </TouchableOpacity>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    backgroundColor: "rgba(0,0,0,0.6)",
    flex: 1,
    justifyContent: "flex-end",
  },
  closeBtn: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  content: {
    gap: 10,
    paddingBottom: 28,
  },
  emptyText: {
    ...type.body,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  item: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 56,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  itemSub: {
    marginTop: 2,
    ...type.caption,
  },
  itemText: {
    flex: 1,
    marginRight: 10,
  },
  itemTitle: {
    ...type.bodyStrong,
  },
  sectionLabel: {
    ...type.label,
  },
  sheet: {
    borderTopLeftRadius: spacing.radiusCard,
    borderTopRightRadius: spacing.radiusCard,
    borderWidth: 1,
    maxHeight: "78%",
    padding: spacing.screen,
  },
  title: {
    ...type.section,
  },
});
