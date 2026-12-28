import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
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
import {
  ApiError,
  apiClient,
  generateIdempotencyKey,
  type CustomerListItem,
} from "../lib/api";
import type {
  LocationRecord,
  MerchantPassView,
  MerchantSummary,
  ProgramRecord,
  RecentCounterEvent,
  StampTransactionResult,
} from "../lib/contracts";
import type { QueuedStamp } from "../lib/offlineQueue";
import { QrCode } from "../components/QrCode";
import { spacing, type, useTheme } from "../theme";

type ScanMode = "scan" | "counter-qr" | "search";

const STAMP_COUNTS = [1, 2, 3, 4, 5] as const;

interface ResultNotice {
  ok: boolean;
  title: string;
  message: string;
  transaction?: StampTransactionResult;
  cooldownSeconds?: number;
}

interface UndoBannerState {
  eventId: string;
  count: number;
  customerName: string;
  memberCode: string;
  expiresAtMs: number;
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
    // Raw passId or #MEMBER code, not a URL
  }
  return trimmed.replace(/^#/, "");
}

function formatMemberCode(
  memberCode: string | null | undefined,
  passId: string,
): string {
  if (memberCode && memberCode.trim().length > 0) {
    const clean = memberCode.trim().replace(/^#/, "").toUpperCase();
    return `#${clean}`;
  }
  return `#${passId.slice(-6).toUpperCase()}`;
}

function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function describeEvent(ev: RecentCounterEvent): string {
  switch (ev.kind) {
    case "stamp":
      return `+${ev.delta} stamp${ev.delta === 1 ? "" : "s"}`;
    case "redeem":
      return "Reward redeemed";
    case "undo":
      return `Undone (${ev.delta})`;
    case "milestone":
      return "Milestone claimed";
    case "referral":
      return `+${ev.delta} referral`;
    case "bonus":
      return `+${ev.delta} bonus`;
    default:
      return `${ev.kind} (${ev.delta})`;
  }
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

  // Live Customer Search + direct #CODE lookup
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CustomerListItem[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Scanned / selected pass action sheet (M08)
  const [activePass, setActivePass] = useState<MerchantPassView | null>(null);
  const [stampCount, setStampCount] = useState<number>(1);
  const [actionBusy, setActionBusy] = useState(false);

  // Confirmation / blocked modal (M09)
  const [resultModal, setResultModal] = useState<ResultNotice | null>(null);

  // 30-second Undo banner
  const [undoBanner, setUndoBanner] = useState<UndoBannerState | null>(null);
  const [undoSecondsLeft, setUndoSecondsLeft] = useState(0);
  const [undoingEventId, setUndoingEventId] = useState<string | null>(null);

  // Recent Counter Feed drawer
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentEvents, setRecentEvents] = useState<RecentCounterEvent[]>([]);
  const [recentBusy, setRecentBusy] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);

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
        setLookupError("Enter a valid #CODE or customer pass ID.");
        return;
      }
      setLookupError(null);
      setLookupBusy(true);
      setScanPaused(true);
      try {
        const res = await apiClient.lookupPass(passId, merchant.businessId);
        setStampCount(1);
        setActivePass(res.pass);
        if (Platform.OS !== "web") {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        }
      } catch (err) {
        setScanPaused(false);
        const message =
          err instanceof ApiError
            ? err.message
            : "Could not look up that customer pass. Check your connection.";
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

  // Live Customer Search effect
  const fetchCustomers = useCallback(
    async (query: string) => {
      setSearchBusy(true);
      setSearchError(null);
      try {
        const res = await apiClient.listCustomers(merchant.businessId, query);
        setSearchResults(res.customers ?? []);
      } catch (err) {
        setSearchError(
          err instanceof ApiError
            ? err.message
            : "Could not search customers. Check your connection.",
        );
      } finally {
        setSearchBusy(false);
      }
    },
    [merchant.businessId],
  );

  useEffect(() => {
    if (mode !== "search") {
      return;
    }
    const timer = setTimeout(() => {
      void fetchCustomers(searchQuery);
    }, 220);
    return () => clearTimeout(timer);
  }, [mode, searchQuery, fetchCustomers]);

  // 30-second Undo countdown timer
  useEffect(() => {
    if (!undoBanner) {
      setUndoSecondsLeft(0);
      return;
    }
    const tick = () => {
      const remaining = Math.max(
        0,
        Math.ceil((undoBanner.expiresAtMs - Date.now()) / 1000),
      );
      if (remaining <= 0) {
        setUndoBanner(null);
        setUndoSecondsLeft(0);
      } else {
        setUndoSecondsLeft(remaining);
      }
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [undoBanner]);

  // Recent Counter Feed loader
  const fetchRecentEvents = useCallback(async () => {
    setRecentBusy(true);
    setRecentError(null);
    try {
      const res = await apiClient.listRecentEvents(merchant.businessId, 15);
      setRecentEvents(res.events ?? []);
    } catch (err) {
      setRecentError(
        err instanceof ApiError
          ? err.message
          : "Could not load recent counter activity.",
      );
    } finally {
      setRecentBusy(false);
    }
  }, [merchant.businessId]);

  const openRecentDrawer = useCallback(() => {
    setRecentOpen(true);
    void fetchRecentEvents();
  }, [fetchRecentEvents]);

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

  async function handleOpenStandee() {
    if (!program) {
      setQrError("Publish a loyalty program before printing a standee.");
      return;
    }
    const url = apiClient.getStandeeUrl(merchant.businessId, program.id);
    try {
      await Linking.openURL(url);
    } catch {
      setQrError("Could not open the A5 Standee print page on this device.");
    }
  }

  async function handleIssueStamp(countToAdd: number) {
    if (!activePass || !location) {
      return;
    }
    setActionBusy(true);
    const idempotencyKey = generateIdempotencyKey();
    const stampedPass = activePass;
    try {
      const res = await apiClient.issueStamp(
        {
          businessId: merchant.businessId,
          membershipId: stampedPass.membershipId,
          passId: stampedPass.passId,
          locationId: location.id,
          method: mode === "search" ? "Staff" : "QR",
          count: countToAdd,
        },
        idempotencyKey,
      );
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      const tx = res.transaction;
      const appliedCount = tx.effectiveCount ?? countToAdd;
      setActivePass(null);
      setScanPaused(false);
      setStampCount(1);

      if (!tx.duplicate && tx.eventId) {
        setUndoBanner({
          eventId: tx.eventId,
          count: appliedCount,
          customerName: stampedPass.customerName || "Valued Customer",
          memberCode: formatMemberCode(
            stampedPass.memberCode,
            stampedPass.passId,
          ),
          expiresAtMs: Date.now() + 30_000,
        });
        setUndoSecondsLeft(30);
      }

      if (mode === "search") {
        void fetchCustomers(searchQuery);
      }

      const bankedCount = tx.rewardsAvailable ?? 0;
      const bonusNote = tx.doubleStampApplied
        ? " Double stamp bonus applied."
        : "";
      const bankedNote =
        bankedCount > 0
          ? ` ${bankedCount} reward${bankedCount === 1 ? "" : "s"} ready to redeem.`
          : "";
      setResultModal({
        ok: true,
        title: tx.rewardAvailable
          ? "Reward Unlocked!"
          : tx.duplicate
            ? "Already Recorded"
            : `+${appliedCount} Stamp${appliedCount === 1 ? "" : "s"} Added`,
        message: tx.duplicate
          ? "Duplicate request safely ignored by idempotency protection."
          : `New balance: ${tx.balance} / ${tx.target} stamps.${bankedNote}${bonusNote}${tx.walletQueued ? " Wallet update queued." : ""}`,
        transaction: tx,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        onEnqueueOfflineStamp(stampedPass.passId);
        setActivePass(null);
        setScanPaused(false);
        setStampCount(1);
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
        setStampCount(1);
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

  async function handleRedeem(kind: "reward" | "birthday" | "milestone") {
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
      setStampCount(1);
      if (mode === "search") {
        void fetchCustomers(searchQuery);
      }
      const title =
        kind === "birthday"
          ? "Birthday Treat Claimed"
          : kind === "milestone"
            ? "Milestone Claimed"
            : "Reward Redeemed";
      const remainingBanked = res.transaction.rewardsAvailable ?? 0;
      const bankedText =
        remainingBanked > 0
          ? ` ${remainingBanked} reward${remainingBanked === 1 ? "" : "s"} still banked.`
          : "";
      setResultModal({
        ok: true,
        title,
        message: `Updated balance: ${res.transaction.balance} / ${res.transaction.target}.${bankedText}${res.transaction.walletQueued ? " Wallet pass update queued." : ""}`,
        transaction: res.transaction,
      });
    } catch (err) {
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
      setActivePass(null);
      setScanPaused(false);
      setStampCount(1);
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

  async function handleUndoStamp(eventId: string) {
    if (undoingEventId) {
      return;
    }
    setUndoingEventId(eventId);
    try {
      const res = await apiClient.undoStamp(eventId, {
        businessId: merchant.businessId,
      });
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      if (undoBanner && undoBanner.eventId === eventId) {
        setUndoBanner(null);
      }
      if (recentOpen) {
        void fetchRecentEvents();
      }
      if (mode === "search") {
        void fetchCustomers(searchQuery);
      }
      setResultModal({
        ok: true,
        title: "Stamp Undone",
        message: `Balance restored to ${res.undo.balance} / ${res.undo.target} stamps.`,
      });
    } catch (err) {
      if (Platform.OS !== "web") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
      setResultModal({
        ok: false,
        title: "Undo Failed",
        message:
          err instanceof ApiError
            ? err.message
            : "Could not undo that stamp event.",
      });
    } finally {
      setUndoingEventId(null);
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

  // Derived pass sheet state
  const bankedRewards = activePass?.rewardsAvailable ?? 0;
  const canRedeemReward = activePass
    ? bankedRewards > 0 ||
      activePass.stamps >= activePass.target ||
      activePass.state === "reward-earned"
    : false;
  const readyRewardCount =
    bankedRewards > 0 ? bankedRewards : canRedeemReward ? 1 : 0;
  const milestoneAt = program?.milestoneAt ?? null;
  const milestoneReached =
    activePass !== null &&
    milestoneAt !== null &&
    milestoneAt > 0 &&
    activePass.stamps >= milestoneAt;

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
          accessibilityLabel="Recent Counter Activity"
          accessibilityRole="button"
          onPress={openRecentDrawer}
          style={[
            styles.recentBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Ionicons
            name="time-outline"
            size={18}
            color={theme.colors.text}
          />
          <Text style={[styles.recentBtnText, { color: theme.colors.text }]}>
            Recent
          </Text>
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

      {/* Offline Queue Inline Banner */}
      {totalQueueBadge > 0 ? (
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setQueueDrawerOpen(true)}
          style={[
            styles.offlineBanner,
            {
              backgroundColor: "rgba(232,177,92,0.16)",
              borderColor: theme.colors.peach,
            },
          ]}
        >
          <Ionicons
            name="cloud-offline-outline"
            size={18}
            color={theme.colors.peach}
          />
          <Text
            style={[styles.offlineBannerText, { color: theme.colors.text }]}
          >
            {pendingQueue.length > 0
              ? `${pendingQueue.length} offline stamp${pendingQueue.length === 1 ? "" : "s"} queued`
              : ""}
            {pendingQueue.length > 0 && droppedQueue.length > 0 ? " - " : ""}
            {droppedQueue.length > 0
              ? `${droppedQueue.length} failed`
              : ""}
          </Text>
          <Text style={[styles.offlineBannerCta, { color: theme.colors.peach }]}>
            Manage
          </Text>
        </TouchableOpacity>
      ) : null}

      {/* Mode Switcher: Scan | Counter QR | Search */}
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
            { key: "scan", label: "Scan", icon: "scan-outline" },
            { key: "counter-qr", label: "Counter QR", icon: "qr-code-outline" },
            { key: "search", label: "Search", icon: "search-outline" },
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
              <Ionicons
                name={tab.icon}
                size={16}
                color={active ? theme.colors.darkText : theme.colors.muted}
              />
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

      {/* 30-Second High-Contrast Undo Banner */}
      {undoBanner && undoSecondsLeft > 0 ? (
        <View
          style={[
            styles.undoBanner,
            {
              backgroundColor: theme.colors.text,
              borderColor: theme.colors.lavender,
            },
          ]}
        >
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={[
                styles.undoTitle,
                { color: theme.colors.background },
              ]}
            >
              {undoBanner.customerName} ({undoBanner.memberCode})
            </Text>
            <Text
              style={[
                styles.undoSub,
                { color: theme.colors.background, opacity: 0.78 },
              ]}
            >
              Tap within {undoSecondsLeft}s to reverse
            </Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            disabled={undoingEventId === undoBanner.eventId}
            onPress={() => void handleUndoStamp(undoBanner.eventId)}
            style={[
              styles.undoActionBtn,
              { backgroundColor: theme.colors.red },
            ]}
          >
            {undoingEventId === undoBanner.eventId ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.undoActionText}>
                Undo (+{undoBanner.count} stamp
                {undoBanner.count === 1 ? "" : "s"})
              </Text>
            )}
          </TouchableOpacity>
        </View>
      ) : null}

      {/* MODE 1: Full-Bleed Live Camera Scanner */}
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
                  size={36}
                  color={theme.colors.muted}
                />
                <Text
                  style={[styles.fallbackTitle, { color: theme.colors.text }]}
                >
                  Camera scanner runs on iOS & Android
                </Text>
                <Text
                  style={[styles.fallbackSub, { color: theme.colors.muted }]}
                >
                  Use Search mode to find customers by name, email, or #CODE on
                  web browsers.
                </Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => setMode("search")}
                  style={[
                    styles.primaryBtn,
                    { backgroundColor: theme.colors.lavender, marginTop: 8 },
                  ]}
                >
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText },
                    ]}
                  >
                    Open Customer Search
                  </Text>
                </TouchableOpacity>
              </View>
            ) : !permission ? (
              <View style={styles.cameraFallback}>
                <ActivityIndicator color={theme.colors.lavender} />
              </View>
            ) : !permission.granted ? (
              <View style={styles.cameraFallback}>
                <Ionicons
                  name="camera-outline"
                  size={38}
                  color={theme.colors.lavender}
                />
                <Text
                  style={[styles.fallbackTitle, { color: theme.colors.text }]}
                >
                  Camera access needed to scan passes
                </Text>
                <Text
                  style={[styles.fallbackSub, { color: theme.colors.muted }]}
                >
                  Point your device at a customer's Apple or Google Wallet QR
                  code.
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
                  <View style={styles.scannerHintPill}>
                    <Text style={styles.scannerHintText}>
                      {lookupBusy
                        ? "Looking up pass..."
                        : "Align customer pass QR"}
                    </Text>
                  </View>
                  <View style={styles.reticle} />
                  <TouchableOpacity
                    accessibilityLabel={
                      torchOn ? "Turn off torch" : "Turn on torch"
                    }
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

          {lookupError ? (
            <View
              style={[
                styles.inlineErrorCard,
                {
                  backgroundColor: "rgba(242,114,105,0.12)",
                  borderColor: theme.colors.red,
                },
              ]}
            >
              <Ionicons
                name="alert-circle-outline"
                size={18}
                color={theme.colors.red}
              />
              <Text
                style={[styles.inlineErrorText, { color: theme.colors.red }]}
              >
                {lookupError}
              </Text>
            </View>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => setMode("search")}
            style={[
              styles.searchShortcutCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons
              name="search-outline"
              size={20}
              color={theme.colors.lavenderDeep}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[styles.shortcutTitle, { color: theme.colors.text }]}
              >
                No pass handy? Search customer
              </Text>
              <Text style={[styles.shortcutSub, { color: theme.colors.muted }]}>
                Find by name, email, or #CODE in one tap
              </Text>
            </View>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={theme.colors.muted}
            />
          </TouchableOpacity>
        </View>
      ) : null}

      {/* MODE 2: Rotating Counter QR + A5 Standee */}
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
                { key: "enroll", label: "Join Card QR" },
                { key: "checkin", label: "Check-In QR" },
              ] as const
            ).map((opt) => {
              const selected = qrKind === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => setQrKind(opt.key)}
                  style={[
                    styles.kindChip,
                    {
                      backgroundColor: selected
                        ? theme.colors.lavender
                        : theme.colors.surface2,
                      borderColor: selected
                        ? theme.colors.lavender
                        : theme.colors.border,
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
              <QrCode value={counterQr.url} size={210} />
              <Text style={[styles.qrTimer, { color: theme.colors.text }]}>
                Rotates in {qrSecondsLeft}s
              </Text>
              <Text style={[styles.qrSub, { color: theme.colors.muted }]}>
                Code: #{counterQr.code} -{" "}
                {qrKind === "enroll"
                  ? "Customers scan to join this card"
                  : "Returning customers scan to check in"}
              </Text>
            </>
          ) : null}

          {qrError ? (
            <Text style={[styles.errorText, { color: theme.colors.red }]}>
              {qrError}
            </Text>
          ) : null}

          <View style={styles.qrActionsRow}>
            <TouchableOpacity
              accessibilityRole="button"
              disabled={qrBusy}
              onPress={() => void mintCounterQr()}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  flex: 1,
                },
              ]}
            >
              <Ionicons name="refresh" size={18} color={theme.colors.text} />
              <Text
                style={[styles.secondaryBtnText, { color: theme.colors.text }]}
              >
                Rotate Now
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              disabled={!program}
              onPress={() => void handleOpenStandee()}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: theme.colors.lavender,
                  borderColor: theme.colors.lavender,
                  flex: 1,
                  opacity: program ? 1 : 0.5,
                },
              ]}
            >
              <Ionicons
                name="print-outline"
                size={18}
                color={theme.colors.darkText}
              />
              <Text
                style={[
                  styles.secondaryBtnText,
                  { color: theme.colors.darkText, fontWeight: "700" },
                ]}
              >
                Print A5 Standee
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* MODE 3: Live Customer Search + Direct #CODE / Pass Lookup */}
      {mode === "search" ? (
        <View style={styles.sectionStack}>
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
              CUSTOMER SEARCH OR #CODE LOOKUP
            </Text>
            <View style={styles.lookupRow}>
              <View
                style={[
                  styles.searchInputWrap,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Ionicons
                  name="search-outline"
                  size={18}
                  color={theme.colors.muted}
                />
                <TextInput
                  value={searchQuery}
                  onChangeText={(text) => {
                    setSearchQuery(text);
                    if (lookupError) setLookupError(null);
                  }}
                  onSubmitEditing={() => {
                    if (searchQuery.trim().length > 0) {
                      void lookupPassById(searchQuery);
                    }
                  }}
                  placeholder="Name, email, or #CODE"
                  placeholderTextColor={theme.colors.faint}
                  autoCapitalize="none"
                  returnKeyType="search"
                  style={[styles.searchInput, { color: theme.colors.text }]}
                />
                {searchQuery.length > 0 ? (
                  <TouchableOpacity
                    accessibilityLabel="Clear search"
                    onPress={() => {
                      setSearchQuery("");
                      setLookupError(null);
                    }}
                  >
                    <Ionicons
                      name="close-circle"
                      size={18}
                      color={theme.colors.muted}
                    />
                  </TouchableOpacity>
                ) : null}
              </View>
              <TouchableOpacity
                accessibilityRole="button"
                disabled={lookupBusy || searchQuery.trim().length === 0}
                onPress={() => void lookupPassById(searchQuery)}
                style={[
                  styles.lookupBtn,
                  {
                    backgroundColor: theme.colors.lavender,
                    opacity: searchQuery.trim().length > 0 ? 1 : 0.55,
                  },
                ]}
              >
                {lookupBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text
                    style={[
                      styles.primaryBtnText,
                      { color: theme.colors.darkText, fontSize: 14 },
                    ]}
                  >
                    Look Up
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

          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                gap: 10,
              },
            ]}
          >
            <View style={styles.resultsHeader}>
              <Text style={[styles.label, { color: theme.colors.muted, marginBottom: 0 }]}>
                {searchQuery.trim()
                  ? `MATCHING CUSTOMERS (${searchResults.length})`
                  : `RECENT CUSTOMERS (${searchResults.length})`}
              </Text>
              {searchBusy ? (
                <ActivityIndicator size="small" color={theme.colors.lavender} />
              ) : null}
            </View>

            {searchError ? (
              <Text style={[styles.errorText, { color: theme.colors.red }]}>
                {searchError}
              </Text>
            ) : null}

            {!searchBusy && searchResults.length === 0 && !searchError ? (
              <Text style={[styles.bodyText, { color: theme.colors.muted }]}>
                {searchQuery.trim()
                  ? "No customers matched that search. You can still tap Look Up to check an exact #CODE."
                  : "No customers enrolled yet. Show Counter QR to sign up your first guest."}
              </Text>
            ) : null}

            {searchResults.map((customer) => {
              const memberLabel = formatMemberCode(
                customer.memberCode,
                customer.passId,
              );
              const customerBanked = customer.rewardsAvailable ?? 0;
              const isRewardReady =
                customerBanked > 0 ||
                customer.stamps >= customer.target ||
                customer.state === "reward-earned";
              const readyCount =
                customerBanked > 0 ? customerBanked : isRewardReady ? 1 : 0;

              return (
                <TouchableOpacity
                  key={customer.membershipId}
                  accessibilityRole="button"
                  disabled={lookupBusy}
                  onPress={() => void lookupPassById(customer.passId)}
                  style={[
                    styles.customerRow,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <View style={styles.customerTopRow}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.customerName,
                          { color: theme.colors.text },
                        ]}
                      >
                        {customer.customerName || "Valued Customer"}
                      </Text>
                      <View
                        style={[
                          styles.codePill,
                          {
                            backgroundColor: theme.colors.surface,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.codePillText,
                            { color: theme.colors.muted },
                          ]}
                        >
                          {memberLabel}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.customerMetaRow}>
                      <Text
                        style={[
                          styles.customerMeta,
                          { color: theme.colors.muted },
                        ]}
                      >
                        {customer.stamps} / {customer.target} stamps -{" "}
                        {customer.totalVisits} visit
                        {customer.totalVisits === 1 ? "" : "s"}
                      </Text>
                      {readyCount > 0 ? (
                        <View
                          style={[
                            styles.readyPill,
                            { backgroundColor: theme.colors.green },
                          ]}
                        >
                          <Text
                            style={[
                              styles.readyPillText,
                              { color: theme.colors.darkText },
                            ]}
                          >
                            {readyCount} reward{readyCount === 1 ? "" : "s"} ready
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={18}
                    color={theme.colors.muted}
                  />
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* M08: Customer Action Sheet Modal */}
      <Modal
        visible={activePass !== null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setActivePass(null);
          setScanPaused(false);
          setStampCount(1);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                maxHeight: "90%",
              },
            ]}
          >
            {activePass ? (
              <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ paddingBottom: 8 }}
              >
                <LinearGradient
                  colors={theme.gradientHero}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.passHero}
                >
                  <View style={styles.passHeroTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.passCustomer}>
                        {activePass.customerName || "Valued Customer"}
                      </Text>
                      <Text style={styles.passMemberCode}>
                        Member{" "}
                        {formatMemberCode(
                          activePass.memberCode,
                          activePass.passId,
                        )}
                      </Text>
                    </View>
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
                    Visits: {activePass.totalVisits} -{" "}
                    {activePass.walletConnected
                      ? "Wallet synced"
                      : "Web card"}
                  </Text>
                </LinearGradient>

                {/* Banked Rewards Ready Badge */}
                {readyRewardCount > 0 ? (
                  <View
                    style={[
                      styles.rewardReadyBanner,
                      {
                        backgroundColor: "rgba(78,196,146,0.16)",
                        borderColor: theme.colors.green,
                      },
                    ]}
                  >
                    <Ionicons
                      name="trophy-outline"
                      size={18}
                      color={theme.colors.green}
                    />
                    <Text
                      style={[
                        styles.rewardReadyText,
                        { color: theme.colors.text },
                      ]}
                    >
                      {readyRewardCount}{" "}
                      {readyRewardCount === 1 ? "reward" : "rewards"} ready to
                      redeem
                    </Text>
                  </View>
                ) : null}

                {/* Milestone Reached Banner */}
                {milestoneReached ? (
                  <View
                    style={[
                      styles.birthdayBanner,
                      {
                        backgroundColor: "rgba(232,177,92,0.16)",
                        borderColor: theme.colors.peach,
                      },
                    ]}
                  >
                    <Ionicons
                      name="star-outline"
                      size={18}
                      color={theme.colors.peach}
                    />
                    <Text
                      style={[
                        styles.birthdayText,
                        { color: theme.colors.text },
                      ]}
                    >
                      Milestone reached ({milestoneAt} stamps):{" "}
                      {program?.milestoneReward || "Milestone perk eligible"}
                    </Text>
                  </View>
                ) : null}

                {/* Birthday Eligible Banner */}
                {activePass.birthdayToday ? (
                  <View
                    style={[
                      styles.birthdayBanner,
                      {
                        backgroundColor: "rgba(232,111,81,0.16)",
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

                {/* Multi-Stamp Stepper (+1 to +5) */}
                <View style={styles.stepperSection}>
                  <Text style={[styles.label, { color: theme.colors.muted }]}>
                    STAMPS TO ADD
                  </Text>
                  <View style={styles.stepperRow}>
                    {STAMP_COUNTS.map((n) => {
                      const selected = stampCount === n;
                      return (
                        <TouchableOpacity
                          key={`stamp-count-${n}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={actionBusy}
                          onPress={() => setStampCount(n)}
                          style={[
                            styles.stepperPill,
                            {
                              backgroundColor: selected
                                ? theme.colors.lavender
                                : theme.colors.surface2,
                              borderColor: selected
                                ? theme.colors.lavender
                                : theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.stepperPillText,
                              {
                                color: selected
                                  ? theme.colors.darkText
                                  : theme.colors.text,
                              },
                            ]}
                          >
                            +{n}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.sheetActions}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    disabled={actionBusy}
                    onPress={() => void handleIssueStamp(stampCount)}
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
                        Add +{stampCount} Stamp{stampCount === 1 ? "" : "s"}
                      </Text>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    accessibilityRole="button"
                    disabled={actionBusy || !canRedeemReward}
                    onPress={() => void handleRedeem("reward")}
                    style={[
                      styles.primaryBtn,
                      {
                        backgroundColor: canRedeemReward
                          ? theme.colors.green
                          : theme.colors.surface2,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.primaryBtnText,
                        {
                          color: canRedeemReward
                            ? theme.colors.darkText
                            : theme.colors.faint,
                        },
                      ]}
                    >
                      {readyRewardCount > 1
                        ? `Redeem Reward (${readyRewardCount} ready)`
                        : "Redeem Reward"}
                    </Text>
                  </TouchableOpacity>

                  {milestoneReached ? (
                    <TouchableOpacity
                      accessibilityRole="button"
                      disabled={actionBusy}
                      onPress={() => void handleRedeem("milestone")}
                      style={[
                        styles.primaryBtn,
                        { backgroundColor: theme.colors.peach },
                      ]}
                    >
                      <Text
                        style={[
                          styles.primaryBtnText,
                          { color: theme.colors.darkText },
                        ]}
                      >
                        Claim Milestone
                      </Text>
                    </TouchableOpacity>
                  ) : null}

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
                        Birthday Treat
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => {
                      setActivePass(null);
                      setScanPaused(false);
                      setStampCount(1);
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
              </ScrollView>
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
              <Text
                style={[styles.cooldownText, { color: theme.colors.peach }]}
              >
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

      {/* Recent Counter Feed Drawer */}
      <Modal
        visible={recentOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setRecentOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                maxHeight: "82%",
              },
            ]}
          >
            <View style={styles.drawerHeader}>
              <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
                Recent Counter Activity
              </Text>
              <View style={styles.drawerHeaderRight}>
                <TouchableOpacity
                  accessibilityLabel="Refresh recent activity"
                  disabled={recentBusy}
                  onPress={() => void fetchRecentEvents()}
                  style={styles.closeIcon}
                >
                  {recentBusy ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.lavender}
                    />
                  ) : (
                    <Ionicons
                      name="refresh"
                      size={20}
                      color={theme.colors.text}
                    />
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityLabel="Close recent activity"
                  onPress={() => setRecentOpen(false)}
                  style={styles.closeIcon}
                >
                  <Ionicons name="close" size={22} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingBottom: 16 }}
            >
              {recentError ? (
                <Text style={[styles.errorText, { color: theme.colors.red }]}>
                  {recentError}
                </Text>
              ) : null}

              {!recentBusy && recentEvents.length === 0 && !recentError ? (
                <Text style={[styles.bodyText, { color: theme.colors.muted }]}>
                  No counter transactions recorded yet.
                </Text>
              ) : null}

              {recentEvents.map((ev) => {
                const memberLabel = formatMemberCode(ev.memberCode, ev.passId);
                const busyThisRow = undoingEventId === ev.id;
                return (
                  <View
                    key={ev.id}
                    style={[
                      styles.queueItem,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={styles.customerTopRow}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.queuePass,
                            { color: theme.colors.text },
                          ]}
                        >
                          {ev.customerName || "Valued Customer"}
                        </Text>
                        <Text
                          style={[
                            styles.codePillText,
                            { color: theme.colors.muted },
                          ]}
                        >
                          {memberLabel}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.queueMeta,
                          { color: theme.colors.text },
                        ]}
                      >
                        {describeEvent(ev)} ({ev.previousBalance} -&gt;{" "}
                        {ev.nextBalance})
                      </Text>
                      <Text
                        style={[
                          styles.queueMeta,
                          { color: theme.colors.muted },
                        ]}
                      >
                        {ev.staffName} - {formatRelativeTime(ev.createdAt)}
                      </Text>
                    </View>

                    {ev.isReversed ? (
                      <View
                        style={[
                          styles.reversedPill,
                          { borderColor: theme.colors.border },
                        ]}
                      >
                        <Text
                          style={[
                            styles.reversedPillText,
                            { color: theme.colors.muted },
                          ]}
                        >
                          Reversed
                        </Text>
                      </View>
                    ) : ev.canUndo ? (
                      <TouchableOpacity
                        accessibilityRole="button"
                        disabled={busyThisRow}
                        onPress={() => void handleUndoStamp(ev.id)}
                        style={[
                          styles.rowUndoBtn,
                          { borderColor: theme.colors.red },
                        ]}
                      >
                        {busyThisRow ? (
                          <ActivityIndicator
                            size="small"
                            color={theme.colors.red}
                          />
                        ) : (
                          <Text
                            style={[
                              styles.rowUndoText,
                              { color: theme.colors.red },
                            ]}
                          >
                            Undo
                          </Text>
                        )}
                      </TouchableOpacity>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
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
                    <Text
                      style={[styles.queuePass, { color: theme.colors.text }]}
                    >
                      Member {formatMemberCode(null, item.passId)}
                    </Text>
                    <Text
                      style={[styles.queueMeta, { color: theme.colors.muted }]}
                    >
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
                      backgroundColor: "rgba(242,114,105,0.12)",
                      borderColor: theme.colors.red,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[styles.queuePass, { color: theme.colors.text }]}
                    >
                      Member {formatMemberCode(null, item.passId)}
                    </Text>
                    <Text
                      style={[styles.queueMeta, { color: theme.colors.red }]}
                    >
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
    marginTop: 10,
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
    height: 360,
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
    minHeight: 240,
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
  codePill: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  codePillText: {
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  cooldownText: {
    marginTop: 8,
    ...type.bodyStrong,
    fontVariant: ["tabular-nums"],
  },
  customerMeta: {
    ...type.caption,
    fontVariant: ["tabular-nums"],
  },
  customerMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  customerName: {
    flex: 1,
    ...type.bodyStrong,
  },
  customerRow: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 62,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  customerTopRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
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
  drawerHeaderRight: {
    alignItems: "center",
    flexDirection: "row",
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
  inlineErrorCard: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    padding: 12,
  },
  inlineErrorText: {
    flex: 1,
    ...type.caption,
    fontWeight: "600",
  },
  kindChip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  kindChipText: {
    fontSize: 13,
    fontWeight: "700",
  },
  kindRow: {
    flexDirection: "row",
    gap: 8,
    width: "100%",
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
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  lookupBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    justifyContent: "center",
    minHeight: spacing.touchMin,
    minWidth: 82,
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
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: spacing.touchMin,
  },
  modeTabText: {
    fontSize: 13,
    fontWeight: "700",
  },
  offlineBanner: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  offlineBannerCta: {
    fontSize: 13,
    fontWeight: "700",
  },
  offlineBannerText: {
    flex: 1,
    ...type.caption,
    fontWeight: "600",
  },
  passCount: {
    color: "#17171E",
    marginTop: 6,
    ...type.heroSmall,
  },
  passCustomer: {
    color: "#17171E",
    ...type.section,
  },
  passHero: {
    borderRadius: spacing.radiusInner,
    padding: 18,
  },
  passHeroTop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  passMemberCode: {
    color: "#17171E",
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    marginTop: 2,
    opacity: 0.72,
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
  qrActionsRow: {
    flexDirection: "row",
    gap: 8,
    width: "100%",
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
    width: 48,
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
    fontVariant: ["tabular-nums"],
  },
  queuePass: {
    flex: 1,
    ...type.bodyStrong,
  },
  readyPill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  readyPillText: {
    fontSize: 11,
    fontWeight: "700",
  },
  recentBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexDirection: "row",
    gap: 5,
    height: 52,
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  recentBtnText: {
    fontSize: 12,
    fontWeight: "700",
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
  resultsHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  reticle: {
    borderColor: "rgba(255,255,255,0.85)",
    borderRadius: 20,
    borderWidth: 2,
    height: 184,
    width: 184,
  },
  reversedPill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  reversedPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  rewardReadyBanner: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
    padding: 12,
  },
  rewardReadyText: {
    flex: 1,
    ...type.bodyStrong,
  },
  root: {
    gap: 14,
  },
  rowUndoBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 36,
    minWidth: 64,
    paddingHorizontal: 12,
  },
  rowUndoText: {
    fontSize: 12,
    fontWeight: "700",
  },
  scannerHintPill: {
    backgroundColor: "rgba(0,0,0,0.62)",
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
    position: "absolute",
    top: 14,
  },
  scannerHintText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "600",
  },
  scannerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    minHeight: spacing.touchMin,
  },
  searchInputWrap: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
  },
  searchShortcutCard: {
    alignItems: "center",
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    padding: 14,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 14,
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
  shortcutSub: {
    ...type.caption,
  },
  shortcutTitle: {
    ...type.bodyStrong,
  },
  stepperPill: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
  },
  stepperPillText: {
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  stepperRow: {
    flexDirection: "row",
    gap: 8,
  },
  stepperSection: {
    marginTop: 14,
  },
  torchBtn: {
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.62)",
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
  undoActionBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 12,
  },
  undoActionText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  undoBanner: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  undoSub: {
    fontSize: 12,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  undoTitle: {
    fontSize: 14,
    fontWeight: "700",
  },
});
