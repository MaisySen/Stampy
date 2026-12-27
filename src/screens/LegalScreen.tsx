import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing, type, useTheme } from "../theme";

export type LegalPage = "privacy" | "terms" | "support";

interface LegalScreenProps {
  page: LegalPage;
  onClose: () => void;
}

const TITLES: Record<LegalPage, string> = {
  privacy: "Privacy Policy",
  terms: "Terms of Use",
  support: "Support",
};

const SECTIONS: Record<LegalPage, Array<{ title: string; body: string }>> = {
  privacy: [
    {
      title: "What Stampies collects",
      body: "For merchants, Stampies stores your account name, email, business profile, staff roles, and loyalty ledger events. For customers, passes store only the business reward state, optional display name, optional birthday month/day, and explicit marketing opt-in preferences.",
    },
    {
      title: "Location and geofencing",
      body: "Apple Wallet and Google Wallet use store coordinates on the device to show nearby pass alerts. Stampies never tracks a customer's live GPS location.",
    },
    {
      title: "Account export and deletion",
      body: "Merchants can export their account data or permanently delete their account directly in Settings at any time. Customers can update or delete their preferences from their pass card.",
    },
    {
      title: "No third-party ads",
      body: "Stampies does not sell personal data and shows no third-party advertisements.",
    },
  ],
  terms: [
    {
      title: "What Stampies provides",
      body: "Stampies provides digital loyalty cards for Apple Wallet, Google Wallet, and mobile web, together with merchant counter scanning, analytics, and team management.",
    },
    {
      title: "Merchant responsibilities",
      body: "Merchants set their own rewards, stamp targets, expiry policies, and store links. Merchants must honour published rewards and only send marketing messages to customers who have opted in.",
    },
    {
      title: "Fraud controls and audit log",
      body: "Counter stamps enforce configured cooldowns, daily limits, idempotency keys, and immutable audit logs for manual adjustments and voids.",
    },
    {
      title: "Subscriptions",
      body: "New businesses start with a 30-day free trial. Paid merchant billing is managed via the Stampies web dashboard at stampies.fintex.au/app.",
    },
  ],
  support: [
    {
      title: "Contact support",
      body: "Email contact@fintex.au with your business name, device model, and a brief description of the issue.",
    },
    {
      title: "Stamp blocked or delayed",
      body: "Check your program cooldown and daily limit rules under Pass. If the device was offline, open the Offline Queue drawer on the Scan tab to sync pending stamps.",
    },
    {
      title: "Wallet pass updates",
      body: "Apple Wallet and Google Wallet passes update automatically after each server-confirmed stamp or redemption.",
    },
    {
      title: "Security notice",
      body: "Stampies support will never ask for your account password or staff PIN by email.",
    },
  ],
};

export function LegalScreen({ page, onClose }: LegalScreenProps) {
  const { theme } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity
          accessibilityLabel="Back"
          accessibilityRole="button"
          activeOpacity={0.85}
          onPress={onClose}
          style={[
            styles.backButton,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
          {TITLES[page]}
        </Text>
        <View style={styles.backButtonSpacer} />
      </View>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.updated, { color: theme.colors.faint }]}>
          Last updated: 2026-12-27
        </Text>
        {SECTIONS[page].map((s) => (
          <View
            key={s.title}
            style={[
              styles.sectionCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
              {s.title}
            </Text>
            <Text style={[styles.sectionBody, { color: theme.colors.muted }]}>
              {s.body}
            </Text>
          </View>
        ))}
        <View
          style={[
            styles.sectionCard,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
            Fintex Australia Pty Ltd
          </Text>
          <Text style={[styles.sectionBody, { color: theme.colors.muted }]}>
            Stampies is provided by Fintex Australia Pty Ltd (ABN 60 688 406
            108), New South Wales, Australia. Contact: contact@fintex.au.
            Website: https://fintex.au
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  backButton: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  backButtonSpacer: {
    height: spacing.touchMin,
    width: spacing.touchMin,
  },
  cardTitle: {
    ...type.section,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: spacing.screen,
    paddingVertical: 10,
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    ...type.section,
  },
  root: {
    flex: 1,
  },
  scroll: {
    paddingBottom: 48,
    paddingHorizontal: spacing.screen,
    paddingTop: 4,
  },
  sectionBody: {
    marginTop: 6,
    ...type.body,
  },
  sectionCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    marginTop: spacing.gap,
    padding: spacing.card,
  },
  updated: {
    ...type.caption,
  },
});
