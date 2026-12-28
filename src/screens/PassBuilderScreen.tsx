import { useEffect, useRef, useState, type ComponentProps } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { ApiError, apiClient } from "../lib/api";
import {
  accessiblePassInkColor,
  contrastRatio,
  type MerchantSummary,
  type ProgramRecord,
  type StampIconKey,
} from "../lib/contracts";
import {
  BRAND_COLORS,
  COVERS,
  PassPreview,
  type PreviewPlatform,
} from "../components/PassPreview";
import { spacing, type, useTheme } from "../theme";

type IoniconName = ComponentProps<typeof Ionicons>["name"];

const STAMP_ICON_OPTIONS: Array<{
  key: StampIconKey;
  label: string;
  icon: IoniconName;
}> = [
  { key: "coffee", label: "Coffee", icon: "cafe-outline" },
  { key: "star", label: "Star", icon: "star-outline" },
  { key: "heart", label: "Heart", icon: "heart-outline" },
  { key: "croissant", label: "Bakery", icon: "restaurant-outline" },
  { key: "scissors", label: "Salon", icon: "cut-outline" },
  { key: "dumbbell", label: "Fitness", icon: "barbell-outline" },
  { key: "burger", label: "Burger", icon: "fast-food-outline" },
  { key: "cocktail", label: "Drinks", icon: "wine-outline" },
  { key: "paw", label: "Pets", icon: "paw-outline" },
  { key: "sparkle", label: "Sparkle", icon: "sparkles-outline" },
];

const WEEKDAYS: Array<{ day: number; label: string }> = [
  { day: 0, label: "Sun" },
  { day: 1, label: "Mon" },
  { day: 2, label: "Tue" },
  { day: 3, label: "Wed" },
  { day: 4, label: "Thu" },
  { day: 5, label: "Fri" },
  { day: 6, label: "Sat" },
];

interface PassBuilderScreenProps {
  merchant: MerchantSummary;
  program: ProgramRecord;
  onSaved: (program: ProgramRecord) => void;
  onInstallTestPass: () => void;
  onClose: () => void;
}

