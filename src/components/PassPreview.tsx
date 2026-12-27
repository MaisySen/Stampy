import { Image, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { accessiblePassInkColor } from "../lib/contracts";
import { spacing, type, useTheme } from "../theme";
import { QrCode } from "./QrCode";

export interface CoverStyle {
  name: string;
  colors: readonly [string, string, string];
}

export const COVERS: CoverStyle[] = [
  { name: "Forest press", colors: ["#154734", "#1F5E45", "#0E3325"] },
  { name: "Roastery espresso", colors: ["#2B1D14", "#442E21", "#1B120C"] },
  { name: "Terracotta clay", colors: ["#9E3A24", "#C24124", "#742818"] },
  { name: "Harbour navy", colors: ["#1C2E4A", "#2B446B", "#121E32"] },
];

export const BRAND_COLORS: Array<{ name: string; value: string }> = [
  { name: "Forest", value: "#154734" },
  { name: "Espresso", value: "#2B1D14" },
  { name: "Terracotta", value: "#9E3A24" },
  { name: "Navy", value: "#1C2E4A" },
  { name: "Charcoal", value: "#1F2421" },
  { name: "Stoneware", value: "#E6DFD0" },
];

export interface PassDraft {
  businessName: string;
  reward: string;
  target: number;
  brandColor: string;
  cover: string;
  photoUrl: string;
  menuUrl?: string;
  wifiSsid?: string;
  wifiPassword?: string;
  feedbackUrl?: string;
  externalLabel?: string;
  externalUrl?: string;
  nearbyText?: string;
  expirySummary?: string;
}

export type PreviewPlatform = "apple" | "google" | "web";

interface PassPreviewProps {
  draft: PassDraft;
  stamps?: number;
  qrValue?: string;
  platform?: PreviewPlatform;
  showBack?: boolean;
}

export function PassPreview({
  draft,
  stamps = 3,
  qrValue = "https://stampies.fintex.au",
  platform = "apple",
  showBack = false,
}: PassPreviewProps) {
  const { theme } = useTheme();
  const cover = COVERS.find((c) => c.name === draft.cover) ?? COVERS[0];
  const target = Math.max(2, Math.min(20, draft.target));
  const filled = Math.min(stamps, target);
  const dots = Array.from({ length: target }, (_, i) => i < filled);
  const initial = draft.businessName.trim().charAt(0).toUpperCase() || "S";
  const hasPhoto =
    draft.photoUrl.trim().startsWith("http") ||
    draft.photoUrl.trim().startsWith("file://") ||
    draft.photoUrl.trim().startsWith("data:image/");
  const validHex = /^#[0-9a-fA-F]{6}$/.test(draft.brandColor.trim())
    ? draft.brandColor.trim()
    : "#154734";
  const ink = accessiblePassInkColor(validHex);

  const platformBadge =
    platform === "apple"
      ? "Apple Wallet"
      : platform === "google"
        ? "Google Wallet"
        : "Web Pass";

  if (showBack) {
    return (
      <View
        style={[
          styles.phone,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View
          style={[styles.backHeader, { borderBottomColor: theme.colors.border }]}
        >
          <Text style={[styles.backTitle, { color: theme.colors.text }]}>
            {draft.businessName.trim() || "Your business"} - Pass Details
          </Text>
          <Text style={[styles.badgeText, { color: theme.colors.muted }]}>
            {platformBadge}
          </Text>
        </View>
        <View style={styles.backBody}>
          <View style={styles.backRow}>
            <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
              REWARD
            </Text>
            <Text style={[styles.backValue, { color: theme.colors.text }]}>
              {draft.reward.trim() || "Your reward"} ({target} stamps)
            </Text>
          </View>
          {draft.expirySummary ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                EXPIRY
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.text }]}>
                {draft.expirySummary}
              </Text>
            </View>
          ) : null}
          {draft.menuUrl ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                MENU
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.lavenderDeep }]}>
                {draft.menuUrl}
              </Text>
            </View>
          ) : null}
          {draft.wifiSsid ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                GUEST WI-FI
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.text }]}>
                {draft.wifiSsid}
                {draft.wifiPassword ? ` / ${draft.wifiPassword}` : ""}
              </Text>
            </View>
          ) : null}
          {draft.feedbackUrl ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                FEEDBACK
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.lavenderDeep }]}>
                {draft.feedbackUrl}
              </Text>
            </View>
          ) : null}
          {draft.externalLabel && draft.externalUrl ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                {draft.externalLabel.toUpperCase()}
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.lavenderDeep }]}>
                {draft.externalUrl}
              </Text>
            </View>
          ) : null}
          {draft.nearbyText ? (
            <View style={styles.backRow}>
              <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
                NEARBY ALERT
              </Text>
              <Text style={[styles.backValue, { color: theme.colors.text }]}>
                {draft.nearbyText}
              </Text>
            </View>
          ) : null}
          <View style={styles.backRow}>
            <Text style={[styles.backLabel, { color: theme.colors.faint }]}>
              TERMS
            </Text>
            <Text style={[styles.backValue, { color: theme.colors.muted }]}>
              Stamps are non-transferable and redeemed at the counter.
            </Text>
          </View>
          <Text style={[styles.powered, { color: theme.colors.faint }]}>
            Powered by Stampies
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.phone,
        {
          backgroundColor: validHex,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.topRow}>
        <Text style={[styles.business, { color: ink }]} numberOfLines={1}>
          {draft.businessName.trim() || "Your business"}
        </Text>
        <View
          style={[
            styles.platformPill,
            { backgroundColor: ink === "#FFFFFF" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.1)" },
          ]}
        >
          <Text style={[styles.platformPillText, { color: ink }]}>
            {platformBadge}
          </Text>
        </View>
      </View>

      {hasPhoto ? (
        <Image
          source={{ uri: draft.photoUrl.trim() }}
          style={styles.coverPhoto}
          resizeMode="cover"
        />
      ) : (
        <LinearGradient
          colors={cover.colors}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.cover}
        >
          <Text style={styles.coverInitial}>{initial}</Text>
        </LinearGradient>
      )}

      <View style={styles.body}>
        <Text style={[styles.count, { color: ink }]}>
          {filled}
          <Text style={styles.countTotal}>/{target}</Text>
        </Text>
        <Text style={[styles.stampsLabel, { color: ink, opacity: 0.78 }]}>
          STAMPS
        </Text>
        <View style={styles.dots}>
          {dots.map((on, i) => (
            <View
              key={`preview-dot-${i}`}
              style={[
                styles.dot,
                on
                  ? { backgroundColor: ink }
                  : { borderColor: ink, borderWidth: 1.5, opacity: 0.45 },
              ]}
            />
          ))}
        </View>
        <Text style={[styles.reward, { color: ink }]}>
          {draft.reward.trim() || "Your reward"}
        </Text>
        <View style={styles.qrWrap}>
          <QrCode value={qrValue} size={116} />
        </View>
        <Text style={[styles.powered, { color: ink, opacity: 0.7 }]}>
          Powered by Stampies
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backBody: {
    gap: 12,
    padding: 18,
  },
  backHeader: {
    borderBottomWidth: 1,
    gap: 2,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  backLabel: {
    ...type.label,
  },
  backRow: {
    gap: 3,
  },
  backTitle: {
    ...type.section,
  },
  backValue: {
    ...type.body,
  },
  badgeText: {
    ...type.caption,
  },
  body: {
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 14,
  },
  business: {
    flex: 1,
    ...type.section,
  },
  count: {
    ...type.heroSmall,
  },
  countTotal: {
    fontSize: 24,
    fontWeight: "600",
    letterSpacing: -0.5,
  },
  cover: {
    alignItems: "center",
    height: 112,
    justifyContent: "center",
  },
  coverInitial: {
    color: "#F5F2EB",
    fontSize: 44,
    fontWeight: "700",
  },
  coverPhoto: {
    height: 112,
    width: "100%",
  },
  dot: {
    borderRadius: 999,
    height: 12,
    width: 12,
  },
  dots: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    justifyContent: "center",
    marginTop: 12,
    maxWidth: 230,
  },
  phone: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    overflow: "hidden",
    paddingBottom: 16,
  },
  platformPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  platformPillText: {
    fontSize: 11,
    fontWeight: "700",
  },
  powered: {
    marginTop: 14,
    ...type.caption,
  },
  qrWrap: {
    marginTop: 14,
  },
  reward: {
    marginTop: 10,
    textAlign: "center",
    ...type.bodyStrong,
  },
  stampsLabel: {
    ...type.label,
  },
  topRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});
