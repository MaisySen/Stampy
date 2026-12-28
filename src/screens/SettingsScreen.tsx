import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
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
import {
  ApiError,
  apiClient,
  resolveApiOrigin,
  saveApiOriginOverride,
} from "../lib/api";
import type {
  AuditLogEntry,
  BillingSummary,
  LocationRecord,
  MerchantSummary,
  StaffRole,
  TeamMemberRecord,
  UserProfile,
} from "../lib/contracts";
import { spacing, type, useTheme, type ThemeMode } from "../theme";
import type { LegalPage } from "./LegalScreen";

const CYCLE_ROLES: StaffRole[] = ["admin", "manager", "staff", "viewer"];

interface SettingsScreenProps {
  user: UserProfile | null;
  merchant: MerchantSummary;
  locations: LocationRecord[];
  onLocationsChanged: (locations: LocationRecord[]) => void;
  onMerchantUpdated?: (merchant: MerchantSummary) => void;
  onOpenLocationSwitcher: () => void;
  onEnterKioskMode: (staffName: string) => void;
  onOpenLegal: (page: LegalPage) => void;
  onSignedOut: () => void;
}

export function SettingsScreen({
  user,
  merchant,
  locations,
  onLocationsChanged,
  onMerchantUpdated,
  onOpenLocationSwitcher,
  onEnterKioskMode,
  onOpenLegal,
  onSignedOut,
}: SettingsScreenProps) {
  const { theme, preference, setPreference } = useTheme();
  const isAdmin =
    merchant.role === "owner" || merchant.role === "admin";
  const canManage =
    isAdmin || merchant.role === "manager";

  // M23 Billing (read-only on mobile, Apple 3.1.1 compliant)
  const [billing, setBilling] = useState<BillingSummary | null>(null);

  // Business Profile editor
  const [bizName, setBizName] = useState(merchant.name);
  const [bizCategory, setBizCategory] = useState(merchant.category);
  const [bizAbn, setBizAbn] = useState("");
  const [bizBusy, setBizBusy] = useState(false);
  const [bizMsg, setBizMsg] = useState<string | null>(null);
  const [bizErr, setBizErr] = useState<string | null>(null);

  // Hidden QA Server Settings (7-tap on version footer)
  const versionTapCountRef = useRef(0);
  const versionTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [serverInput, setServerInput] = useState(apiClient.getBaseUrl());
  const [serverNotice, setServerNotice] = useState<string | null>(null);

  // M24 Team RBAC modal
  const [teamOpen, setTeamOpen] = useState(false);
  const [members, setMembers] = useState<TeamMemberRecord[]>([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<StaffRole>("staff");
  const [pinDrafts, setPinDrafts] = useState<Record<string, string>>({});
  const [teamMsg, setTeamMsg] = useState<string | null>(null);

  // M25 Locations CRUD modal
  const [locModalOpen, setLocModalOpen] = useState(false);
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [locName, setLocName] = useState("");
  const [locAddress, setLocAddress] = useState("");
  const [locOpeningHours, setLocOpeningHours] = useState("");
  const [locLat, setLocLat] = useState("");
  const [locLng, setLocLng] = useState("");
  const [locTz, setLocTz] = useState("Australia/Sydney");
  const [locBusy, setLocBusy] = useState(false);
  const [togglingLocId, setTogglingLocId] = useState<string | null>(null);
  const [locMsg, setLocMsg] = useState<string | null>(null);

  // M26 Counter Kiosk Mode PIN modal
  const [kioskModalOpen, setKioskModalOpen] = useState(false);
  const [kioskPin, setKioskPin] = useState("");
  const [kioskBusy, setKioskBusy] = useState(false);
  const [kioskError, setKioskError] = useState<string | null>(null);

  // M27 Audit Log modal
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // M28 Export & Permanent Delete Account (Apple 5.1.1(v))
  const [exportBusy, setExportBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteOwnedBusinesses, setDeleteOwnedBusinesses] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setBizName(merchant.name);
    setBizCategory(merchant.category);
    setBizAbn("");
    setBizMsg(null);
    setBizErr(null);

    apiClient
      .getBilling(merchant.businessId)
      .then((b) => {
        if (active) setBilling(b);
      })
      .catch(() => {
        // Ignore if viewer/staff cannot read billing
      });

    apiClient
      .getMerchant(merchant.businessId)
      .then((res) => {
        if (!active) return;
        setBizName(res.merchant.name);
        setBizCategory(res.merchant.category);
        setBizAbn(res.merchant.abn ?? "");
      })
      .catch(() => {
        // Keep summary values if fetch fails
      });

    return () => {
      active = false;
    };
  }, [merchant.businessId, merchant.name, merchant.category]);

  useEffect(() => {
    return () => {
      if (versionTapTimerRef.current) {
        clearTimeout(versionTapTimerRef.current);
      }
    };
  }, []);

  async function handleSaveBusinessProfile() {
    const trimmedName = bizName.trim();
    const trimmedCategory = bizCategory.trim();
    const trimmedAbn = bizAbn.trim();
    setBizMsg(null);
    setBizErr(null);
    if (trimmedName.length < 2) {
      setBizErr("Enter a business name (at least 2 characters).");
      return;
    }
    setBizBusy(true);
    try {
      const res = await apiClient.updateMerchant(merchant.businessId, {
        name: trimmedName,
        category: trimmedCategory || merchant.category,
        abn: trimmedAbn,
      });
      setBizMsg("Business profile saved.");
      onMerchantUpdated?.({
        ...merchant,
        name: res.merchant.name,
        category: res.merchant.category,
      });
    } catch (err) {
      setBizErr(
        err instanceof ApiError
          ? err.message
          : "Could not save business profile.",
      );
    } finally {
      setBizBusy(false);
    }
  }

  function handleVersionTap() {
    versionTapCountRef.current += 1;
    if (versionTapTimerRef.current) {
      clearTimeout(versionTapTimerRef.current);
    }
    if (versionTapCountRef.current >= 7) {
      versionTapCountRef.current = 0;
      setServerInput(apiClient.getBaseUrl());
      setServerNotice(null);
      setServerModalOpen(true);
      return;
    }
    versionTapTimerRef.current = setTimeout(() => {
      versionTapCountRef.current = 0;
    }, 2500);
  }

  async function handleSaveServer() {
    setServerNotice(null);
    try {
      const next = await saveApiOriginOverride(serverInput);
      setServerInput(next);
      setServerNotice(`Using ${next}`);
    } catch (err) {
      setServerNotice(
        err instanceof Error
          ? err.message
          : "Enter a valid https:// server URL.",
      );
    }
  }

  async function handleResetServer() {
    setServerNotice(null);
    const next = await saveApiOriginOverride(null);
    setServerInput(next);
    setServerNotice(`Reset to default (${resolveApiOrigin()})`);
  }

  const loadTeam = useCallback(
    async (preserveMessage = false) => {
      setTeamLoading(true);
      if (!preserveMessage) {
        setTeamMsg(null);
      }
      try {
        const res = await apiClient.listTeam(merchant.businessId);
        setMembers(res.members ?? []);
      } catch (err) {
        setTeamMsg(
          err instanceof ApiError ? err.message : "Could not load team members.",
        );
      } finally {
        setTeamLoading(false);
      }
    },
    [merchant.businessId],
  );

  async function handleInviteStaff() {
    if (!inviteEmail.trim().includes("@")) {
      setTeamMsg("Enter a valid staff email address.");
      return;
    }
    setTeamMsg(null);
    try {
      const res = await apiClient.inviteTeamMember(merchant.businessId, {
        email: inviteEmail.trim().toLowerCase(),
        role: inviteRole,
      });
      setInviteEmail("");
      setTeamMsg(
        res.invite.token
          ? res.emailSent
            ? `Invite emailed to ${res.invite.email}. Code: ${res.invite.token}`
            : `Invite created (email not sent). Share this code: ${res.invite.token}`
          : "Invite sent to staff member.",
      );
      void loadTeam(true);
    } catch (err) {
      setTeamMsg(
        err instanceof ApiError ? err.message : "Could not invite team member.",
      );
    }
  }

  async function handleCycleRole(member: TeamMemberRecord) {
    if (member.role === "owner" || member.userId === user?.id) {
      return;
    }
    const idx = CYCLE_ROLES.indexOf(member.role);
    const nextRole = CYCLE_ROLES[(idx + 1) % CYCLE_ROLES.length];
    try {
      await apiClient.updateTeamMember(merchant.businessId, member.id, {
        role: nextRole,
      });
      setTeamMsg(`Updated ${member.name} to ${nextRole}.`);
      void loadTeam(true);
    } catch (err) {
      setTeamMsg(
        err instanceof ApiError ? err.message : "Could not update role.",
      );
    }
  }

  async function handleSetPin(member: TeamMemberRecord) {
    const pin = (pinDrafts[member.id] ?? "").replace(/[^0-9]/g, "");
    if (!/^\d{4,6}$/.test(pin)) {
      setTeamMsg("PIN must be 4 to 6 digits.");
      return;
    }
    try {
      await apiClient.updateTeamMember(merchant.businessId, member.id, { pin });
      setPinDrafts((prev) => ({ ...prev, [member.id]: "" }));
      setTeamMsg(`Counter PIN updated for ${member.name}.`);
      void loadTeam(true);
    } catch (err) {
      setTeamMsg(
        err instanceof ApiError ? err.message : "Could not set PIN.",
      );
    }
  }

  async function handleRevokeMember(member: TeamMemberRecord) {
    try {
      await apiClient.revokeTeamMember(merchant.businessId, member.id);
      setTeamMsg(`Revoked access for ${member.name}.`);
      void loadTeam(true);
    } catch (err) {
      setTeamMsg(
        err instanceof ApiError ? err.message : "Could not revoke member.",
      );
    }
  }

  function openNewLocationForm() {
    setEditingLocId(null);
    setLocName("");
    setLocAddress("");
    setLocOpeningHours("");
    setLocLat("");
    setLocLng("");
    setLocTz("Australia/Sydney");
    setLocMsg(null);
    setLocModalOpen(true);
  }

  function openEditLocationForm(loc: LocationRecord) {
    setEditingLocId(loc.id);
    setLocName(loc.name);
    setLocAddress(loc.address);
    setLocOpeningHours(loc.openingHours ?? "");
    setLocLat(loc.lat !== null ? String(loc.lat) : "");
    setLocLng(loc.lng !== null ? String(loc.lng) : "");
    setLocTz(loc.timeZone);
    setLocMsg(null);
    setLocModalOpen(true);
  }

  async function handleToggleLocationActive(loc: LocationRecord) {
    setTogglingLocId(loc.id);
    setStatusMsg(null);
    try {
      await apiClient.updateLocation(merchant.businessId, loc.id, {
        active: !loc.active,
      });
      const refreshed = await apiClient.listLocations(merchant.businessId);
      onLocationsChanged(refreshed.locations ?? []);
    } catch (err) {
      setStatusMsg(
        err instanceof ApiError
          ? err.message
          : "Could not update location status.",
      );
    } finally {
      setTogglingLocId(null);
    }
  }

  async function handleSaveLocation() {
    if (locName.trim().length < 2 || locAddress.trim().length < 4) {
      setLocMsg("Enter a location name and street address.");
      return;
    }
    setLocBusy(true);
    setLocMsg(null);
    try {
      const payload = {
        name: locName.trim(),
        address: locAddress.trim(),
        openingHours: locOpeningHours.trim() || null,
        lat: locLat.trim() !== "" ? Number(locLat) : null,
        lng: locLng.trim() !== "" ? Number(locLng) : null,
        timeZone: locTz.trim() || "Australia/Sydney",
      };
      if (editingLocId) {
        await apiClient.updateLocation(
          merchant.businessId,
          editingLocId,
          payload,
        );
      } else {
        await apiClient.createLocation(merchant.businessId, payload);
      }
      const refreshed = await apiClient.listLocations(merchant.businessId);
      onLocationsChanged(refreshed.locations ?? []);
      setLocModalOpen(false);
    } catch (err) {
      setLocMsg(
        err instanceof ApiError ? err.message : "Could not save location.",
      );
    } finally {
      setLocBusy(false);
    }
  }

  async function handleVerifyKioskPin() {
    if (!/^\d{4,6}$/.test(kioskPin)) {
      setKioskError("Enter a 4 to 6 digit staff PIN.");
      return;
    }
    setKioskBusy(true);
    setKioskError(null);
    try {
      const res = await apiClient.verifyStaffPin(merchant.businessId, kioskPin);
      if (res.verified) {
        setKioskModalOpen(false);
        setKioskPin("");
        onEnterKioskMode(res.member.name);
      } else {
        setKioskError("PIN not recognized.");
      }
    } catch (err) {
      setKioskError(
        err instanceof ApiError ? err.message : "PIN verification failed.",
      );
    } finally {
      setKioskBusy(false);
    }
  }

  async function handleOpenAuditLogs() {
    setAuditOpen(true);
    setAuditLoading(true);
    try {
      const res = await apiClient.listAuditLogs(merchant.businessId, 50);
      setAuditLogs(res.logs ?? []);
    } catch {
      setAuditLogs([]);
    } finally {
      setAuditLoading(false);
    }
  }

  async function handleExportData() {
    setExportBusy(true);
    setStatusMsg(null);
    try {
      const exported = await apiClient.exportAccount();
      const summary = JSON.stringify(exported, null, 2);
      setStatusMsg(`Export ready (${exported.exportedAt}).`);
      try {
        await Share.share({
          title: "Stampies Account Export",
          message: summary,
        });
      } catch {
        // User closed share sheet
      }
    } catch (err) {
      setStatusMsg(
        err instanceof ApiError ? err.message : "Could not export data.",
      );
    } finally {
      setExportBusy(false);
    }
  }

  async function handlePermanentDeleteAccount() {
    setDeleteError(null);
    if (!deletePassword) {
      setDeleteError("Enter your current password to confirm deletion.");
      return;
    }
    if (deleteConfirmText.trim() !== "DELETE") {
      setDeleteError('Type "DELETE" in all caps to confirm permanent deletion.');
      return;
    }
    setDeleteBusy(true);
    try {
      await apiClient.deleteAccount({
        password: deletePassword,
        confirmText: "DELETE",
        deleteOwnedBusinesses,
      });
      setDeleteOpen(false);
      onSignedOut();
    } catch (err) {
      setDeleteError(
        err instanceof ApiError
          ? err.message
          : "Could not delete account. Verify your password.",
      );
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleSignOut() {
    await apiClient.logout();
    onSignedOut();
  }

  const trialEndsIso = billing?.trialEndsAt ?? merchant.trialEndsAt ?? null;
  const trialDaysRemaining = trialEndsIso
    ? Math.max(
        0,
        Math.ceil(
          (new Date(trialEndsIso).getTime() - Date.now()) /
            (1000 * 60 * 60 * 24),
        ),
      )
    : null;
  const planLabel = String(
    billing?.plan ??
      merchant.billingStatus ??
      (merchant as { plan?: string }).plan ??
      "trial",
  ).toUpperCase();

  return (
    <View style={styles.root}>
      {/* M23: Account Profile & Switcher */}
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
          ACCOUNT & WORKSPACE
        </Text>
        <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
          {user?.name || "Merchant User"}
        </Text>
        <Text style={[styles.muted, { color: theme.colors.muted }]}>
          {user?.email || ""} - Role: {String(merchant.role || "staff").toUpperCase()}
        </Text>

        <View style={styles.rowGap}>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={onOpenLocationSwitcher}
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
              name="swap-horizontal"
              size={18}
              color={theme.colors.text}
            />
            <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
              Switch Store
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void handleSignOut()}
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
              name="log-out-outline"
              size={18}
              color={theme.colors.text}
            />
            <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
              Sign Out
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Business Profile Editor */}
      {isAdmin ? (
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
            BUSINESS PROFILE
          </Text>
          <TextInput
            value={bizName}
            onChangeText={setBizName}
            placeholder="Business Name"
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
            value={bizCategory}
            onChangeText={setBizCategory}
            placeholder="Category (e.g. Cafe, Bakery, Salon)"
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
            value={bizAbn}
            onChangeText={setBizAbn}
            placeholder="ABN (optional)"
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
          {bizErr ? (
            <Text style={{ color: theme.colors.red, ...type.caption }}>
              {bizErr}
            </Text>
          ) : null}
          {bizMsg ? (
            <Text style={{ color: theme.colors.green, ...type.caption }}>
              {bizMsg}
            </Text>
          ) : null}
          <TouchableOpacity
            accessibilityRole="button"
            disabled={bizBusy}
            onPress={() => void handleSaveBusinessProfile()}
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.colors.lavender },
            ]}
          >
            {bizBusy ? (
              <ActivityIndicator color={theme.colors.darkText} />
            ) : (
              <Text style={{ color: theme.colors.darkText, fontWeight: "700" }}>
                Save Business Profile
              </Text>
            )}
          </TouchableOpacity>
        </View>
      ) : null}

      {/* M23: Read-only Plan Status (Apple Guideline 3.1.1 compliant: ZERO external billing links or upgrade steering on iOS) */}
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
          SUBSCRIPTION STATUS
        </Text>
        <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
          {planLabel} PLAN
        </Text>
        <Text style={[styles.muted, { color: theme.colors.muted }]}>
          Locations: {billing?.locationsUsed ?? locations.length} /{" "}
          {billing?.locationQuota ?? merchant.locationQuota ?? 1}
        </Text>
        {trialDaysRemaining !== null ? (
          <Text style={[styles.muted, { color: theme.colors.muted }]}>
            Trial days remaining: {trialDaysRemaining}
          </Text>
        ) : null}
        {Platform.OS !== "ios" ? (
          <Text style={[styles.billingNote, { color: theme.colors.faint }]}>
            Plan status and location quota are synced from your workspace account.
          </Text>
        ) : null}
      </View>

      {/* M24, M25, M26, M27: Operations */}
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
          OPERATIONS & SECURITY
        </Text>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => {
            setKioskPin("");
            setKioskError(null);
            setKioskModalOpen(true);
          }}
          style={[styles.menuRow, { borderBottomColor: theme.colors.border }]}
        >
          <Ionicons
            name="lock-closed-outline"
            size={20}
            color={theme.colors.lavenderDeep}
          />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
              Counter Kiosk Mode (PIN Lock)
            </Text>
            <Text style={{ color: theme.colors.muted, ...type.caption }}>
              Lock device to Scan tab with 4-6 digit staff PIN switcher
            </Text>
          </View>
          <Ionicons
            name="chevron-forward"
            size={18}
            color={theme.colors.faint}
          />
        </TouchableOpacity>

        {canManage ? (
          <>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => {
                setTeamOpen(true);
                void loadTeam();
              }}
              style={[
                styles.menuRow,
                { borderBottomColor: theme.colors.border },
              ]}
            >
              <Ionicons
                name="people-outline"
                size={20}
                color={theme.colors.lavenderDeep}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
                  Team & Staff RBAC
                </Text>
                <Text style={{ color: theme.colors.muted, ...type.caption }}>
                  Invite staff, assign roles, set counter PINs, revoke access
                </Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={18}
                color={theme.colors.faint}
              />
            </TouchableOpacity>

            {isAdmin ? (
              <TouchableOpacity
                accessibilityRole="button"
                onPress={openNewLocationForm}
                style={[
                  styles.menuRow,
                  { borderBottomColor: theme.colors.border },
                ]}
              >
                <Ionicons
                  name="location-outline"
                  size={20}
                  color={theme.colors.lavenderDeep}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
                    Locations ({locations.length})
                  </Text>
                  <Text style={{ color: theme.colors.muted, ...type.caption }}>
                    Add or edit store addresses, geofence coordinates, and timezones
                  </Text>
                </View>
                <Ionicons
                  name="chevron-forward"
                  size={18}
                  color={theme.colors.faint}
                />
              </TouchableOpacity>
            ) : null}

            {isAdmin
              ? locations.map((loc) => (
                  <View
                    key={loc.id}
                    style={[
                      styles.subLocationRow,
                      { backgroundColor: theme.colors.surface2 },
                    ]}
                  >
                    <TouchableOpacity
                      onPress={() => openEditLocationForm(loc)}
                      style={{ flex: 1 }}
                    >
                      <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                        {loc.name}
                        {loc.active ? "" : " (Paused)"}
                      </Text>
                      <Text style={{ color: theme.colors.muted, ...type.caption }}>
                        {loc.address}
                      </Text>
                      {loc.openingHours ? (
                        <Text style={{ color: theme.colors.faint, ...type.caption }}>
                          {loc.openingHours}
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityRole="button"
                      disabled={togglingLocId === loc.id}
                      onPress={() => void handleToggleLocationActive(loc)}
                      style={[
                        styles.locActionBtn,
                        {
                          borderColor: loc.active
                            ? theme.colors.border
                            : theme.colors.green,
                          backgroundColor: theme.colors.surface,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: loc.active
                            ? theme.colors.muted
                            : theme.colors.green,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        {togglingLocId === loc.id
                          ? "..."
                          : loc.active
                            ? "Pause"
                            : "Resume"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityRole="button"
                      onPress={() => openEditLocationForm(loc)}
                      style={styles.locEditLink}
                    >
                      <Text
                        style={{
                          color: theme.colors.lavenderDeep,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        Edit
                      </Text>
                    </TouchableOpacity>
                  </View>
                ))
              : null}

            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void handleOpenAuditLogs()}
              style={[styles.menuRow, { borderBottomWidth: 0 }]}
            >
              <Ionicons
                name="shield-checkmark-outline"
                size={20}
                color={theme.colors.lavenderDeep}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
                  Immutable Audit Log
                </Text>
                <Text style={{ color: theme.colors.muted, ...type.caption }}>
                  Review staff adjustments, voids, and security events
                </Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={18}
                color={theme.colors.faint}
              />
            </TouchableOpacity>
          </>
        ) : null}
      </View>

      {/* M28: Appearance, Legal, Export & Delete Account */}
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
          APPEARANCE
        </Text>
        <View style={styles.rowGap}>
          {(["dark", "light", "system"] as ThemeMode[]).map((m) => {
            const selected = preference === m;
            return (
              <TouchableOpacity
                key={m}
                onPress={() => setPreference(m)}
                style={[
                  styles.themeChip,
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
                    color: selected ? theme.colors.darkText : theme.colors.text,
                    fontSize: 13,
                    fontWeight: "700",
                    textTransform: "capitalize",
                  }}
                >
                  {m}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <Text
          style={[
            styles.label,
            { color: theme.colors.muted, marginTop: 10 },
          ]}
        >
          LEGAL, DATA & PRIVACY
        </Text>

        {(
          [
            { key: "privacy", label: "Privacy Policy" },
            { key: "terms", label: "Terms of Use" },
            { key: "support", label: "Support & Help" },
          ] as const
        ).map((item) => (
          <TouchableOpacity
            key={item.key}
            onPress={() => onOpenLegal(item.key)}
            style={[styles.menuRow, { borderBottomColor: theme.colors.border }]}
          >
            <Text style={{ color: theme.colors.text, flex: 1, ...type.bodyStrong }}>
              {item.label}
            </Text>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={theme.colors.faint}
            />
          </TouchableOpacity>
        ))}

        <TouchableOpacity
          accessibilityRole="button"
          disabled={exportBusy}
          onPress={() => void handleExportData()}
          style={[
            styles.secondaryBtn,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              marginTop: 8,
            },
          ]}
        >
          {exportBusy ? (
            <ActivityIndicator size="small" color={theme.colors.text} />
          ) : (
            <>
              <Ionicons
                name="download-outline"
                size={18}
                color={theme.colors.text}
              />
              <Text style={{ color: theme.colors.text, fontWeight: "600" }}>
                Export Account Data (JSON)
              </Text>
            </>
          )}
        </TouchableOpacity>

        {statusMsg ? (
          <Text style={{ color: theme.colors.lavenderDeep, ...type.caption }}>
            {statusMsg}
          </Text>
        ) : null}

        {/* Apple Guideline 5.1.1(v) Permanent Delete Account */}
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => {
            setDeletePassword("");
            setDeleteConfirmText("");
            setDeleteOwnedBusinesses(false);
            setDeleteError(null);
            setDeleteOpen(true);
          }}
          style={[
            styles.dangerBtn,
            { borderColor: theme.colors.red, marginTop: 6 },
          ]}
        >
          <Ionicons name="trash-outline" size={18} color={theme.colors.red} />
          <Text style={{ color: theme.colors.red, fontWeight: "700" }}>
            Delete Account Permanently
          </Text>
        </TouchableOpacity>
      </View>

      {/* M24: Team Modal */}
      <Modal
        visible={teamOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setTeamOpen(false)}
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
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Team & Staff RBAC
              </Text>
              <TouchableOpacity
                onPress={() => setTeamOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingBottom: 24 }}
            >
              <Text style={[styles.label, { color: theme.colors.muted }]}>
                INVITE STAFF MEMBER
              </Text>
              <TextInput
                value={inviteEmail}
                onChangeText={setInviteEmail}
                placeholder="staff@yourbusiness.com"
                placeholderTextColor={theme.colors.faint}
                autoCapitalize="none"
                keyboardType="email-address"
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    color: theme.colors.text,
                  },
                ]}
              />
              <View style={styles.chipWrap}>
                {(["admin", "manager", "staff", "viewer"] as StaffRole[]).map(
                  (r) => (
                    <TouchableOpacity
                      key={r}
                      onPress={() => setInviteRole(r)}
                      style={[
                        styles.roleChip,
                        {
                          backgroundColor:
                            inviteRole === r
                              ? theme.colors.lavender
                              : theme.colors.surface2,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color:
                            inviteRole === r
                              ? theme.colors.darkText
                              : theme.colors.text,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        {r.toUpperCase()}
                      </Text>
                    </TouchableOpacity>
                  ),
                )}
              </View>
              <TouchableOpacity
                onPress={() => void handleInviteStaff()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender },
                ]}
              >
                <Text style={{ color: theme.colors.darkText, fontWeight: "700" }}>
                  Send Staff Invite
                </Text>
              </TouchableOpacity>

              {teamMsg ? (
                <Text style={{ color: theme.colors.lavenderDeep, ...type.caption }}>
                  {teamMsg}
                </Text>
              ) : null}

              <Text style={[styles.label, { color: theme.colors.muted, marginTop: 6 }]}>
                CURRENT MEMBERS
              </Text>
              {teamLoading ? (
                <ActivityIndicator color={theme.colors.lavender} />
              ) : (
                members.map((m) => (
                  <View
                    key={m.id}
                    style={[
                      styles.memberCard,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
                          {m.name} ({m.role})
                        </Text>
                        <Text style={{ color: theme.colors.muted, ...type.caption }}>
                          {m.email} - {m.hasPin ? "PIN set" : "No PIN"}
                        </Text>
                      </View>
                      {isAdmin && m.role !== "owner" && m.userId !== user?.id ? (
                        <TouchableOpacity onPress={() => void handleCycleRole(m)}>
                          <Text style={{ color: theme.colors.lavenderDeep, fontWeight: "700", fontSize: 12 }}>
                            Cycle Role
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                    {isAdmin ? (
                      <View style={styles.rowGap}>
                        <TextInput
                          value={pinDrafts[m.id] ?? ""}
                          onChangeText={(v) =>
                            setPinDrafts((p) => ({
                              ...p,
                              [m.id]: v.replace(/[^0-9]/g, "").slice(0, 6),
                            }))
                          }
                          placeholder="New 4-6 digit PIN"
                          placeholderTextColor={theme.colors.faint}
                          keyboardType="number-pad"
                          secureTextEntry
                          style={[
                            styles.input,
                            {
                              flex: 1,
                              minHeight: 40,
                              backgroundColor: theme.colors.surface,
                              borderColor: theme.colors.border,
                              color: theme.colors.text,
                            },
                          ]}
                        />
                        <TouchableOpacity
                          onPress={() => void handleSetPin(m)}
                          style={[
                            styles.smallBtn,
                            { backgroundColor: theme.colors.lavender },
                          ]}
                        >
                          <Text style={{ color: theme.colors.darkText, fontWeight: "700", fontSize: 12 }}>
                            Set PIN
                          </Text>
                        </TouchableOpacity>
                        {m.role !== "owner" && m.userId !== user?.id ? (
                          <TouchableOpacity
                            onPress={() => void handleRevokeMember(m)}
                            style={[
                              styles.smallBtn,
                              { backgroundColor: theme.colors.red },
                            ]}
                          >
                            <Text style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 12 }}>
                              Revoke
                            </Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* M25: Location Add/Edit Modal */}
      <Modal
        visible={locModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setLocModalOpen(false)}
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
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                {editingLocId ? "Edit Location" : "Add Location"}
              </Text>
              <TouchableOpacity
                onPress={() => setLocModalOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>
            <View style={{ gap: 10 }}>
              <TextInput
                value={locName}
                onChangeText={setLocName}
                placeholder="Location Name"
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
                value={locAddress}
                onChangeText={setLocAddress}
                placeholder="Street Address"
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
                value={locOpeningHours}
                onChangeText={setLocOpeningHours}
                placeholder="Opening hours (optional, e.g. Mon-Fri 7am-4pm)"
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
              <View style={styles.rowGap}>
                <TextInput
                  value={locLat}
                  onChangeText={setLocLat}
                  placeholder="Lat (optional)"
                  placeholderTextColor={theme.colors.faint}
                  keyboardType="numbers-and-punctuation"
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
                <TextInput
                  value={locLng}
                  onChangeText={setLocLng}
                  placeholder="Lng (optional)"
                  placeholderTextColor={theme.colors.faint}
                  keyboardType="numbers-and-punctuation"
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
              <TextInput
                value={locTz}
                onChangeText={setLocTz}
                placeholder="Timezone (e.g. Australia/Sydney)"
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
              {locMsg ? (
                <Text style={{ color: theme.colors.red, ...type.caption }}>
                  {locMsg}
                </Text>
              ) : null}
              <TouchableOpacity
                disabled={locBusy}
                onPress={() => void handleSaveLocation()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender },
                ]}
              >
                {locBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text style={{ color: theme.colors.darkText, fontWeight: "700" }}>
                    Save Location
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* M26: Counter Kiosk PIN Modal */}
      <Modal
        visible={kioskModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setKioskModalOpen(false)}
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
            <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
              Enter Counter Staff PIN
            </Text>
            <Text style={[styles.muted, { color: theme.colors.muted }]}>
              Locks this device to the Scan screen for counter staff. A valid
              4-6 digit PIN is required to unlock. Need a PIN? Set one in Team &
              Staff RBAC first.
            </Text>
            <TextInput
              value={kioskPin}
              onChangeText={(v) =>
                setKioskPin(v.replace(/[^0-9]/g, "").slice(0, 6))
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
            {kioskError ? (
              <Text style={{ color: theme.colors.red, ...type.caption }}>
                {kioskError}
              </Text>
            ) : null}
            <View style={styles.rowGap}>
              <TouchableOpacity
                onPress={() => setKioskModalOpen(false)}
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
                disabled={kioskBusy}
                onPress={() => void handleVerifyKioskPin()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender, flex: 1 },
                ]}
              >
                {kioskBusy ? (
                  <ActivityIndicator color={theme.colors.darkText} />
                ) : (
                  <Text style={{ color: theme.colors.darkText, fontWeight: "700" }}>
                    Lock Kiosk
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* M27: Audit Log Modal */}
      <Modal
        visible={auditOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAuditOpen(false)}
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
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Immutable Audit Log
              </Text>
              <TouchableOpacity
                onPress={() => setAuditOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
            >
              {auditLoading ? (
                <ActivityIndicator color={theme.colors.lavender} />
              ) : auditLogs.length === 0 ? (
                <Text style={{ color: theme.colors.muted, ...type.body }}>
                  No audit events logged yet.
                </Text>
              ) : (
                auditLogs.map((log) => (
                  <View
                    key={log.id}
                    style={[
                      styles.auditRow,
                      { borderBottomColor: theme.colors.border },
                    ]}
                  >
                    <Text style={{ color: theme.colors.text, ...type.bodyStrong }}>
                      {log.action}
                    </Text>
                    <Text style={{ color: theme.colors.muted, ...type.caption }}>
                      {log.actorName} ({log.actorRole})
                      {log.locationName ? ` - ${log.locationName}` : ""}
                      {log.reason ? ` - ${log.reason}` : ""}
                    </Text>
                    <Text style={{ color: theme.colors.faint, ...type.caption }}>
                      {new Date(log.createdAt).toLocaleString()}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* M28: Apple Guideline 5.1.1(v) Permanent Delete Account Modal */}
      <Modal
        visible={deleteOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteOpen(false)}
      >
        <View style={styles.centerBackdrop}>
          <View
            style={[
              styles.dialogCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.red,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: theme.colors.red }]}>
              Delete Account Permanently
            </Text>
            <Text style={[styles.muted, { color: theme.colors.muted }]}>
              This action permanently deletes your Stampies account and cannot
              be undone. Enter your password and type DELETE to confirm.
            </Text>

            <TextInput
              value={deletePassword}
              onChangeText={setDeletePassword}
              placeholder="Current password"
              placeholderTextColor={theme.colors.faint}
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

            <TextInput
              value={deleteConfirmText}
              onChangeText={setDeleteConfirmText}
              placeholder='Type "DELETE" to confirm'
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

            <View style={styles.rowBetween}>
              <Text
                style={{
                  color: theme.colors.muted,
                  flex: 1,
                  paddingRight: 8,
                  ...type.caption,
                }}
              >
                Also delete businesses I solely own
              </Text>
              <Switch
                value={deleteOwnedBusinesses}
                onValueChange={setDeleteOwnedBusinesses}
              />
            </View>

            {deleteError ? (
              <Text style={{ color: theme.colors.red, ...type.caption }}>
                {deleteError}
              </Text>
            ) : null}

            <View style={styles.rowGap}>
              <TouchableOpacity
                onPress={() => setDeleteOpen(false)}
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
                disabled={deleteBusy}
                onPress={() => void handlePermanentDeleteAccount()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.red, flex: 1 },
                ]}
              >
                {deleteBusy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={{ color: "#FFFFFF", fontWeight: "700" }}>
                    Delete Account
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Hidden QA Server Settings Modal (7-tap version footer) */}
      <Modal
        visible={serverModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setServerModalOpen(false)}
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
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                QA Server Settings
              </Text>
              <TouchableOpacity
                onPress={() => setServerModalOpen(false)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.label, { color: theme.colors.muted }]}>
              API SERVER ORIGIN
            </Text>
            <TextInput
              value={serverInput}
              onChangeText={setServerInput}
              placeholder={resolveApiOrigin()}
              placeholderTextColor={theme.colors.faint}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
            {serverNotice ? (
              <Text style={{ color: theme.colors.muted, ...type.caption }}>
                {serverNotice}
              </Text>
            ) : null}
            <View style={styles.rowGap}>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => void handleSaveServer()}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: theme.colors.lavender, flex: 1 },
                ]}
              >
                <Text style={{ color: theme.colors.darkText, fontWeight: "700" }}>
                  Save Origin
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => void handleResetServer()}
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
                  Reset Default
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <TouchableOpacity
        activeOpacity={0.7}
        onPress={handleVersionTap}
        style={styles.versionFooter}
      >
        <Text style={{ color: theme.colors.faint, ...type.caption }}>
          Stampies v1.0.0
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  auditRow: {
    borderBottomWidth: 1,
    gap: 2,
    paddingVertical: 10,
  },
  billingNote: {
    ...type.caption,
    marginTop: 4,
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 10,
    padding: spacing.card,
  },
  centerBackdrop: {
    backgroundColor: "rgba(0,0,0,0.68)",
    flex: 1,
    justifyContent: "center",
    padding: spacing.screen,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  closeIcon: {
    alignItems: "center",
    height: spacing.touchMin,
    justifyContent: "center",
    width: spacing.touchMin,
  },
  dangerBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  dialogCard: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1.5,
    gap: 12,
    padding: 20,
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
  },
  locActionBtn: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: 10,
  },
  locEditLink: {
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: 4,
  },
  memberCard: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    gap: 8,
    padding: 12,
  },
  menuRow: {
    alignItems: "center",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 54,
    paddingVertical: 8,
  },
  modalBackdrop: {
    backgroundColor: "rgba(0,0,0,0.65)",
    flex: 1,
    justifyContent: "flex-end",
  },
  muted: {
    ...type.body,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  roleChip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  root: {
    gap: 14,
  },
  rowBetween: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  rowGap: {
    flexDirection: "row",
    gap: 8,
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
  sectionTitle: {
    ...type.section,
  },
  sheet: {
    borderTopLeftRadius: spacing.radiusCard,
    borderTopRightRadius: spacing.radiusCard,
    borderWidth: 1,
    maxHeight: "82%",
    padding: spacing.screen,
  },
  smallBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 12,
  },
  subLocationRow: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  themeChip: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
  },
  versionFooter: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
  },
});