export function PassBuilderScreen({
  merchant,
  program,
  onSaved,
  onInstallTestPass,
  onClose,
}: PassBuilderScreenProps) {
  const { theme } = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [step]);

  // M14 Details
  const [businessName, setBusinessName] = useState(program.businessName);
  const [rewardText, setRewardText] = useState(program.rewardText);
  const [target, setTarget] = useState(program.target);
  const [expiryPolicy, setExpiryPolicy] = useState<
    "none" | "rolling_days" | "fixed_date"
  >(program.expiryPolicy ?? "none");
  const [expiryDays, setExpiryDays] = useState(
    program.expiryDays ? String(program.expiryDays) : "90",
  );
  const [expiryDate, setExpiryDate] = useState(program.expiryDate ?? "");
  const [welcomeStamps, setWelcomeStamps] = useState(program.welcomeStamps ?? 0);
  const [milestoneAt, setMilestoneAt] = useState(
    program.milestoneAt != null ? String(program.milestoneAt) : "",
  );
  const [milestoneReward, setMilestoneReward] = useState(
    program.milestoneReward ?? "",
  );
  const [referralEnabled, setReferralEnabled] = useState(
    program.referralEnabled ?? false,
  );
  const [referralBonusStamps, setReferralBonusStamps] = useState(
    program.referralBonusStamps ?? 1,
  );
  const [doubleStampDays, setDoubleStampDays] = useState<number[]>(
    program.doubleStampDays ?? [],
  );

  // M15 Design
  const [brandColor, setBrandColor] = useState(program.brandColor || "#154734");
  const [coverStyle, setCoverStyle] = useState(
    program.coverStyle || COVERS[0].name,
  );
  const [stampIcon, setStampIcon] = useState<StampIconKey>(
    program.stampIcon ?? "coffee",
  );
  const [photoUrl, setPhotoUrl] = useState(program.photoUrl ?? "");

  // M16 Links & Geofence
  const [menuUrl, setMenuUrl] = useState(program.menuUrl ?? "");
  const [wifiSsid, setWifiSsid] = useState(program.wifiSsid ?? "");
  const [wifiPassword, setWifiPassword] = useState(program.wifiPassword ?? "");
  const [feedbackUrl, setFeedbackUrl] = useState(program.feedbackUrl ?? "");
  const [externalLabel, setExternalLabel] = useState(
    program.externalLabel ?? "",
  );
  const [externalUrl, setExternalUrl] = useState(program.externalUrl ?? "");
  const [nearbyText, setNearbyText] = useState(program.nearbyText ?? "");

  // M17 Live Preview
  const [previewPlatform, setPreviewPlatform] =
    useState<PreviewPlatform>("apple");
  const [showBack, setShowBack] = useState(false);
  const [previewStamps, setPreviewStamps] = useState(
    Math.min(3, program.target),
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [publishedUrl, setPublishedUrl] = useState(program.shareUrl);

  const cleanHex = /^#[0-9a-fA-F]{6}$/.test(brandColor.trim())
    ? brandColor.trim()
    : "#154734";
  const ink = accessiblePassInkColor(cleanHex);
  const ratio = contrastRatio(cleanHex, ink);
  const wcagPass = ratio >= 4.5;

  async function handlePickImage() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setError("Photo library permission is needed to pick a cover image.");
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [16, 9],
        quality: 0.35,
        base64: true,
      });
      if (!res.canceled && res.assets[0]) {
        const asset = res.assets[0];
        if (asset.base64 && asset.base64.length <= 160_000) {
          const mime = asset.mimeType || "image/jpeg";
          setPhotoUrl(`data:${mime};base64,${asset.base64}`);
          setError(null);
        } else {
          setError(
            "Image is too large for inline pass storage. Paste an https:// image URL or choose a smaller photo.",
          );
        }
      }
    } catch {
      setError("Could not open image picker on this device.");
    }
  }

  async function handleSaveAndPublish() {
    setError(null);
    setSavedNotice(null);
    if (businessName.trim().length < 2 || rewardText.trim().length < 2) {
      setError("Business name and reward text are required.");
      return;
    }
    if (target < 4 || target > 12) {
      setError("Stamp target must be between 4 and 12.");
      return;
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(brandColor.trim())) {
      setError("Brand color must be a valid 6-digit hex code.");
      return;
    }
    const cleanPhoto = photoUrl.trim();
    if (
      cleanPhoto !== "" &&
      !/^(https?:\/\/|data:image\/)/i.test(cleanPhoto)
    ) {
      setError("Cover image must be an https:// URL or chosen photo.");
      return;
    }

    const trimmedMilestone = milestoneAt.trim();
    const parsedMilestoneAt =
      trimmedMilestone === "" ? null : Number(trimmedMilestone);
    if (
      parsedMilestoneAt !== null &&
      (!Number.isInteger(parsedMilestoneAt) ||
        parsedMilestoneAt < 1 ||
        parsedMilestoneAt >= target)
    ) {
      setError(`Mid-card milestone must be between 1 and ${target - 1}.`);
      return;
    }

    setBusy(true);
    try {
      await apiClient.updateProgram(merchant.businessId, program.id, {
        businessName: businessName.trim(),
        rewardText: rewardText.trim(),
        target,
        expiryPolicy,
        expiryDays:
          expiryPolicy === "rolling_days"
            ? Math.max(1, Number(expiryDays) || 90)
            : null,
        expiryDate:
          expiryPolicy === "fixed_date" && expiryDate.trim() !== ""
            ? expiryDate.trim()
            : null,
        welcomeStamps,
        milestoneAt: parsedMilestoneAt,
        milestoneReward:
          parsedMilestoneAt !== null && milestoneReward.trim() !== ""
            ? milestoneReward.trim()
            : null,
        referralEnabled,
        referralBonusStamps,
        doubleStampDays,
        brandColor: cleanHex,
        foregroundColor: ink,
        coverStyle,
        stampIcon,
        photoUrl: cleanPhoto || null,
        menuUrl: menuUrl.trim() || null,
        wifiSsid: wifiSsid.trim() || null,
        wifiPassword: wifiPassword.trim() || null,
        feedbackUrl: feedbackUrl.trim() || null,
        externalLabel: externalLabel.trim() || null,
        externalUrl: externalUrl.trim() || null,
        nearbyText: nearbyText.trim() || null,
      });
      const published = await apiClient.publishProgram(
        merchant.businessId,
        program.id,
      );
      setPublishedUrl(published.shareUrl || published.program.shareUrl);
      onSaved(published.program);
      setSavedNotice("Pass design saved and published.");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not save and publish pass.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleShare() {
    try {
      await Share.share({
        message: `Add ${businessName.trim()} to your Wallet: ${publishedUrl}`,
        url: publishedUrl,
      });
    } catch {
      // Dismissed
    }
  }

  function toggleDoubleStampDay(day: number) {
    setDoubleStampDays((prev) =>
      prev.includes(day)
        ? prev.filter((d) => d !== day)
        : [...prev, day].sort((a, b) => a - b),
    );
  }

  const clampedPreviewStamps = Math.min(previewStamps, target);

  const expirySummary =
    expiryPolicy === "rolling_days"
      ? `Expires ${expiryDays || "90"} days after enrollment`
      : expiryPolicy === "fixed_date" && expiryDate
        ? `Expires on ${expiryDate}`
        : "No expiry";

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity
          accessibilityLabel="Close pass builder"
          accessibilityRole="button"
          onPress={onClose}
          style={[
            styles.iconBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
          Pass Builder
        </Text>
        <View style={{ width: spacing.touchMin }} />
      </View>

      {/* Step selector */}
      <View style={styles.stepBar}>
        {(
          [
            { id: 1, label: "1. Rules" },
            { id: 2, label: "2. Design" },
            { id: 3, label: "3. Links" },
            { id: 4, label: "4. Preview" },
          ] as const
        ).map((s) => {
          const active = step === s.id;
          return (
            <TouchableOpacity
              key={s.id}
              onPress={() => setStep(s.id)}
              style={[
                styles.stepPill,
                {
                  backgroundColor: active
                    ? theme.colors.lavender
                    : theme.colors.surface,
                  borderColor: active
                    ? theme.colors.lavenderDeep
                    : theme.colors.border,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.stepPillText,
                  {
                    color: active ? theme.colors.darkText : theme.colors.muted,
                  },
                ]}
              >
                {s.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* M14: Step 1 - Details */}
        {step === 1 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              PASS BUSINESS NAME
            </Text>
            <TextInput
              value={businessName}
              onChangeText={setBusinessName}
              placeholder="Business name on pass"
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

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              REWARD TEXT
            </Text>
            <TextInput
              value={rewardText}
              onChangeText={setRewardText}
              placeholder="e.g. Free regular coffee"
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

            <View style={styles.stepperRow}>
              <View>
                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  STAMP TARGET (4-12)
                </Text>
                <Text style={[styles.bigNum, { color: theme.colors.text }]}>
                  {target} stamps
                </Text>
              </View>
              <View style={styles.rowGap}>
                <TouchableOpacity
                  onPress={() => setTarget((t) => Math.max(4, t - 1))}
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="remove" size={20} color={theme.colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setTarget((t) => Math.min(12, t + 1))}
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="add" size={20} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              EXPIRY POLICY
            </Text>
            <View style={styles.chipWrap}>
              {(
                [
                  { key: "none", label: "No Expiry" },
                  { key: "rolling_days", label: "Rolling Days" },
                  { key: "fixed_date", label: "Fixed Date" },
                ] as const
              ).map((opt) => {
                const selected = expiryPolicy === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setExpiryPolicy(opt.key)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {expiryPolicy === "rolling_days" ? (
              <TextInput
                value={expiryDays}
                onChangeText={(v) => setExpiryDays(v.replace(/[^0-9]/g, ""))}
                placeholder="Days until expiry (e.g. 90)"
                placeholderTextColor={theme.colors.faint}
                keyboardType="number-pad"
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

            {expiryPolicy === "fixed_date" ? (
              <TextInput
                value={expiryDate}
                onChangeText={setExpiryDate}
                placeholder="YYYY-MM-DD"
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

            <View
              style={[
                styles.divider,
                { backgroundColor: theme.colors.border },
              ]}
            />

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              WELCOME BONUS STAMPS
            </Text>
            <View style={styles.chipWrap}>
              {([0, 1, 2, 3] as const).map((bonus) => {
                const selected = welcomeStamps === bonus;
                return (
                  <TouchableOpacity
                    key={bonus}
                    onPress={() => setWelcomeStamps(bonus)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {bonus === 0 ? "None" : `+${bonus}`}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              MID-CARD MILESTONE (OPTIONAL)
            </Text>
            <View style={styles.rowGap}>
              <TextInput
                value={milestoneAt}
                onChangeText={(v) => setMilestoneAt(v.replace(/[^0-9]/g, ""))}
                placeholder={`Stamp # (1-${Math.max(1, target - 1)})`}
                placeholderTextColor={theme.colors.faint}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  {
                    width: 124,
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              <TextInput
                value={milestoneReward}
                onChangeText={setMilestoneReward}
                placeholder="Milestone reward (e.g. Free pastry)"
                placeholderTextColor={theme.colors.faint}
                style={[
                  styles.input,
                  {
                    flex: 1,
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>

            <View style={styles.stepperRow}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  REFERRAL BONUS
                </Text>
                <Text style={[styles.helperNote, { color: theme.colors.muted }]}>
                  Reward customers when a referred friend joins and earns a stamp
                </Text>
              </View>
              <Switch
                value={referralEnabled}
                onValueChange={setReferralEnabled}
                trackColor={{
                  false: theme.colors.surface2,
                  true: theme.colors.lavenderDeep,
                }}
              />
            </View>
            {referralEnabled ? (
              <View style={styles.chipWrap}>
                {([1, 2, 3] as const).map((stampsBonus) => {
                  const selected = referralBonusStamps === stampsBonus;
                  return (
                    <TouchableOpacity
                      key={stampsBonus}
                      onPress={() => setReferralBonusStamps(stampsBonus)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: selected
                            ? theme.colors.lavender
                            : theme.colors.surface2,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.text,
                          fontSize: 13,
                          fontWeight: "600",
                        }}
                      >
                        +{stampsBonus} {stampsBonus === 1 ? "stamp" : "stamps"}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              DOUBLE-STAMP PROMO DAYS
            </Text>
            <View style={styles.chipWrap}>
              {WEEKDAYS.map((d) => {
                const selected = doubleStampDays.includes(d.day);
                return (
                  <TouchableOpacity
                    key={d.day}
                    onPress={() => toggleDoubleStampDay(d.day)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                        paddingHorizontal: 12,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {d.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* M15: Step 2 - Design */}
        {step === 2 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              BRAND COLOR SWATCHES
            </Text>
            <View style={styles.swatchRow}>
              {BRAND_COLORS.map((s) => (
                <TouchableOpacity
                  key={s.value}
                  accessibilityLabel={s.name}
                  onPress={() => setBrandColor(s.value)}
                  style={[
                    styles.swatch,
                    {
                      backgroundColor: s.value,
                      borderColor:
                        cleanHex.toLowerCase() === s.value.toLowerCase()
                          ? theme.colors.text
                          : theme.colors.border,
                      borderWidth:
                        cleanHex.toLowerCase() === s.value.toLowerCase() ? 3 : 1,
                    },
                  ]}
                />
              ))}
            </View>

            <TextInput
              value={brandColor}
              onChangeText={setBrandColor}
              placeholder="#154734"
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="characters"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />

            <View
              style={[
                styles.contrastBadge,
                {
                  backgroundColor: wcagPass
                    ? "rgba(61,220,151,0.14)"
                    : "rgba(255,122,122,0.14)",
                  borderColor: wcagPass ? theme.colors.green : theme.colors.red,
                },
              ]}
            >
              <Ionicons
                name={wcagPass ? "checkmark-circle" : "warning"}
                size={18}
                color={wcagPass ? theme.colors.green : theme.colors.red}
              />
              <Text
                style={{
                  color: wcagPass ? theme.colors.green : theme.colors.red,
                  flex: 1,
                  ...type.caption,
                  fontWeight: "600",
                }}
              >
                WCAG AA Contrast: {ratio}:1 (
                {ink === "#FFFFFF" ? "White" : "Dark"} ink) -{" "}
                {wcagPass ? "Pass" : "Needs higher contrast"}
              </Text>
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              STAMP ICON
            </Text>
            <View style={styles.chipWrap}>
              {STAMP_ICON_OPTIONS.map((opt) => {
                const selected = stampIcon === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setStampIcon(opt.key)}
                    style={[
                      styles.iconChip,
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
                    <Ionicons
                      name={opt.icon}
                      size={16}
                      color={
                        selected ? theme.colors.darkText : theme.colors.text
                      }
                    />
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              COVER GRADIENT
            </Text>
            <View style={styles.chipWrap}>
              {COVERS.map((c) => {
                const selected = coverStyle === c.name;
                return (
                  <TouchableOpacity
                    key={c.name}
                    onPress={() => setCoverStyle(c.name)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {c.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              COVER IMAGE (UPLOAD OR URL)
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void handlePickImage()}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Ionicons
                name="image-outline"
                size={18}
                color={theme.colors.text}
              />
              <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                Choose Photo from Library
              </Text>
            </TouchableOpacity>
            <TextInput
              value={photoUrl}
              onChangeText={setPhotoUrl}
              placeholder="Or paste https:// image URL"
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
          </View>
        ) : null}

        {/* M16: Step 3 - Links & Geofence */}
        {step === 3 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              MENU OR WEBSITE URL
            </Text>
            <TextInput
              value={menuUrl}
              onChangeText={setMenuUrl}
              placeholder="https://yourbusiness.com/menu"
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              GUEST WI-FI (BACK OF PASS)
            </Text>
            <View style={styles.rowGap}>
              <TextInput
                value={wifiSsid}
                onChangeText={setWifiSsid}
                placeholder="Network SSID"
                placeholderTextColor={theme.colors.faint}
                style={[
                  styles.input,
                  { flex: 1 },
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              <TextInput
                value={wifiPassword}
                onChangeText={setWifiPassword}
                placeholder="Password"
                placeholderTextColor={theme.colors.faint}
                style={[
                  styles.input,
                  { flex: 1 },
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              FEEDBACK / REVIEW URL
            </Text>
            <TextInput
              value={feedbackUrl}
              onChangeText={setFeedbackUrl}
              placeholder="https://g.page/r/..."
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              CUSTOM LINK
            </Text>
            <TextInput
              value={externalLabel}
              onChangeText={setExternalLabel}
              placeholder="Link label (e.g. Book a Table)"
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
            <TextInput
              value={externalUrl}
              onChangeText={setExternalUrl}
              placeholder="https://..."
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              NEARBY GEOFENCE LOCK-SCREEN TEXT
            </Text>
            <TextInput
              value={nearbyText}
              onChangeText={setNearbyText}
              placeholder="You're near us - show your card!"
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
            <Text style={[styles.helperNote, { color: theme.colors.muted }]}>
              Apple Wallet supports up to 10 store geofence locations per pass.
              Manage location coordinates in Settings -&gt; Locations.
            </Text>
          </View>
        ) : null}

        {/* M17: Step 4 - Live Preview & Publish */}
        {step === 4 ? (
          <View style={{ gap: 14 }}>
            <View style={styles.previewControls}>
              {(["apple", "google", "web"] as const).map((plat) => {
                const active = previewPlatform === plat;
                return (
                  <TouchableOpacity
                    key={plat}
                    onPress={() => setPreviewPlatform(plat)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active
                          ? theme.colors.lavender
                          : theme.colors.surface,
                        borderColor: theme.colors.border,
                        flex: 1,
                        alignItems: "center",
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 13,
                        fontWeight: "700",
                      }}
                    >
                      {plat === "apple"
                        ? "Apple"
                        : plat === "google"
                          ? "Google"
                          : "Web"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                onPress={() => setShowBack((v) => !v)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                    alignItems: "center",
                  },
                ]}
              >
                <Text
                  style={{
                    color: theme.colors.lavenderDeep,
                    fontSize: 13,
                    fontWeight: "700",
                  }}
                >
                  {showBack ? "Front" : "Back"}
                </Text>
              </TouchableOpacity>
            </View>

            <View
              style={[
                styles.scrubberCard,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <View style={styles.scrubberHeader}>
                <Text style={[styles.label, { color: theme.colors.muted, marginTop: 0 }]}>
                  PREVIEW STAMPS ({clampedPreviewStamps}/{target})
                </Text>
                <View style={styles.scrubberStepRow}>
                  <TouchableOpacity
                    accessibilityLabel="Decrease preview stamps"
                    onPress={() =>
                      setPreviewStamps((s) => Math.max(0, Math.min(s, target) - 1))
                    }
                    style={[
                      styles.scrubberPill,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={{ color: theme.colors.text, fontWeight: "700" }}>
                      -
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityLabel="Increase preview stamps"
                    onPress={() =>
                      setPreviewStamps((s) => Math.min(target, Math.min(s, target) + 1))
                    }
                    style={[
                      styles.scrubberPill,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={{ color: theme.colors.text, fontWeight: "700" }}>
                      +
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.scrubberPills}
              >
                {Array.from({ length: target + 1 }, (_, n) => {
                  const selected = clampedPreviewStamps === n;
                  return (
                    <TouchableOpacity
                      key={n}
                      onPress={() => setPreviewStamps(n)}
                      style={[
                        styles.scrubberPill,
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
                      <Text
                        style={{
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.text,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        {n}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            <PassPreview
              draft={{
                businessName,
                reward: rewardText,
                target,
                brandColor: cleanHex,
                cover: coverStyle,
                photoUrl,
                menuUrl,
                wifiSsid,
                wifiPassword,
                feedbackUrl,
                externalLabel,
                externalUrl,
                nearbyText,
                expirySummary,
              }}
              stamps={clampedPreviewStamps}
              qrValue={publishedUrl}
              platform={previewPlatform}
              showBack={showBack}
            />

            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void handleSaveAndPublish()}
              style={[
                styles.primaryBtn,
                { backgroundColor: theme.colors.lavender },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={theme.colors.darkText} />
              ) : (
                <Text
                  style={[
                    styles.primaryBtnText,
                    { color: theme.colors.darkText },
                  ]}
                >
                  Save & Publish Pass
                </Text>
              )}
            </TouchableOpacity>

            <View style={styles.rowGap}>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => void handleShare()}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.surface,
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
                <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                  Share Link
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button"
                onPress={onInstallTestPass}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.surface,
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
                <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                  Install Test Pass
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {savedNotice ? (
          <View
            style={[
              styles.contrastBadge,
              {
                backgroundColor: "rgba(78,196,146,0.14)",
                borderColor: theme.colors.green,
                marginTop: 10,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color={theme.colors.green} />
            <Text style={{ color: theme.colors.green, flex: 1, ...type.caption, fontWeight: "600" }}>
              {savedNotice}
            </Text>
          </View>
        ) : null}

        {error ? (
          <Text style={[styles.errorText, { color: theme.colors.red }]}>
            {error}
          </Text>
        ) : null}

        {step < 4 ? (
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => setStep((s) => (s + 1) as 1 | 2 | 3 | 4)}
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.colors.lavender, marginTop: 14 },
            ]}
          >
            <Text
              style={[styles.primaryBtnText, { color: theme.colors.darkText }]}
            >
              Next Step
            </Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bigNum: {
    fontSize: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 12,
    padding: spacing.card,
  },
  chip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 14,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  contrastBadge: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    padding: 12,
  },
  divider: {
    height: 1,
    marginVertical: 4,
    width: "100%",
  },
  errorText: {
    marginTop: 10,
    ...type.caption,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.screen,
    paddingVertical: 10,
  },
  headerTitle: {
    ...type.section,
  },
  helperNote: {
    ...type.caption,
  },
  iconBtn: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  iconChip: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 12,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    fontSize: 15,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  label: {
    ...type.label,
    marginTop: 4,
  },
  previewControls: {
    flexDirection: "row",
    gap: 8,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 18,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
  root: {
    flex: 1,
  },
  rowGap: {
    flexDirection: "row",
    gap: 10,
  },
  scrubberCard: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    gap: 10,
    padding: 12,
  },
  scrubberHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  scrubberPill: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 34,
    minWidth: 34,
    paddingHorizontal: 10,
  },
  scrubberPills: {
    flexDirection: "row",
    gap: 6,
  },
  scrubberStepRow: {
    flexDirection: "row",
    gap: 6,
  },
  scroll: {
    paddingBottom: 48,
    paddingHorizontal: spacing.screen,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 14,
  },
  stepBar: {
    flexDirection: "row",
    gap: 6,
    marginBottom: 12,
    paddingHorizontal: spacing.screen,
  },
  stepPill: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 38,
    paddingHorizontal: 6,
  },
  stepPillText: {
    fontSize: 12,
    fontWeight: "700",
  },
  stepperRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  swatch: {
    borderRadius: 999,
    height: 44,
    width: 44,
  },
  swatchRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
});
