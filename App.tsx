import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as Font from "expo-font";
import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import {
  ApiError,
  apiClient,
  generateIdempotencyKey,
  loadApiOriginOverride,
} from "./src/lib/api";
import { authSession } from "./src/lib/auth";
import type {
  LocationRecord,
  MerchantSummary,
  ProgramRecord,
  UserProfile,
} from "./src/lib/contracts";
import { OfflineStampQueue, type QueuedStamp } from "./src/lib/offlineQueue";
import { startOfflineStampQueue } from "./src/lib/offlineQueueStartup";
import {
  createOfflineSyncDrain,
  type OfflineSyncDrain,
} from "./src/lib/offlineSync";
import {
  allowedTabsForRole,
  BottomNav,
  type TabKey,
} from "./src/components/BottomNav";
import { LocationSwitcherModal } from "./src/components/LocationSwitcherModal";
import { AuthScreen } from "./src/screens/AuthScreen";
import { OnboardingScreen } from "./src/screens/OnboardingScreen";
import { StampScreen } from "./src/screens/StampScreen";
import { ProgramScreen } from "./src/screens/ProgramScreen";
import { PassBuilderScreen } from "./src/screens/PassBuilderScreen";
import { PassInstallScreen } from "./src/screens/PassInstallScreen";
import { AnalyticsScreen } from "./src/screens/AnalyticsScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";
import { LegalScreen, type LegalPage } from "./src/screens/LegalScreen";
import { spacing, ThemeProvider, type, useTheme } from "./src/theme";

