import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { ApiError, apiClient, generateIdempotencyKey } from "../lib/api";
import type {
  LocationRecord,
  MerchantPassView,
  MerchantSummary,
  ProgramRecord,
  StampTransactionResult,
} from "../lib/contracts";
import type { QueuedStamp } from "../lib/offlineQueue";
import { QrCode } from "../components/QrCode";
import { spacing, type, useTheme } from "../theme";

type ScanMode = "scan" | "counter-qr" | "nfc";

interface ResultNotice {
  ok: boolean;
  title: string;
  message: string;
  transaction?: StampTransactionResult;
  cooldownSeconds?: number;
}

interface StampScreenProps {
  merchant: MerchantSummary;
  location: LocationRecord | null;
  program: ProgramRecord | null;
  kioskStaffName: string | null;
  pendingQueue: QueuedStamp[];
  droppedQueue: QueuedStamp[];
  onOpenLocationSwitcher: () => void;
  onUnlockKiosk?: () => void;
  onEnqueueOfflineStamp: (passId: string) => void;
  onSyncNow: () => Promise<void>;
  onRetryDropped: () => void;
  onClearQueue: () => void;
}

function extractPassIdFromScan(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  try {
    const url = new URL(trimmed);
    const segments = url.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      return decodeURIComponent(last);
    }
  } catch {
    // Raw passId string, not a URL
  }
  return trimmed;
}

