import { useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ApiError, apiClient } from "../lib/api";
import {
  accessiblePassInkColor,
  contrastRatio,
  type LocationRecord,
  type MerchantSummary,
  type ProgramRecord,
} from "../lib/contracts";
import { BRAND_COLORS, COVERS, PassPreview } from "../components/PassPreview";
import { spacing, type, useTheme } from "../theme";

const CATEGORIES = [
  "Cafe & Coffee",
  "Bakery",
  "Salon & Beauty",
  "Barber",
  "Fitness & Wellness",
  "Restaurant & Dining",
  "Retail & Boutique",
  "Car Wash & Auto",
  "Pharmacy & Health",
  "Other",
];

const TIMEZONES = [
  "Australia/Sydney",
  "Australia/Melbourne",
  "Australia/Brisbane",
  "Australia/Perth",
  "Australia/Adelaide",
  "Pacific/Auckland",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
];

interface OnboardingScreenProps {
  onComplete: (payload: {
    merchant: MerchantSummary;
    location: LocationRecord;
    program: ProgramRecord;
  }) => void;
  onSignOut: () => void;
}

export function OnboardingScreen({
  onComplete,
  onSignOut,
}: OnboardingScreenProps) {
  const { theme } = useTheme();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1: Business details
  const [businessName, setBusinessName] = useState("");
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [abn, setAbn] = useState("");

  // Step 2: First location
  const [locationName, setLocationName] = useState("Main Counter");
  const [address, setAddress] = useState("");
  const [latText, setLatText] = useState("");
  const [lngText, setLngText] = useState("");
  const [timeZone, setTimeZone] = useState(TIMEZONES[0]);

  // Step 3: Reward rules
  const [rewardText, setRewardText] = useState("Free regular coffee");
  const [target, setTarget] = useState(9);
  const [dailyLimit, setDailyLimit] = useState(1);
  const [cooldownSeconds, setCooldownSeconds] = useState(60);

  // Step 4: Brand & publish
  const [brandColor, setBrandColor] = useState("#154734");
  const [coverStyle, setCoverStyle] = useState(COVERS[0].name);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanHex = /^#[0-9a-fA-F]{6}$/.test(brandColor.trim())
    ? brandColor.trim()
    : "#154734";
  const ink = accessiblePassInkColor(cleanHex);
  const ratio = contrastRatio(cleanHex, ink);
  const wcagPass = ratio >= 4.5;

  function validateStep(current: number): string | null {
    if (current === 1) {
      if (businessName.trim().length < 2) {
        return "Enter your business name (at least 2 characters).";
      }
    }
    if (current === 2) {
      if (locationName.trim().length < 2) {
        return "Enter a name for your first location.";
      }
      if (address.trim().length < 4) {
        return "Enter your store street address.";
      }
      if (latText.trim() !== "" || lngText.trim() !== "") {
        const lat = Number(latText);
        const lng = Number(lngText);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180
        ) {
          return "Latitude must be -90..90 and longitude -180..180.";
        }
      }
    }
    if (current === 3) {
      if (rewardText.trim().length < 2) {
        return "Enter the reward customers earn when the card is full.";
      }
      if (target < 4 || target > 12) {
        return "Stamp target must be between 4 and 12.";
      }
    }
    if (current === 4) {
      if (!/^#[0-9a-fA-F]{6}$/.test(brandColor.trim())) {
        return "Brand color must be a valid 6-digit hex code (e.g. #154734).";
      }
    }
    return null;
  }

  function handleNext() {
    const err = validateStep(step);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setStep((s) => (s < 4 ? ((s + 1) as 1 | 2 | 3 | 4) : s));
  }

  async function handlePublish() {
    const err = validateStep(4);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const lat = latText.trim() !== "" ? Number(latText) : undefined;
      const lng = lngText.trim() !== "" ? Number(lngText) : undefined;
      const res = await apiClient.createMerchant({
        name: businessName.trim(),
        category,
        abn: abn.trim() || undefined,
        location: {
          name: locationName.trim(),
          address: address.trim(),
          lat,
          lng,
          timeZone,
        },
        program: {
          rewardText: rewardText.trim(),
          target,
          dailyLimit,
          cooldownSeconds,
          brandColor: cleanHex,
          coverStyle,
        },
      });
      let finalProgram = res.program;
      try {
        const published = await apiClient.publishProgram(
          res.merchant.businessId,
          res.program.id,
        );
        finalProgram = published.program;
      } catch {
        // Non-fatal: merchant can still publish from Pass tab
      }
      onComplete({ ...res, program: finalProgram });
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : "Could not create your business. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <View style={styles.topBar}>
        <View>
          <Text style={[styles.kicker, { color: theme.colors.muted }]}>
            STEP {step} OF 4
          </Text>
          <Text style={[styles.title, { color: theme.colors.text }]}>
            {step === 1
              ? "Business Details"
              : step === 2
                ? "First Location"
                : step === 3
                  ? "Reward Rules"
                  : "Brand & Launch"}
          </Text>
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={onSignOut}
          style={[
            styles.signOutPill,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.signOutText, { color: theme.colors.muted }]}>
            Sign Out
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.progressRow}>
        {[1, 2, 3, 4].map((s) => (
          <View
            key={s}
            style={[
              styles.progressDot,
              {
                backgroundColor:
                  s <= step ? theme.colors.lavender : theme.colors.surface2,
              },
            ]}
          />
        ))}
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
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
              BUSINESS NAME
            </Text>
            <TextInput
              value={businessName}
              onChangeText={setBusinessName}
              placeholder="e.g. Harbour Roasters"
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
              BUSINESS CATEGORY
            </Text>
            <View style={styles.chipWrap}>
              {CATEGORIES.map((cat) => {
                const selected = category === cat;
                return (
                  <TouchableOpacity
                    key={cat}
                    onPress={() => setCategory(cat)}
                    style={[
                      styles.chip,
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
                      style={[
                        styles.chipText,
                        {
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.text,
                        },
                      ]}
                    >
                      {cat}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              ABN / TAX ID (OPTIONAL)
            </Text>
            <TextInput
              value={abn}
              onChangeText={setAbn}
              placeholder="Optional business registration number"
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
          </View>
        ) : null}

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
              LOCATION NAME
            </Text>
            <TextInput
              value={locationName}
              onChangeText={setLocationName}
              placeholder="e.g. Surry Hills Flagship"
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
              STREET ADDRESS
            </Text>
            <TextInput
              value={address}
              onChangeText={setAddress}
              placeholder="123 Crown St, Surry Hills NSW 2010"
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
              COORDINATES FOR NEARBY PASS ALERTS (OPTIONAL)
            </Text>
            <View style={styles.rowGap}>
              <TextInput
                value={latText}
                onChangeText={setLatText}
                placeholder="Latitude (e.g. -33.888)"
                placeholderTextColor={theme.colors.faint}
                keyboardType="numbers-and-punctuation"
                style={[
                  styles.input,
                  styles.halfInput,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              <TextInput
                value={lngText}
                onChangeText={setLngText}
                placeholder="Longitude (e.g. 151.214)"
                placeholderTextColor={theme.colors.faint}
                keyboardType="numbers-and-punctuation"
                style={[
                  styles.input,
                  styles.halfInput,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              TIMEZONE
            </Text>
            <View style={styles.chipWrap}>
              {TIMEZONES.map((tz) => {
                const selected = timeZone === tz;
                return (
                  <TouchableOpacity
                    key={tz}
                    onPress={() => setTimeZone(tz)}
                    style={[
                      styles.chip,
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
                      style={[
                        styles.chipText,
                        {
                          color: selected
                            ? theme.colors.darkText
                            : theme.colors.text,
                        },
                      ]}
                    >
                      {tz}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ) : null}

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
              REWARD DESCRIPTION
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

            <View style={styles.stepperCard}>
              <View>
                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  STAMPS TO REWARD (4-12)
                </Text>
                <Text style={[styles.stepperNum, { color: theme.colors.text }]}>
                  {target} stamps
                </Text>
              </View>
              <View style={styles.stepperBtns}>
                <TouchableOpacity
                  accessibilityLabel="Decrease target"
                  onPress={() => setTarget((t) => Math.max(4, t - 1))}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="remove" size={20} color={theme.colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityLabel="Increase target"
                  onPress={() => setTarget((t) => Math.min(12, t + 1))}
                  style={[
                    styles.stepBtn,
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

            <View style={styles.stepperCard}>
              <View>
                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  DAILY STAMP LIMIT PER CUSTOMER
                </Text>
                <Text style={[styles.stepperNum, { color: theme.colors.text }]}>
                  {dailyLimit} / day
                </Text>
              </View>
              <View style={styles.stepperBtns}>
                <TouchableOpacity
                  onPress={() => setDailyLimit((d) => Math.max(1, d - 1))}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="remove" size={20} color={theme.colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setDailyLimit((d) => Math.min(10, d + 1))}
                  style={[
                    styles.stepBtn,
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

            <View style={styles.stepperCard}>
              <View>
                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  STAMP COOLDOWN (SECONDS)
                </Text>
                <Text style={[styles.stepperNum, { color: theme.colors.text }]}>
                  {cooldownSeconds}s
                </Text>
              </View>
              <View style={styles.stepperBtns}>
                <TouchableOpacity
                  onPress={() => setCooldownSeconds((c) => Math.max(0, c - 15))}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="remove" size={20} color={theme.colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setCooldownSeconds((c) => Math.min(300, c + 15))}
                  style={[
                    styles.stepBtn,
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
          </View>
        ) : null}

        {step === 4 ? (
          <View style={{ gap: 14 }}>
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
                BRAND COLOR
              </Text>
              <View style={styles.swatchRow}>
                {BRAND_COLORS.map((swatch) => (
                  <TouchableOpacity
                    key={swatch.value}
                    accessibilityLabel={swatch.name}
                    onPress={() => setBrandColor(swatch.value)}
                    style={[
                      styles.swatch,
                      {
                        backgroundColor: swatch.value,
                        borderColor:
                          cleanHex.toLowerCase() === swatch.value.toLowerCase()
                            ? theme.colors.text
                            : theme.colors.border,
                        borderWidth:
                          cleanHex.toLowerCase() === swatch.value.toLowerCase()
                            ? 3
                            : 1,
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
                  style={[
                    styles.contrastText,
                    { color: wcagPass ? theme.colors.green : theme.colors.red },
                  ]}
                >
                  WCAG AA Contrast: {ratio}:1 ({ink === "#FFFFFF" ? "White" : "Dark"}{" "}
                  ink) - {wcagPass ? "Pass" : "Low contrast"}
                </Text>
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
                          borderColor: selected
                            ? theme.colors.lavenderDeep
                            : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          {
                            color: selected
                              ? theme.colors.darkText
                              : theme.colors.text,
                          },
                        ]}
                      >
                        {c.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <PassPreview
              draft={{
                businessName: businessName || "Your Business",
                reward: rewardText,
                target,
                brandColor: cleanHex,
                cover: coverStyle,
                photoUrl: "",
              }}
              stamps={Math.min(3, target)}
              qrValue={`${apiClient.getBaseUrl()}/p/preview`}
            />
          </View>
        ) : null}

        {error ? (
          <View
            style={[
              styles.errorBox,
              {
                borderColor: theme.colors.red,
                backgroundColor: "rgba(255,122,122,0.12)",
              },
            ]}
          >
            <Ionicons name="alert-circle" size={18} color={theme.colors.red} />
            <Text style={[styles.errorText, { color: theme.colors.red }]}>
              {error}
            </Text>
          </View>
        ) : null}

        <View style={styles.navRow}>
          {step > 1 ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setStep((s) => (s - 1) as 1 | 2 | 3 | 4);
              }}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.secondaryBtnText, { color: theme.colors.text }]}>
                Back
              </Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            onPress={step < 4 ? handleNext : handlePublish}
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.colors.lavender },
              busy && { opacity: 0.6 },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={theme.colors.darkText} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: theme.colors.darkText }]}>
                {step < 4 ? "Continue" : "Publish & Start 30-Day Free Trial"}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 12,
    padding: 18,
  },
  chip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: {
    fontSize: 13,
    fontWeight: "600",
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
  contrastText: {
    flex: 1,
    ...type.caption,
    fontWeight: "600",
  },
  errorBox: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
    padding: 12,
  },
  errorText: {
    flex: 1,
    ...type.caption,
  },
  halfInput: {
    flex: 1,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    fontSize: 15,
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  kicker: {
    ...type.label,
  },
  label: {
    ...type.label,
    marginTop: 4,
  },
  navRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 18,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flex: 1,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 16,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  progressDot: {
    borderRadius: 999,
    flex: 1,
    height: 5,
  },
  progressRow: {
    flexDirection: "row",
    gap: 6,
    marginBottom: 14,
    paddingHorizontal: spacing.screen,
  },
  root: {
    flex: 1,
  },
  rowGap: {
    flexDirection: "row",
    gap: 10,
  },
  scroll: {
    paddingBottom: 48,
    paddingHorizontal: spacing.screen,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 20,
  },
  secondaryBtnText: {
    fontSize: 15,
    fontWeight: "600",
  },
  signOutPill: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 14,
  },
  signOutText: {
    fontSize: 13,
    fontWeight: "600",
  },
  stepBtn: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  stepperBtns: {
    flexDirection: "row",
    gap: 8,
  },
  stepperCard: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
  },
  stepperNum: {
    fontSize: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    marginTop: 2,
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
  title: {
    ...type.title,
    marginTop: 2,
  },
  topBar: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.screen,
    paddingVertical: 12,
  },
});