function StampiesAppShell() {
  const { theme } = useTheme();

  // M01 Hydration & Auth state
  const [hydrating, setHydrating] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [merchants, setMerchants] = useState<MerchantSummary[]>([]);
  const [activeMerchantId, setActiveMerchantId] = useState<string | null>(null);
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [activeLocationId, setActiveLocationId] = useState<string | null>(null);
  const [programs, setPrograms] = useState<ProgramRecord[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);

  // Navigation & overlays
  const [tab, setTab] = useState<TabKey>("scan");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [legalPage, setLegalPage] = useState<LegalPage | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // M26 Counter Kiosk Mode lock
  const [kioskStaffName, setKioskStaffName] = useState<string | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPin, setUnlockPin] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // M12 Offline Queue & Authenticated Sync Drain
  const queueRef = useRef<OfflineStampQueue | null>(null);
  const syncRef = useRef<OfflineSyncDrain | null>(null);
  const activeLocationRef = useRef<string | null>(null);
  const [pendingQueue, setPendingQueue] = useState<QueuedStamp[]>([]);
  const [droppedQueue, setDroppedQueue] = useState<QueuedStamp[]>([]);

  activeLocationRef.current = activeLocationId;

  const refreshQueueSnapshot = useCallback(() => {
    const q = queueRef.current;
    if (!q) return;
    setPendingQueue(q.pending());
    setDroppedQueue(q.dropped());
  }, []);

  const loadWorkspace = useCallback(async (businessId: string) => {
    setWorkspaceLoading(true);
    try {
      const res = await apiClient.getMerchant(businessId);
      setLocations(res.locations ?? []);
      setActiveLocationId((prev) => {
        if (prev && res.locations.some((l) => l.id === prev)) {
          return prev;
        }
        return res.locations[0]?.id ?? null;
      });
      setPrograms(res.programs ?? []);
    } catch {
      // Keep prior state if network blips
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  // M01: Hydrate runtime server override, icon fonts & SecureStore session on startup
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        try {
          await Font.loadAsync(Ionicons.font);
        } catch {
          // Non-fatal: static font plugin fallback still applies
        }
        await loadApiOriginOverride();
        const session = await authSession.hydrate();
        if (cancelled) return;
        if (session) {
          const me = await apiClient.getMe();
          if (cancelled) return;
          setUser(me.user);
          setMerchants(me.merchants ?? []);
          if (me.merchants.length > 0) {
            const firstId = me.merchants[0].businessId;
            setActiveMerchantId(firstId);
            await loadWorkspace(firstId);
          }
        }
      } catch {
        await authSession.clearSession();
        if (!cancelled) {
          setUser(null);
          setMerchants([]);
          setActiveMerchantId(null);
        }
      } finally {
        if (!cancelled) {
          setHydrating(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadWorkspace]);

  // Offline queue + authenticated Bearer sender
  useEffect(() => {
    let cancelled = false;
    startOfflineStampQueue().then((queue) => {
      if (cancelled) return;
      queueRef.current = queue;
      refreshQueueSnapshot();
      const drain = createOfflineSyncDrain(queue, async (stamp) => {
        const locId = stamp.locationId ?? activeLocationRef.current ?? "default";
        await apiClient.issueStamp(
          {
            businessId: stamp.businessId,
            passId: stamp.passId,
            locationId: locId,
            method: "QR",
            count: stamp.count ?? 1,
          },
          stamp.id,
        );
        refreshQueueSnapshot();
      });
      syncRef.current = drain;
      drain.start();
    });
    return () => {
      cancelled = true;
      syncRef.current?.stop();
      syncRef.current = null;
    };
  }, [refreshQueueSnapshot]);

  const activeMerchant =
    merchants.find((m) => m.businessId === activeMerchantId) ??
    merchants[0] ??
    null;
  const activeLocation =
    locations.find((l) => l.id === activeLocationId) ?? locations[0] ?? null;
  const activeProgram = programs[0] ?? null;

  // Enforce role-aware active tab
  useEffect(() => {
    if (!activeMerchant) return;
    const allowed = allowedTabsForRole(activeMerchant.role);
    if (!allowed.includes(tab)) {
      setTab(allowed[0] ?? "settings");
    }
  }, [activeMerchant, tab]);

  // Android hardware Back button closes full-screen overlays instead of exiting the app
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (legalPage) {
        setLegalPage(null);
        return true;
      }
      if (unlockOpen) {
        setUnlockOpen(false);
        return true;
      }
      if (switcherOpen) {
        setSwitcherOpen(false);
        return true;
      }
      if (installOpen) {
        setInstallOpen(false);
        return true;
      }
      if (builderOpen) {
        setBuilderOpen(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [legalPage, unlockOpen, switcherOpen, installOpen, builderOpen]);

  function handleAuthenticated(payload: {
    user: UserProfile | null;
    merchants: MerchantSummary[];
  }) {
    setUser(payload.user);
    setMerchants(payload.merchants);
    if (payload.merchants.length > 0) {
      const firstId = payload.merchants[0].businessId;
      setActiveMerchantId(firstId);
      void loadWorkspace(firstId);
    } else {
      setActiveMerchantId(null);
    }
  }

  function handleSignedOut() {
    setUser(null);
    setMerchants([]);
    setActiveMerchantId(null);
    setLocations([]);
    setActiveLocationId(null);
    setPrograms([]);
    setKioskStaffName(null);
    setBuilderOpen(false);
    setInstallOpen(false);
  }

  function handleEnqueueOfflineStamp(passId: string, count?: number) {
    if (!activeMerchant || !queueRef.current) return;
    queueRef.current.enqueue({
      id: generateIdempotencyKey(),
      passId,
      businessId: activeMerchant.businessId,
      locationId: activeLocationId ?? undefined,
      count: count ?? 1,
      createdAtMs: Date.now(),
    });
    refreshQueueSnapshot();
  }

  async function handleSyncNow() {
    if (!syncRef.current) return;
    await syncRef.current.drain();
    refreshQueueSnapshot();
  }

  function handleRetryDropped() {
    const q = queueRef.current;
    if (!q) return;
    q.requeueDropped();
    refreshQueueSnapshot();
    void handleSyncNow();
  }

  function handleClearQueue() {
    queueRef.current?.clear();
    refreshQueueSnapshot();
  }

  async function handleUnlockKioskConfirm() {
    if (!activeMerchant) return;
    if (!/^\d{4,6}$/.test(unlockPin)) {
      setUnlockError("Enter a 4 to 6 digit staff PIN.");
      return;
    }
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const res = await apiClient.verifyStaffPin(
        activeMerchant.businessId,
        unlockPin,
      );
      if (res.verified) {
        setKioskStaffName(null);
        setUnlockOpen(false);
        setUnlockPin("");
      } else {
        setUnlockError("Incorrect PIN.");
      }
    } catch (err) {
      setUnlockError(
        err instanceof ApiError ? err.message : "Could not verify PIN.",
      );
    } finally {
      setUnlockBusy(false);
    }
  }

  const topPad = Platform.OS === "ios" ? 56 : Platform.OS === "android" ? 40 : 16;

  // Legal overlay works from both Auth and Settings
  if (legalPage !== null) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.colors.background, paddingTop: topPad },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <LegalScreen page={legalPage} onClose={() => setLegalPage(null)} />
      </View>
    );
  }

  // M01: Splash while hydrating SecureStore session
  if (hydrating) {
    return (
      <View
        style={[
          styles.splash,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <Text style={[styles.splashTitle, { color: theme.colors.text }]}>
          Stampies
        </Text>
        <ActivityIndicator
          size="large"
          color={theme.colors.lavender}
          style={{ marginTop: 16 }}
        />
      </View>
    );
  }

  // M02-M04: Auth flow
  if (!user && !authSession.getAccessToken()) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.colors.background, paddingTop: topPad },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <AuthScreen
          onAuthenticated={handleAuthenticated}
          onOpenLegal={setLegalPage}
        />
      </View>
    );
  }

  // M05: First-time merchant onboarding
  if (!activeMerchant) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.colors.background, paddingTop: topPad },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <OnboardingScreen
          onComplete={({ merchant, location, program }) => {
            setMerchants([merchant]);
            setActiveMerchantId(merchant.businessId);
            setLocations([location]);
            setActiveLocationId(location.id);
            setPrograms([program]);
            setTab("scan");
          }}
          onSignOut={() => {
            void apiClient.logout().then(handleSignedOut);
          }}
        />
      </View>
    );
  }

  // Full-screen Pass Install modal
  if (installOpen && activeProgram) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.colors.background, paddingTop: topPad },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <PassInstallScreen
          program={activeProgram}
          onClose={() => setInstallOpen(false)}
        />
      </View>
    );
  }

  // Full-screen Pass Builder modal
  if (builderOpen && activeProgram) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.colors.background, paddingTop: topPad },
        ]}
      >
        <StatusBar style={theme.isDark ? "light" : "dark"} />
        <PassBuilderScreen
          merchant={activeMerchant}
          program={activeProgram}
          onSaved={(updated) => {
            setPrograms((prev) =>
              prev.map((p) => (p.id === updated.id ? updated : p)),
            );
          }}
          onInstallTestPass={() => {
            setBuilderOpen(false);
            setInstallOpen(true);
          }}
          onClose={() => setBuilderOpen(false)}
        />
      </View>
    );
  }

  const effectiveTab: TabKey = kioskStaffName !== null ? "scan" : tab;

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.colors.background, paddingTop: topPad },
      ]}
    >
      <StatusBar style={theme.isDark ? "light" : "dark"} />

      {workspaceLoading && locations.length === 0 ? (
        <View style={styles.splash}>
          <ActivityIndicator size="large" color={theme.colors.lavender} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            { paddingBottom: kioskStaffName !== null ? 40 : 124 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {effectiveTab === "scan" ? (
            <StampScreen
              merchant={activeMerchant}
              location={activeLocation}
              program={activeProgram}
              kioskStaffName={kioskStaffName}
              pendingQueue={pendingQueue}
              droppedQueue={droppedQueue}
              onOpenLocationSwitcher={() => setSwitcherOpen(true)}
              onUnlockKiosk={() => {
                setUnlockPin("");
                setUnlockError(null);
                setUnlockOpen(true);
              }}
              onEnqueueOfflineStamp={handleEnqueueOfflineStamp}
              onSyncNow={handleSyncNow}
              onRetryDropped={handleRetryDropped}
              onClearQueue={handleClearQueue}
            />
          ) : null}

          {effectiveTab === "pass" ? (
            <ProgramScreen
              merchant={activeMerchant}
              program={activeProgram}
              onProgramUpdated={(updated) => {
                setPrograms((prev) =>
                  prev.map((p) => (p.id === updated.id ? updated : p)),
                );
              }}
              onOpenBuilder={() => setBuilderOpen(true)}
              onOpenTestPass={() => setInstallOpen(true)}
            />
          ) : null}

          {effectiveTab === "stats" ? (
            <AnalyticsScreen
              merchant={activeMerchant}
              locations={locations}
              activeLocationId={activeLocationId}
            />
          ) : null}

          {effectiveTab === "settings" ? (
            <SettingsScreen
              user={user}
              merchant={activeMerchant}
              locations={locations}
              onLocationsChanged={setLocations}
              onMerchantUpdated={(updated) => {
                setMerchants((prev) =>
                  prev.map((m) =>
                    m.businessId === updated.businessId ? updated : m,
                  ),
                );
              }}
              onOpenLocationSwitcher={() => setSwitcherOpen(true)}
              onEnterKioskMode={(staffName) => {
                setKioskStaffName(staffName);
                setTab("scan");
              }}
              onOpenLegal={setLegalPage}
              onSignedOut={handleSignedOut}
            />
          ) : null}
        </ScrollView>
      )}

      {kioskStaffName === null ? (
        <BottomNav
          active={effectiveTab}
          role={activeMerchant.role}
          onSelect={setTab}
        />
      ) : null}

      <LocationSwitcherModal
        visible={switcherOpen}
        merchants={merchants}
        activeMerchantId={activeMerchant.businessId}
        locations={locations}
        activeLocationId={activeLocationId}
        onSelectMerchant={(businessId) => {
          setActiveMerchantId(businessId);
          void loadWorkspace(businessId);
        }}
        onSelectLocation={(locationId) => setActiveLocationId(locationId)}
        onClose={() => setSwitcherOpen(false)}
      />

      {/* Kiosk Unlock PIN Modal */}
      <Modal
        visible={unlockOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setUnlockOpen(false)}
      >
        <View style={styles.centerBackdrop}>
          <View
            style={[
              styles.dialogCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.dialogTitle, { color: theme.colors.text }]}>
              Unlock Counter Kiosk Mode
            </Text>
            <Text style={{ color: theme.colors.muted, ...type.body }}>
              Enter a staff PIN to unlock full merchant navigation.
            </Text>
            <TextInput
              value={unlockPin}
              onChangeText={(v) =>
                setUnlockPin(v.replace(/[^0-9]/g, "").slice(0, 6))
              }
              placeholder="4-6 digit PIN"
              placeholderTextColor={theme.colors.faint}
              keyboardType="number-pad"
              secureTextEntry
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
            {unlockError ? (
              <Text style={{ color: theme.colors.red, ...type.caption }}>
                {unlockError}
              </Text>
            ) : null}
            <View style={styles.rowGap}>
              <TouchableOpacity
                onPress={() => setUnlockOpen(false)}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    flex: 1,
                  },
                ]}
              >
                <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={unlockBusy}
                onPress={() => void handleUnlockKioskConfirm()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender, flex: 1 },
                ]}
              >
                {unlockBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text
                    style={{ color: theme.colors.darkText, fontWeight: "700" }}
                  >
                    Unlock
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export default function App() {
  return (
    <ThemeProvider initialMode="dark">
      <StampiesAppShell />
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  centerBackdrop: {
    backgroundColor: "rgba(0,0,0,0.68)",
    flex: 1,
    justifyContent: "center",
    padding: spacing.screen,
  },
  dialogCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 12,
    padding: 20,
  },
  dialogTitle: {
    ...type.section,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    fontSize: 15,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  root: {
    flex: 1,
  },
  rowGap: {
    flexDirection: "row",
    gap: 8,
  },
  scroll: {
    paddingHorizontal: spacing.screen,
    paddingTop: 8,
  },
  secondaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  splash: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
  },
  splashTitle: {
    ...type.title,
  },
});