export function StampScreen({
  merchant,
  location,
  program,
  kioskStaffName,
  pendingQueue,
  droppedQueue,
  onOpenLocationSwitcher,
  onUnlockKiosk,
  onEnqueueOfflineStamp,
  onSyncNow,
  onRetryDropped,
  onClearQueue,
}: StampScreenProps) {
  const { theme } = useTheme();
  const [mode, setMode] = useState<ScanMode>("scan");
  const [permission, requestPermission] = useCameraPermissions();
  const [torchOn, setTorchOn] = useState(false);
  const [scanPaused, setScanPaused] = useState(false);
  const lastScanRef = useRef<{ value: string; at: number }>({ value: "", at: 0 });

  // Manual lookup
  const [manualPassId, setManualPassId] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Scanned pass sheet (M08)
  const [activePass, setActivePass] = useState<MerchantPassView | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Confirmation / blocked modal (M09)
  const [resultModal, setResultModal] = useState<ResultNotice | null>(null);

  // Counter QR (M10)
  const [qrKind, setQrKind] = useState<"enroll" | "checkin">("enroll");
  const [counterQr, setCounterQr] = useState<{
    code: string;
    url: string;
    expiresAt: string;
  } | null>(null);
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  // Offline Queue drawer (M12)
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  const totalQueueBadge = pendingQueue.length + droppedQueue.length;

  const lookupPassById = useCallback(
    async (rawId: string) => {
      const passId = extractPassIdFromScan(rawId);
      if (!passId) {
        setLookupError("Enter or scan a valid customer pass ID.");
        return;
      }
      setLookupError(null);
      setLookupBusy(true);
      setScanPaused(true);
      try {
        const res = await apiClient.lookupPass(passId, merchant.businessId);
        setActivePass(res.pass);
        if (Platform.OS !== "web") {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        }
      } catch (err) {
        setScanPaused(false);
        const message =
          err instanceof ApiError
            ? err.message
            : "Could not look up that pass. Check your connection.";
        setLookupError(message);
      } finally {
        setLookupBusy(false);
      }
    },
    [merchant.businessId],
  );

  const handleBarcodeScanned = useCallback(
    ({ data }: { data: string }) => {
      if (scanPaused || lookupBusy || activePass !== null) {
        return;
      }
      const now = Date.now();
      if (
        lastScanRef.current.value === data &&
        now - lastScanRef.current.at < 2500
      ) {
        return;
      }
      lastScanRef.current = { value: data, at: now };
      void lookupPassById(data);
    },
    [scanPaused, lookupBusy, activePass, lookupPassById],
  );

  // Mint Counter QR (M10)
  const mintCounterQr = useCallback(async () => {
    if (!location || !program) {
      setQrError("Select an active location and published program first.");
      return;
    }
    setQrBusy(true);
    setQrError(null);
    try {
      const res = await apiClient.mintCounterQr(merchant.businessId, {
        locationId: location.id,
        programId: program.id,
        kind: qrKind,
      });
      setCounterQr(res);
      const ms = Math.max(0, new Date(res.expiresAt).getTime() - Date.now());
      setQrSecondsLeft(Math.ceil(ms / 1000));
    } catch (err) {
      setQrError(
        err instanceof ApiError
          ? err.message
          : "Could not mint counter QR code.",
      );
    } finally {
      setQrBusy(false);
    }
  }, [location, merchant.businessId, program, qrKind]);

  useEffect(() => {
    if (mode !== "counter-qr") {
      return;
    }
    void mintCounterQr();
  }, [mode, qrKind, mintCounterQr]);

  useEffect(() => {
    if (mode !== "counter-qr" || !counterQr || qrError) {
      return;
    }
    const timer = setInterval(() => {
      const ms = new Date(counterQr.expiresAt).getTime() - Date.now();
      if (ms <= 0) {
        setQrSecondsLeft(0);
        if (!qrBusy) {
          void mintCounterQr();
        }
      } else {
        setQrSecondsLeft(Math.ceil(ms / 1000));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [mode, counterQr, qrError, qrBusy, mintCounterQr]);

  async function handleIssueStamp() {
    if (!activePass || !location) {
      return;
    }
    setActionBusy(true);
    const idempotencyKey = generateIdempotencyKey();
    try {
      const res = await apiClient.issueStamp(
        {
          businessId: merchant.businessId,
          membershipId: activePass.membershipId,
          passId: activePass.passId,
          locationId: location.id,
          method: "QR",
          count: 1,
        },
        idempotencyKey,
      );
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setActivePass(null);
      setScanPaused(false);
      setResultModal({
        ok: true,
        title: res.transaction.rewardAvailable
          ? "Reward Unlocked!"
          : res.transaction.duplicate
            ? "Already Recorded"
            : "Stamp Added",
        message: res.transaction.duplicate
          ? "Duplicate request safely ignored by idempotency protection."
          : `New balance: ${res.transaction.balance} / ${res.transaction.target} stamps.${res.transaction.walletQueued ? " Wallet update queued." : ""}`,
        transaction: res.transaction,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        onEnqueueOfflineStamp(activePass.passId);
        setActivePass(null);
        setScanPaused(false);
        setResultModal({
          ok: true,
          title: "Queued Offline",
          message:
            "No network connection. This stamp has been saved to the Offline Queue and will sync automatically when back online.",
        });
      } else {
        if (Platform.OS !== "web") {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        }
        const retrySeconds =
          err instanceof ApiError &&
          typeof err.details?.retryAfterSeconds === "number"
            ? err.details.retryAfterSeconds
            : undefined;
        setActivePass(null);
        setScanPaused(false);
        setResultModal({
          ok: false,
          title: "Stamp Blocked",
          message:
            err instanceof ApiError
              ? err.message
              : "Could not record stamp. Please try again.",
          cooldownSeconds: retrySeconds,
        });
      }
    } finally {
      setActionBusy(false);
    }
  }

  async function handleRedeem(kind: "reward" | "birthday") {
    if (!activePass || !location) {
      return;
    }
    setActionBusy(true);
    try {
      const res = await apiClient.redeemReward({
        businessId: merchant.businessId,
        membershipId: activePass.membershipId,
        passId: activePass.passId,
        locationId: location.id,
        kind,
      });
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setActivePass(null);
      setScanPaused(false);
      setResultModal({
        ok: true,
        title: kind === "birthday" ? "Birthday Treat Claimed" : "Reward Redeemed",
        message: `Updated balance: ${res.transaction.balance} / ${res.transaction.target}.${res.transaction.walletQueued ? " Wallet pass update queued." : ""}`,
        transaction: res.transaction,
      });
    } catch (err) {
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
      setActivePass(null);
      setScanPaused(false);
      setResultModal({
        ok: false,
        title: "Redemption Blocked",
        message:
          err instanceof ApiError
            ? err.message
            : "Could not complete redemption.",
      });
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSyncQueue() {
    setSyncBusy(true);
    try {
      await onSyncNow();
    } finally {
      setSyncBusy(false);
    }
  }

  return (
    <View style={styles.root}>
      {/* Top Counter Header */}
      <View style={styles.headerRow}>
        <TouchableOpacity
          accessibilityRole="button"
          disabled={kioskStaffName !== null}
          onPress={onOpenLocationSwitcher}
          style={[
            styles.locationPill,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name="storefront-outline"
            size={18}
            color={theme.colors.lavenderDeep}
          />
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={[styles.merchantName, { color: theme.colors.text }]}
            >
              {merchant.name}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.locationName, { color: theme.colors.muted }]}
            >
              {location ? location.name : "No location selected"}
              {kioskStaffName ? ` - Kiosk (${kioskStaffName})` : ""}
            </Text>
          </View>
          {kioskStaffName === null ? (
            <Ionicons
              name="chevron-down"
              size={18}
              color={theme.colors.muted}
            />
          ) : null}
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityLabel="Offline Queue"
          accessibilityRole="button"
          onPress={() => setQueueDrawerOpen(true)}
          style={[
            styles.queueBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor:
                totalQueueBadge > 0 ? theme.colors.peach : theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name="cloud-upload-outline"
            size={20}
            color={
              totalQueueBadge > 0 ? theme.colors.peach : theme.colors.text
            }
          />
          {totalQueueBadge > 0 ? (
            <View
              style={[styles.badge, { backgroundColor: theme.colors.peach }]}
            >
              <Text style={styles.badgeText}>{totalQueueBadge}</Text>
            </View>
          ) : null}
        </TouchableOpacity>

        {kioskStaffName !== null && onUnlockKiosk ? (
          <TouchableOpacity
            accessibilityLabel="Unlock Kiosk Mode"
            accessibilityRole="button"
            onPress={onUnlockKiosk}
            style={[
              styles.queueBtn,
              {
                backgroundColor: theme.colors.lavender,
                borderColor: theme.colors.lavenderDeep,
              },
            ]}
          >
            <Ionicons
              name="lock-open-outline"
              size={20}
              color={theme.colors.darkText}
            />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Mode Tabs */}
      <View
        style={[
          styles.modeBar,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      >
        {(
          [
            { key: "scan", label: "Scan Pass" },
            { key: "counter-qr", label: "Counter QR" },
            { key: "nfc", label: "NFC" },
          ] as const
        ).map((tab) => {
          const active = mode === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setMode(tab.key)}
              style={[
                styles.modeTab,
                active && { backgroundColor: theme.colors.lavender },
              ]}
            >
              <Text
                style={[
                  styles.modeTabText,
                  {
                    color: active
                      ? theme.colors.darkText
                      : theme.colors.muted,
                  },
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* MODE 1: Live Camera Scanner + Manual Lookup (M07) */}
      {mode === "scan" ? (
        <View style={styles.sectionStack}>
          <View
            style={[
              styles.cameraCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            {Platform.OS === "web" ? (
              <View style={styles.cameraFallback}>
                <Ionicons
                  name="camera-outline"
                  size={34}
                  color={theme.colors.muted}
                />
                <Text style={[styles.fallbackTitle, { color: theme.colors.text }]}>
                  Camera scanner runs on iOS & Android
                </Text>
                <Text style={[styles.fallbackSub, { color: theme.colors.muted }]}>
                  Use manual pass lookup below on web browsers.
                </Text>
              </View>
            ) : !permission ? (
              <View style={styles.cameraFallback}>
                <ActivityIndicator color={theme.colors.lavender} />
              </View>
            ) : !permission.granted ? (
              <View style={styles.cameraFallback}>
                <Ionicons
                  name="camera-outline"
                  size={36}
                  color={theme.colors.lavender}
                />
                <Text style={[styles.fallbackTitle, { color: theme.colors.text }]}>
                  Camera access needed to scan passes
                </Text>
                <Text style={[styles.fallbackSub, { color: theme.colors.muted }]}>
                  Point your device at a customer's Apple or Google Wallet QR code.
                </Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => void requestPermission()}
                  style={[
                    styles.primaryBtn,
                    { backgroundColor: theme.colors.lavender, marginTop: 10 },
                  ]}
                >
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Allow Camera Access
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.cameraWrap}>
                <CameraView
                  style={styles.camera}
                  facing="back"
                  enableTorch={torchOn}
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={handleBarcodeScanned}
                />
                <View style={styles.scannerOverlay} pointerEvents="box-none">
                  <View style={styles.reticle} />
                  <TouchableOpacity
                    accessibilityLabel={torchOn ? "Turn off torch" : "Turn on torch"}
                    accessibilityRole="button"
                    onPress={() => setTorchOn((v) => !v)}
                    style={styles.torchBtn}
                  >
                    <Ionicons
                      name={torchOn ? "flash" : "flash-outline"}
                      size={20}
                      color="#FFFFFF"
                    />
                    <Text style={styles.torchText}>
                      {torchOn ? "Torch On" : "Torch"}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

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
              MANUAL PASS LOOKUP
            </Text>
            <View style={styles.lookupRow}>
              <TextInput
                value={manualPassId}
                onChangeText={setManualPassId}
                placeholder="Paste pass ID or scan code"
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
              <TouchableOpacity
                accessibilityRole="button"
                disabled={lookupBusy}
                onPress={() => void lookupPassById(manualPassId)}
                style={[
                  styles.lookupBtn,
                  { backgroundColor: theme.colors.lavender },
                ]}
              >
                {lookupBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Find
                  </Text>
                )}
              </TouchableOpacity>
            </View>
            {lookupError ? (
              <Text style={[styles.errorText, { color: theme.colors.red }]}>
                {lookupError}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* MODE 2: Rotating Counter QR (M10) */}
      {mode === "counter-qr" ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
              alignItems: "center",
              gap: 14,
            },
          ]}
        >
          <View style={styles.kindRow}>
            {(
              [
                { key: "enroll", label: "New Customer Join" },
                { key: "checkin", label: "Check-In QR" },
              ] as const
            ).map((opt) => {
              const selected = qrKind === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => setQrKind(opt.key)}
                  style={[
                    styles.kindChip,
                    {
                      backgroundColor: selected
                        ? theme.colors.lavender
                        : theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.kindChipText,
                      {
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                      },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {qrBusy && !counterQr ? (
            <ActivityIndicator
              size="large"
              color={theme.colors.lavender}
              style={{ marginVertical: 32 }}
            />
          ) : counterQr ? (
            <>
              <QrCode value={counterQr.url} size={200} />
              <Text style={[styles.qrTimer, { color: theme.colors.text }]}>
                Rotates in {qrSecondsLeft}s
              </Text>
              <Text style={[styles.qrSub, { color: theme.colors.muted }]}>
                Code: {counterQr.code} - Server-minted single-location QR
              </Text>
            </>
          ) : null}

          {qrError ? (
            <Text style={[styles.errorText, { color: theme.colors.red }]}>
              {qrError}
            </Text>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            disabled={qrBusy}
            onPress={() => void mintCounterQr()}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons name="refresh" size={18} color={theme.colors.text} />
            <Text style={[styles.secondaryBtnText, { color: theme.colors.text }]}>
              Rotate QR Now
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* MODE 3: Honest Hardware-Gated NFC Status (M11) */}
      {mode === "nfc" ? (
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
          <View style={styles.nfcHeader}>
            <Ionicons
              name="wifi-outline"
              size={28}
              color={theme.colors.lavenderDeep}
            />
            <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
              NFC Tap Status
            </Text>
          </View>
          <Text style={[styles.bodyText, { color: theme.colors.muted }]}>
            {Platform.OS === "ios"
              ? "Apple Wallet VAS NFC requires an Apple VAS merchant certificate and compatible NFC terminal hardware. Standard iOS counter devices should use Scan Pass or Counter QR."
              : Platform.OS === "android"
                ? "Google Wallet Smart Tap NFC requires a registered Smart Tap collector ID and hardware NFC reader. Use Scan Pass or Counter QR on standard Android phones."
                : "NFC hardware is not available in web browsers. Use Scan Pass on mobile or Manual Pass Lookup."}
          </Text>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons
              name="hardware-chip-outline"
              size={18}
              color={theme.colors.muted}
            />
            <Text style={[styles.statusPillText, { color: theme.colors.muted }]}>
              Hardware Entitlement Required - Not Active on This Device
            </Text>
          </View>
        </View>
      ) : null}

      {/* M08: Scanned Pass Action Sheet */}
      <Modal
        visible={activePass !== null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setActivePass(null);
          setScanPaused(false);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            {activePass ? (
              <>
                <LinearGradient
                  colors={theme.gradientHero}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.passHero}
                >
                  <View style={styles.passHeroTop}>
                    <Text style={styles.passCustomer}>
                      {activePass.customerName || "Valued Customer"}
                    </Text>
                    <View style={styles.passStateBadge}>
                      <Text style={styles.passStateText}>
                        {String(activePass.state || "active").toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.passCount}>
                    {activePass.stamps}
                    <Text style={styles.passTarget}>
                      {" "}
                      / {activePass.target}
                    </Text>
                  </Text>
                  <Text style={styles.passReward}>
                    {activePass.programReward}
                  </Text>
                  <View style={styles.dotsRow}>
                    {Array.from(
                      { length: Math.min(20, activePass.target) },
                      (_, i) => (
                        <View
                          key={`sheet-dot-${i}`}
                          style={[
                            styles.sheetDot,
                            i < activePass.stamps
                              ? styles.sheetDotOn
                              : styles.sheetDotOff,
                          ]}
                        />
                      ),
                    )}
                  </View>
                  <Text style={styles.passMeta}>
                    Visits: {activePass.totalVisits} - Pass: {activePass.passId}
                  </Text>
                </LinearGradient>

                {activePass.birthdayToday ? (
                  <View
                    style={[
                      styles.birthdayBanner,
                      {
                        backgroundColor: "rgba(255,179,217,0.18)",
                        borderColor: theme.colors.pink,
                      },
                    ]}
                  >
                    <Ionicons name="gift" size={18} color={theme.colors.pink} />
                    <Text
                      style={[
                        styles.birthdayText,
                        { color: theme.colors.text },
                      ]}
                    >
                      Customer's birthday is today! Birthday treat eligible.
                    </Text>
                  </View>
                ) : null}

                <View style={styles.sheetActions}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    disabled={actionBusy}
                    onPress={() => void handleIssueStamp()}
                    style={[
                      styles.primaryBtn,
                      { backgroundColor: theme.colors.lavender },
                    ]}
                  >
                    {actionBusy ? (
                      <ActivityIndicator color={theme.colors.darkText} />
                    ) : (
                      <Text
                        style={[
                          styles.primaryBtnText,
                          { color: theme.colors.darkText },
                        ]}
                      >
                        +1 Stamp
                      </Text>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    accessibilityRole="button"
                    disabled={
                      actionBusy ||
                      (activePass.stamps < activePass.target &&
                        activePass.state !== "reward-earned")
                    }
                    onPress={() => void handleRedeem("reward")}
                    style={[
                      styles.primaryBtn,
                      {
                        backgroundColor:
                          activePass.stamps >= activePass.target ||
                          activePass.state === "reward-earned"
                            ? theme.colors.green
                            : theme.colors.surface2,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.primaryBtnText,
                        {
                          color:
                            activePass.stamps >= activePass.target ||
                            activePass.state === "reward-earned"
                              ? theme.colors.darkText
                              : theme.colors.faint,
                        },
                      ]}
                    >
                      Redeem Reward
                    </Text>
                  </TouchableOpacity>

                  {activePass.birthdayToday ? (
                    <TouchableOpacity
                      accessibilityRole="button"
                      disabled={actionBusy}
                      onPress={() => void handleRedeem("birthday")}
                      style={[
                        styles.primaryBtn,
                        { backgroundColor: theme.colors.pink },
                      ]}
                    >
                      <Text
                        style={[
                          styles.primaryBtnText,
                          { color: theme.colors.darkText },
                        ]}
                      >
                        Claim Birthday Treat
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => {
                      setActivePass(null);
                      setScanPaused(false);
                    }}
                    style={[
                      styles.secondaryBtn,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.secondaryBtnText,
                        { color: theme.colors.text },
                      ]}
                    >
                      Cancel
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>

      {/* M09: Result Confirmation / Blocked Modal */}
      <Modal
        visible={resultModal !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setResultModal(null)}
      >
        <View style={styles.centerBackdrop}>
          <View
            style={[
              styles.resultCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: resultModal?.ok
                  ? theme.colors.green
                  : theme.colors.red,
              },
            ]}
          >
            <Ionicons
              name={resultModal?.ok ? "checkmark-circle" : "close-circle"}
              size={48}
              color={resultModal?.ok ? theme.colors.green : theme.colors.red}
            />
            <Text style={[styles.resultTitle, { color: theme.colors.text }]}>
              {resultModal?.title}
            </Text>
            <Text style={[styles.resultMsg, { color: theme.colors.muted }]}>
              {resultModal?.message}
            </Text>
            {resultModal?.cooldownSeconds ? (
              <Text style={[styles.cooldownText, { color: theme.colors.peach }]}>
                Cooldown remaining: {resultModal.cooldownSeconds}s
              </Text>
            ) : null}
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => setResultModal(null)}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: theme.colors.lavender,
                  marginTop: 14,
                  width: "100%",
                },
              ]}
            >
              <Text
                style={[styles.primaryBtnText, { color: theme.colors.darkText }]}
              >
                Done
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* M12: Offline Queue Drawer */}
      <Modal
        visible={queueDrawerOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setQueueDrawerOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                maxHeight: "78%",
              },
            ]}
          >
            <View style={styles.drawerHeader}>
              <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
                Offline Sync Queue
              </Text>
              <TouchableOpacity
                onPress={() => setQueueDrawerOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingBottom: 12 }}
            >
              {pendingQueue.length === 0 && droppedQueue.length === 0 ? (
                <Text style={[styles.bodyText, { color: theme.colors.muted }]}>
                  All stamps are synced with the server.
                </Text>
              ) : null}

              {pendingQueue.map((item) => (
                <View
                  key={item.id}
                  style={[
                    styles.queueItem,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.queuePass, { color: theme.colors.text }]}>
                      Pass: {item.passId}
                    </Text>
                    <Text style={[styles.queueMeta, { color: theme.colors.muted }]}>
                      {item.attempts === 0
                        ? "Pending sync"
                        : `Retrying (attempt ${item.attempts}/3)`}
                    </Text>
                  </View>
                  <Ionicons
                    name="time-outline"
                    size={20}
                    color={theme.colors.peach}
                  />
                </View>
              ))}

              {droppedQueue.map((item) => (
                <View
                  key={item.id}
                  style={[
                    styles.queueItem,
                    {
                      backgroundColor: "rgba(255,122,122,0.12)",
                      borderColor: theme.colors.red,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.queuePass, { color: theme.colors.text }]}>
                      Pass: {item.passId}
                    </Text>
                    <Text style={[styles.queueMeta, { color: theme.colors.red }]}>
                      Failed after {item.attempts} attempts
                    </Text>
                  </View>
                  <Ionicons
                    name="alert-circle"
                    size={20}
                    color={theme.colors.red}
                  />
                </View>
              ))}
            </ScrollView>

            <View style={{ gap: 10, marginTop: 10 }}>
              <TouchableOpacity
                disabled={syncBusy}
                onPress={() => void handleSyncQueue()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender },
                ]}
              >
                {syncBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Sync Now
                  </Text>
                )}
              </TouchableOpacity>

              {droppedQueue.length > 0 ? (
                <TouchableOpacity
                  onPress={onRetryDropped}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.secondaryBtnText,
                      { color: theme.colors.text },
                    ]}
                  >
                    Retry Failed Items
                  </Text>
                </TouchableOpacity>
              ) : null}

              {totalQueueBadge > 0 ? (
                <TouchableOpacity
                  onPress={onClearQueue}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: "transparent",
                      borderColor: theme.colors.red,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.secondaryBtnText,
                      { color: theme.colors.red },
                    ]}
                  >
                    Dismiss Queue
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    borderRadius: 999,
    height: 20,
    justifyContent: "center",
    minWidth: 20,
    paddingHorizontal: 5,
    position: "absolute",
    right: -4,
    top: -4,
  },
  badgeText: {
    color: "#17171E",
    fontSize: 11,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  birthdayBanner: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
    padding: 12,
  },
  birthdayText: {
    flex: 1,
    ...type.caption,
    fontWeight: "600",
  },
  bodyText: {
    ...type.body,
  },
  camera: {
    height: 280,
    width: "100%",
  },
  cameraCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    overflow: "hidden",
  },
  cameraFallback: {
    alignItems: "center",
    gap: 8,
    justifyContent: "center",
    minHeight: 200,
    padding: 22,
  },
  cameraWrap: {
    position: "relative",
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    padding: spacing.card,
  },
  cardTitle: {
    ...type.section,
  },
  centerBackdrop: {
    backgroundColor: "rgba(0,0,0,0.68)",
    flex: 1,
    justifyContent: "center",
    padding: spacing.screen,
  },
  closeIcon: {
    alignItems: "center",
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  cooldownText: {
    marginTop: 8,
    ...type.bodyStrong,
    fontVariant: ["tabular-nums"],
  },
  dotsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 12,
  },
  drawerHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  errorText: {
    marginTop: 8,
    ...type.caption,
  },
  fallbackSub: {
    textAlign: "center",
    ...type.caption,
  },
  fallbackTitle: {
    textAlign: "center",
    ...type.bodyStrong,
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flex: 1,
    fontSize: 15,
    minHeight: spacing.touchMin,
    paddingHorizontal: 14,
  },
  kindChip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    minHeight: 42,
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  kindChipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  kindRow: {
    flexDirection: "row",
    gap: 8,
  },
  label: {
    ...type.label,
    marginBottom: 8,
  },
  locationName: {
    ...type.caption,
  },
  locationPill: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  lookupBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    minWidth: 74,
    paddingHorizontal: 14,
  },
  lookupRow: {
    flexDirection: "row",
    gap: 8,
  },
  merchantName: {
    ...type.bodyStrong,
  },
  modalBackdrop: {
    backgroundColor: "rgba(0,0,0,0.65)",
    flex: 1,
    justifyContent: "flex-end",
  },
  modeBar: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    padding: 4,
  },
  modeTab: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    flex: 1,
    justifyContent: "center",
    minHeight: spacing.touchMin,
  },
  modeTabText: {
    fontSize: 13,
    fontWeight: "700",
  },
  nfcHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  passCount: {
    color: "#17171E",
    marginTop: 6,
    ...type.heroSmall,
  },
  passCustomer: {
    color: "#17171E",
    flex: 1,
    ...type.section,
  },
  passHero: {
    borderRadius: spacing.radiusInner,
    padding: 18,
  },
  passHeroTop: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  passMeta: {
    color: "#17171E",
    marginTop: 10,
    opacity: 0.72,
    ...type.caption,
  },
  passReward: {
    color: "#17171E",
    marginTop: 2,
    opacity: 0.85,
    ...type.bodyStrong,
  },
  passStateBadge: {
    backgroundColor: "#17171E",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  passStateText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "700",
  },
  passTarget: {
    fontSize: 22,
    fontWeight: "600",
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 50,
    paddingHorizontal: 18,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
  },
  qrSub: {
    textAlign: "center",
    ...type.caption,
  },
  qrTimer: {
    ...type.section,
    fontVariant: ["tabular-nums"],
  },
  queueBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    height: 52,
    justifyContent: "center",
    position: "relative",
    width: 52,
  },
  queueItem: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    padding: 12,
  },
  queueMeta: {
    marginTop: 2,
    ...type.caption,
  },
  queuePass: {
    ...type.bodyStrong,
  },
  resultCard: {
    alignItems: "center",
    borderRadius: spacing.radiusCard,
    borderWidth: 1.5,
    padding: 24,
  },
  resultMsg: {
    marginTop: 8,
    textAlign: "center",
    ...type.body,
  },
  resultTitle: {
    marginTop: 10,
    ...type.section,
  },
  reticle: {
    borderColor: "rgba(255,255,255,0.8)",
    borderRadius: 20,
    borderWidth: 2,
    height: 168,
    width: 168,
  },
  root: {
    gap: 14,
  },
  scannerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 18,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: "600",
  },
  sectionStack: {
    gap: 14,
  },
  sheet: {
    borderTopLeftRadius: spacing.radiusCard,
    borderTopRightRadius: spacing.radiusCard,
    borderWidth: 1,
    padding: spacing.screen,
    paddingBottom: 28,
  },
  sheetActions: {
    gap: 10,
    marginTop: 14,
  },
  sheetDot: {
    borderRadius: 999,
    height: 14,
    width: 14,
  },
  sheetDotOff: {
    borderColor: "#17171E",
    borderWidth: 1.5,
    opacity: 0.45,
  },
  sheetDotOn: {
    backgroundColor: "#17171E",
  },
  statusPill: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    padding: 12,
  },
  statusPillText: {
    flex: 1,
    ...type.caption,
    fontWeight: "600",
  },
  torchBtn: {
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.6)",
    borderRadius: 999,
    bottom: 14,
    flexDirection: "row",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    position: "absolute",
    right: 14,
  },
  torchText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "600",
  },
});
