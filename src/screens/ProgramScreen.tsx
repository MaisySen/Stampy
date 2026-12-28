import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ApiError, apiClient } from "../lib/api";
import type { MerchantSummary, ProgramRecord, StampIconKey } from "../lib/contracts";
import { QrCode } from "../components/QrCode";
import { spacing, type, useTheme } from "../theme";

const STAMP_ICON_LABELS: Record<StampIconKey, string> = {
  coffee: "Coffee",
  star: "Star",
  heart: "Heart",
  croissant: "Bakery",
  scissors: "Salon",
  dumbbell: "Fitness",
  burger: "Burger",
  cocktail: "Drinks",
  paw: "Pets",
  sparkle: "Sparkle",
};

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface ProgramScreenProps {
  merchant: MerchantSummary;
  program: ProgramRecord | null;
  onProgramUpdated: (program: ProgramRecord) => void;
  onOpenBuilder: () => void;
  onOpenTestPass: () => void;
}

export function ProgramScreen({
  merchant,
  program,
  onProgramUpdated,
  onOpenBuilder,
  onOpenTestPass,
}: ProgramScreenProps) {
  const { theme } = useTheme();

  // M18 Fraud & Automation rules
  const [cooldownSeconds, setCooldownSeconds] = useState(
    program?.cooldownSeconds ?? 60,
  );
  const [dailyLimit, setDailyLimit] = useState(program?.dailyLimit ?? 1);
  const [birthdayEnabled, setBirthdayEnabled] = useState(
    program?.birthdayEnabled ?? true,
  );
  const [birthdayRewardText, setBirthdayRewardText] = useState(
    program?.birthdayRewardText ?? "Free birthday treat",
  );
  const [nearbyEnabled, setNearbyEnabled] = useState(
    program?.nearbyEnabled ?? true,
  );
  const [nearbyText, setNearbyText] = useState(
    program?.nearbyText ?? "You are nearby - show your card for a stamp!",
  );
  const [winbackDays, setWinbackDays] = useState(program?.winbackDays ?? 30);

  const [savingRules, setSavingRules] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (!program) return;
    setCooldownSeconds(program.cooldownSeconds);
    setDailyLimit(program.dailyLimit);
    setBirthdayEnabled(program.birthdayEnabled);
    setBirthdayRewardText(program.birthdayRewardText ?? "");
    setNearbyEnabled(program.nearbyEnabled);
    setNearbyText(program.nearbyText ?? "");
    setWinbackDays(program.winbackDays);
  }, [program]);

  if (!program) {
    return (
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
            gap: 12,
          },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
          No Loyalty Program Found
        </Text>
        <Text style={[styles.mutedBody, { color: theme.colors.muted }]}>
          Configure your first loyalty pass to start issuing stamps.
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onOpenBuilder}
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.colors.lavender },
          ]}
        >
          <Text
            style={[styles.primaryBtnText, { color: theme.colors.darkText }]}
          >
            Open Pass Builder
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  async function handleShareLink() {
    if (!program) return;
    try {
      await Share.share({
        message: `Join ${program.businessName}'s loyalty card and earn ${program.rewardText}: ${program.shareUrl}`,
        url: program.shareUrl,
      });
    } catch {
      // User dismissed share sheet
    }
  }

  async function handleOpenStandee() {
    if (!program) return;
    setFeedback(null);
    try {
      const url = apiClient.getStandeeUrl(merchant.businessId, program.id);
      await Linking.openURL(url);
    } catch {
      setFeedback({
        ok: false,
        text: "Could not open the printable A5 counter standee.",
      });
    }
  }

  const isPublished =
    program.status === "active" || program.status === "published";
  const canEditProgram =
    merchant.role === "owner" || merchant.role === "admin";

  async function handleTogglePublish() {
    if (!program) return;
    setFeedback(null);
    setTogglingStatus(true);
    try {
      if (isPublished) {
        const res = await apiClient.updateProgram(
          merchant.businessId,
          program.id,
          { status: "paused" },
        );
        onProgramUpdated(res.program);
        setFeedback({ ok: true, text: "Program paused. Existing passes stay valid." });
      } else {
        const res = await apiClient.publishProgram(
          merchant.businessId,
          program.id,
        );
        onProgramUpdated(res.program);
        setFeedback({ ok: true, text: "Program published and ready for enrollments." });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof ApiError
            ? err.message
            : "Could not update program status.",
      });
    } finally {
      setTogglingStatus(false);
    }
  }

  async function handleSaveRules() {
    if (!program) return;
    setFeedback(null);
    setSavingRules(true);
    try {
      const res = await apiClient.updateProgram(
        merchant.businessId,
        program.id,
        {
          cooldownSeconds,
          dailyLimit,
          birthdayEnabled,
          birthdayRewardText: birthdayRewardText.trim() || null,
          nearbyEnabled,
          nearbyText: nearbyText.trim() || null,
          winbackDays,
        },
      );
      onProgramUpdated(res.program);
      setFeedback({ ok: true, text: "Fraud and automation rules saved." });
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof ApiError ? err.message : "Could not save program rules.",
      });
    } finally {
      setSavingRules(false);
    }
  }

  const statusColor = isPublished
    ? theme.colors.green
    : program.status === "paused"
      ? theme.colors.peach
      : theme.colors.muted;

  const stampIconLabel =
    STAMP_ICON_LABELS[program.stampIcon ?? "coffee"] ?? "Coffee";
  const welcomeBonusLabel =
    (program.welcomeStamps ?? 0) > 0
      ? `+${program.welcomeStamps} ${program.welcomeStamps === 1 ? "stamp" : "stamps"}`
      : "Off";
  const milestoneLabel =
    program.milestoneAt != null
      ? `Stamp ${program.milestoneAt}${program.milestoneReward ? `: ${program.milestoneReward}` : ""}`
      : "Off";
  const referralLabel = program.referralEnabled
    ? `+${program.referralBonusStamps ?? 1} ${(program.referralBonusStamps ?? 1) === 1 ? "stamp" : "stamps"}`
    : "Off";
  const doubleDaysLabel =
    program.doubleStampDays && program.doubleStampDays.length > 0
      ? program.doubleStampDays
          .map((d) => WEEKDAY_SHORT[d])
          .filter(Boolean)
          .join(", ")
      : "None";

  return (
    <View style={styles.root}>
      {/* M13: Program Hub */}
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.rowBetween}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={[styles.kicker, { color: theme.colors.muted }]}>
              LOYALTY PROGRAM
            </Text>
            <Text style={[styles.title, { color: theme.colors.text }]}>
              {program.businessName}
            </Text>
          </View>
          <View
            style={[
              styles.statusBadge,
              { borderColor: statusColor, backgroundColor: `${statusColor}22` },
            ]}
          >
            <Text style={[styles.statusText, { color: statusColor }]}>
              {isPublished ? "LIVE" : String(program.status || "draft").toUpperCase()}
            </Text>
          </View>
        </View>

        <Text style={[styles.rewardLine, { color: theme.colors.lavenderDeep }]}>
          {program.target} stamps -&gt; {program.rewardText}
        </Text>

        <View style={styles.qrBlock}>
          <QrCode value={program.shareUrl} size={146} />
          <Text
            numberOfLines={1}
            style={[styles.shareUrl, { color: theme.colors.muted }]}
          >
            {program.shareUrl}
          </Text>
        </View>

        <View style={styles.actionGrid}>
          {canEditProgram ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={onOpenBuilder}
              style={[
                styles.primaryBtn,
                { backgroundColor: theme.colors.lavender, flex: 1 },
              ]}
            >
              <Ionicons
                name="color-palette-outline"
                size={18}
                color={theme.colors.darkText}
              />
              <Text
                style={[styles.primaryBtnText, { color: theme.colors.darkText }]}
              >
                Edit Pass
              </Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void handleShareLink()}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                flex: 1,
              },
            ]}
          >
            <Ionicons
              name="share-outline"
              size={18}
              color={theme.colors.text}
            />
            <Text
              style={[styles.secondaryBtnText, { color: theme.colors.text }]}
            >
              Share Link
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.actionGrid}>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={onOpenTestPass}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                flex: 1,
              },
            ]}
          >
            <Ionicons
              name="wallet-outline"
              size={18}
              color={theme.colors.text}
            />
            <Text
              style={[styles.secondaryBtnText, { color: theme.colors.text }]}
            >
              Test Pass
            </Text>
          </TouchableOpacity>

          {canEditProgram ? (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={togglingStatus}
              onPress={() => void handleTogglePublish()}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  flex: 1,
                },
              ]}
            >
              {togglingStatus ? (
                <ActivityIndicator size="small" color={theme.colors.text} />
              ) : (
                <>
                  <Ionicons
                    name={
                      isPublished
                        ? "pause-circle-outline"
                        : "rocket-outline"
                    }
                    size={18}
                    color={theme.colors.text}
                  />
                  <Text
                    style={[
                      styles.secondaryBtnText,
                      { color: theme.colors.text },
                    ]}
                  >
                    {isPublished ? "Pause" : "Publish"}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          ) : null}
        </View>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => void handleOpenStandee()}
          style={[
            styles.secondaryBtn,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons name="print-outline" size={18} color={theme.colors.text} />
          <Text style={[styles.secondaryBtnText, { color: theme.colors.text }]}>
            Print A5 Counter Standee
          </Text>
        </TouchableOpacity>

        <View
          style={[
            styles.summaryBox,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.kicker, { color: theme.colors.muted }]}>
            ACTIVE COMMERCIAL RULES
          </Text>
          {[
            { label: "Stamp Icon", value: stampIconLabel },
            { label: "Welcome Bonus", value: welcomeBonusLabel },
            { label: "Milestone", value: milestoneLabel },
            { label: "Referral", value: referralLabel },
            { label: "Double-Stamp Days", value: doubleDaysLabel },
          ].map((row) => (
            <View key={row.label} style={styles.summaryRow}>
              <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
                {row.label}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.summaryVal, { color: theme.colors.text }]}
              >
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* M18: Fraud & Automation Rules */}
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <Text style={[styles.kicker, { color: theme.colors.muted }]}>
          FRAUD & AUTOMATION RULES
        </Text>
        <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
          Counter Guardrails & Perks
        </Text>

        {/* Cooldown */}
        <View style={styles.stepperRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.ruleLabel, { color: theme.colors.text }]}>
              Stamp Cooldown
            </Text>
            <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
              Minimum seconds between stamps on the same pass
            </Text>
          </View>
          <View style={styles.stepper}>
            <TouchableOpacity
              onPress={() => setCooldownSeconds((v) => Math.max(0, v - 15))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="remove" size={18} color={theme.colors.text} />
            </TouchableOpacity>
            <Text style={[styles.stepVal, { color: theme.colors.text }]}>
              {cooldownSeconds}s
            </Text>
            <TouchableOpacity
              onPress={() => setCooldownSeconds((v) => Math.min(300, v + 15))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="add" size={18} color={theme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Daily Cap */}
        <View style={styles.stepperRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.ruleLabel, { color: theme.colors.text }]}>
              Daily Stamp Cap
            </Text>
            <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
              Max stamps per customer per calendar day
            </Text>
          </View>
          <View style={styles.stepper}>
            <TouchableOpacity
              onPress={() => setDailyLimit((v) => Math.max(1, v - 1))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="remove" size={18} color={theme.colors.text} />
            </TouchableOpacity>
            <Text style={[styles.stepVal, { color: theme.colors.text }]}>
              {dailyLimit}/d
            </Text>
            <TouchableOpacity
              onPress={() => setDailyLimit((v) => Math.min(10, v + 1))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="add" size={18} color={theme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Win-back inactivity threshold */}
        <View style={styles.stepperRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.ruleLabel, { color: theme.colors.text }]}>
              Win-Back Window
            </Text>
            <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
              Days quiet before customer appears in Lapsed list
            </Text>
          </View>
          <View style={styles.stepper}>
            <TouchableOpacity
              onPress={() => setWinbackDays((v) => Math.max(7, v - 7))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="remove" size={18} color={theme.colors.text} />
            </TouchableOpacity>
            <Text style={[styles.stepVal, { color: theme.colors.text }]}>
              {winbackDays}d
            </Text>
            <TouchableOpacity
              onPress={() => setWinbackDays((v) => Math.min(90, v + 7))}
              style={[
                styles.stepBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons name="add" size={18} color={theme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Birthday Treat */}
        <View style={styles.toggleRow}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={[styles.ruleLabel, { color: theme.colors.text }]}>
              Birthday Treat
            </Text>
            <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
              Highlight eligible customers on their birthday at the counter
            </Text>
          </View>
          <Switch
            value={birthdayEnabled}
            onValueChange={setBirthdayEnabled}
            trackColor={{
              false: theme.colors.surface2,
              true: theme.colors.lavenderDeep,
            }}
          />
        </View>
        {birthdayEnabled ? (
          <TextInput
            value={birthdayRewardText}
            onChangeText={setBirthdayRewardText}
            placeholder="Birthday treat description"
            placeholderTextColor={theme.colors.faint}
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                color: theme.colors.text,
              },
            ]}
          />
        ) : null}

        {/* Nearby Alert */}
        <View style={styles.toggleRow}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={[styles.ruleLabel, { color: theme.colors.text }]}>
              Nearby Lock-Screen Alert
            </Text>
            <Text style={[styles.ruleSub, { color: theme.colors.muted }]}>
              On-device Wallet geofence (Apple PassKit supports up to 10 locations)
            </Text>
          </View>
          <Switch
            value={nearbyEnabled}
            onValueChange={setNearbyEnabled}
            trackColor={{
              false: theme.colors.surface2,
              true: theme.colors.lavenderDeep,
            }}
          />
        </View>
        {nearbyEnabled ? (
          <TextInput
            value={nearbyText}
            onChangeText={setNearbyText}
            placeholder="Lock screen message near store"
            placeholderTextColor={theme.colors.faint}
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                color: theme.colors.text,
              },
            ]}
          />
        ) : null}

        {feedback ? (
          <Text
            style={[
              styles.feedbackText,
              { color: feedback.ok ? theme.colors.green : theme.colors.red },
            ]}
          >
            {feedback.text}
          </Text>
        ) : null}

        <TouchableOpacity
          accessibilityRole="button"
          disabled={savingRules || !canEditProgram}
          onPress={() => void handleSaveRules()}
          style={[
            styles.primaryBtn,
            {
              backgroundColor: canEditProgram
                ? theme.colors.lavender
                : theme.colors.surface2,
              marginTop: 4,
            },
          ]}
        >
          {savingRules ? (
            <ActivityIndicator color={theme.colors.darkText} />
          ) : (
            <Text
              style={[
                styles.primaryBtnText,
                {
                  color: canEditProgram
                    ? theme.colors.darkText
                    : theme.colors.faint,
                },
              ]}
            >
              {canEditProgram
                ? "Save Fraud & Automation Rules"
                : "Owner/Admin Required to Edit Rules"}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  actionGrid: {
    flexDirection: "row",
    gap: 10,
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 12,
    padding: spacing.card,
  },
  feedbackText: {
    ...type.caption,
    fontWeight: "600",
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    fontSize: 15,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  kicker: {
    ...type.label,
  },
  mutedBody: {
    ...type.body,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    paddingHorizontal: 16,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  qrBlock: {
    alignItems: "center",
    gap: 8,
    marginVertical: 4,
  },
  rewardLine: {
    ...type.bodyStrong,
  },
  root: {
    gap: 14,
  },
  rowBetween: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  ruleLabel: {
    ...type.bodyStrong,
  },
  ruleSub: {
    ...type.caption,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    paddingHorizontal: 14,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: "600",
  },
  sectionTitle: {
    ...type.section,
  },
  shareUrl: {
    ...type.caption,
  },
  statusBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusText: {
    fontSize: 11,
    fontWeight: "700",
  },
  stepBtn: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  stepVal: {
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    minWidth: 42,
    textAlign: "center",
  },
  stepper: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  stepperRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    paddingVertical: 4,
  },
  summaryBox: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    gap: 6,
    padding: 12,
  },
  summaryRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
  },
  summaryVal: {
    ...type.caption,
    flexShrink: 1,
    fontWeight: "700",
    textAlign: "right",
  },
  title: {
    ...type.title,
    marginTop: 2,
  },
  toggleRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
});
