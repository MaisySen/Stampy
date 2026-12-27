import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { PassState } from "../lib/contracts";
import { StampCard } from "../components/StampCard";
import { spacing, type, useTheme } from "../theme";

interface WalletScreenProps {
  businessName: string;
  reward: string;
  stamps: number;
  target?: number;
  passState?: PassState;
  onAddToWallet?: () => void;
}

export function WalletScreen({
  businessName,
  reward,
  stamps,
  target = 9,
  passState = "active",
  onAddToWallet,
}: WalletScreenProps) {
  const { theme } = useTheme();
  const remaining = Math.max(0, target - stamps);

  return (
    <View style={styles.root}>
      <StampCard
        businessName={businessName}
        stamps={stamps}
        reward={reward}
        passState={passState}
      />
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>
          {passState === "reward-earned"
            ? "Reward ready to redeem at the counter"
            : passState === "redeemed"
              ? "Reward claimed"
              : passState === "expired"
                ? "This pass has expired"
                : `${remaining} more ${remaining === 1 ? "stamp" : "stamps"} to earn ${reward}`}
        </Text>
        <Text style={[styles.sub, { color: theme.colors.muted }]}>
          Show your pass QR code to staff at the counter to collect stamps or
          redeem rewards.
        </Text>
      </View>

      {onAddToWallet ? (
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onAddToWallet}
          style={[
            styles.walletBtn,
            { backgroundColor: theme.colors.lavender },
          ]}
        >
          <Ionicons
            name="wallet-outline"
            size={18}
            color={theme.colors.darkText}
          />
          <Text
            style={[styles.walletBtnText, { color: theme.colors.darkText }]}
          >
            Add to Wallet
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 6,
    padding: spacing.card,
  },
  root: {
    gap: 12,
  },
  sub: {
    ...type.body,
  },
  title: {
    ...type.section,
  },
  walletBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    paddingHorizontal: 18,
  },
  walletBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
});
