import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  ApiError,
  apiClient,
  type CustomerDetailResponse,
  type CustomerListItem,
} from "../lib/api";
import type {
  AnalyticsSummary,
  CampaignRecord,
  LocationRecord,
  MerchantSummary,
} from "../lib/contracts";
import { BarChart, ChartLegend } from "../components/BarChart";
import { spacing, type, useTheme } from "../theme";

type SubTab = "overview" | "customers" | "campaigns";
type RangeKey = "7d" | "30d" | "90d" | "all";
type CustomerFilter =
  | "all"
  | "reward-ready"
  | "lapsed"
  | "birthdays"
  | "opted-in"
  | "vip"
  | "new";
type CampaignKind = "winback" | "birthday" | "broadcast";
type CampaignSegment =
  | "all"
  | "lapsed"
  | "reward-ready"
  | "birthdays"
  | "vip"
  | "new";
type CampaignChannel = "both" | "wallet" | "email";

function formatHourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "12 AM";
  if (h < 12) return `${h} AM`;
  if (h === 12) return "12 PM";
  return `${h - 12} PM`;
}

function formatMemberLabel(
  memberCode: string | null | undefined,
  passId: string,
): string {
  if (memberCode && memberCode.trim() !== "") {
    return `#${memberCode.trim()}`;
  }
  const cleaned = passId.replace(/^stp_/i, "").slice(0, 8);
  return cleaned ? `#${cleaned}` : "Member";
}

interface AnalyticsScreenProps {
  merchant: MerchantSummary;
  locations: LocationRecord[];
  activeLocationId: string | null;
}

export function AnalyticsScreen({
  merchant,
  locations,
  activeLocationId,
}: AnalyticsScreenProps) {
  const { theme } = useTheme();
  const [subTab, setSubTab] = useState<SubTab>("overview");

  // M19 Overview state
  const [range, setRange] = useState<RangeKey>("7d");
  const [locationFilter, setLocationFilter] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  // M20 Customers state
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("all");
  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [customersError, setCustomersError] = useState<string | null>(null);

  // M21 Customer Detail modal
  const [detail, setDetail] = useState<CustomerDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [auditReason, setAuditReason] = useState("");
  const [managerBusy, setManagerBusy] = useState(false);
  const [detailFeedback, setDetailFeedback] = useState<string | null>(null);
  const [staffNotesInput, setStaffNotesInput] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);

  // M22 Campaigns state
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);
  const [campaignKind, setCampaignKind] = useState<CampaignKind>("winback");
  const [campaignSegment, setCampaignSegment] =
    useState<CampaignSegment>("lapsed");
  const [campaignChannel, setCampaignChannel] =
    useState<CampaignChannel>("both");
  const [campaignMsg, setCampaignMsg] = useState(
    "We miss you! Drop in this week for a bonus stamp on your loyalty card.",
  );
  const [sendingCampaign, setSendingCampaign] = useState(false);
  const [campaignReceipt, setCampaignReceipt] = useState<string | null>(null);

  const canManagePasses =
    merchant.role === "owner" ||
    merchant.role === "admin" ||
    merchant.role === "manager";

  const loadAnalytics = useCallback(async () => {
    setLoadingStats(true);
    setStatsError(null);
    try {
      const res = await apiClient.getAnalytics(
        merchant.businessId,
        range,
        locationFilter,
      );
      setAnalytics(res);
    } catch (err) {
      setStatsError(
        err instanceof ApiError ? err.message : "Could not load analytics.",
      );
    } finally {
      setLoadingStats(false);
    }
  }, [merchant.businessId, range, locationFilter]);

  const loadCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    setCustomersError(null);
    try {
      const res = await apiClient.listCustomers(
        merchant.businessId,
        query,
        filter,
      );
      setCustomers(res.customers ?? []);
    } catch (err) {
      setCustomersError(
        err instanceof ApiError ? err.message : "Could not load customers.",
      );
    } finally {
      setLoadingCustomers(false);
    }
  }, [merchant.businessId, query, filter]);

  const loadCampaigns = useCallback(async () => {
    setLoadingCampaigns(true);
    try {
      const res = await apiClient.listCampaigns(merchant.businessId);
      setCampaigns(res.campaigns ?? []);
    } catch {
      // Handled quietly
    } finally {
      setLoadingCampaigns(false);
    }
  }, [merchant.businessId]);

  useEffect(() => {
    if (subTab === "overview") {
      void loadAnalytics();
    } else if (subTab === "customers") {
      void loadCustomers();
    } else if (subTab === "campaigns") {
      void loadCampaigns();
    }
  }, [subTab, loadAnalytics, loadCustomers, loadCampaigns]);

  async function openCustomerDetail(membershipId: string) {
    setDetailLoading(true);
    setDetailFeedback(null);
    setAuditReason("");
    try {
      const res = await apiClient.getCustomerDetail(
        merchant.businessId,
        membershipId,
      );
      setDetail(res);
      setStaffNotesInput(res.customer.staffNotes ?? "");
    } catch (err) {
      setCustomersError(
        err instanceof ApiError
          ? err.message
          : "Could not load customer details.",
      );
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleSaveStaffNotes() {
    if (!detail) return;
    setSavingNotes(true);
    setDetailFeedback(null);
    try {
      const cleaned = staffNotesInput.trim() || null;
      const res = await apiClient.updateCustomerNotes(
        merchant.businessId,
        detail.customer.membershipId,
        cleaned,
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              customer: { ...prev.customer, staffNotes: res.staffNotes },
            }
          : prev,
      );
      setCustomers((prev) =>
        prev.map((c) =>
          c.membershipId === detail.customer.membershipId
            ? { ...c, staffNotes: res.staffNotes }
            : c,
        ),
      );
      setDetailFeedback("Staff notes saved.");
    } catch (err) {
      setDetailFeedback(
        err instanceof ApiError ? err.message : "Could not save staff notes.",
      );
    } finally {
      setSavingNotes(false);
    }
  }

  async function handleManualStamp() {
    if (!detail) return;
    if (auditReason.trim().length < 3) {
      setDetailFeedback("Enter an audit reason (at least 3 characters).");
      return;
    }
    const locId = activeLocationId ?? locations[0]?.id;
    if (!locId) {
      setDetailFeedback("No active location found for manual stamp.");
      return;
    }
    setManagerBusy(true);
    setDetailFeedback(null);
    try {
      await apiClient.issueStamp({
        businessId: merchant.businessId,
        membershipId: detail.customer.membershipId,
        passId: detail.customer.passId,
        locationId: locId,
        method: "Staff",
        count: 1,
        auditReason: auditReason.trim(),
      });
      setAuditReason("");
      await openCustomerDetail(detail.customer.membershipId);
      setDetailFeedback("Manual stamp recorded in audit ledger.");
    } catch (err) {
      setDetailFeedback(
        err instanceof ApiError ? err.message : "Could not issue manual stamp.",
      );
    } finally {
      setManagerBusy(false);
    }
  }

  async function handleVoidPass() {
    if (!detail) return;
    if (auditReason.trim().length < 3) {
      setDetailFeedback("Enter a reason before voiding this pass.");
      return;
    }
    setManagerBusy(true);
    setDetailFeedback(null);
    try {
      await apiClient.voidPass(detail.customer.membershipId, {
        businessId: merchant.businessId,
        reason: auditReason.trim(),
      });
      setAuditReason("");
      await openCustomerDetail(detail.customer.membershipId);
      setDetailFeedback("Pass voided and logged.");
    } catch (err) {
      setDetailFeedback(
        err instanceof ApiError ? err.message : "Could not void pass.",
      );
    } finally {
      setManagerBusy(false);
    }
  }

  async function handleSendCampaign() {
    if (campaignMsg.trim().length < 5) {
      setCampaignReceipt("Enter a campaign message of at least 5 characters.");
      return;
    }
    setSendingCampaign(true);
    setCampaignReceipt(null);
    try {
      const res = await apiClient.sendCampaign(merchant.businessId, {
        kind: campaignKind,
        segment: campaignSegment,
        channel: campaignChannel,
        message: campaignMsg.trim(),
      });
      setCampaignReceipt(
        `Queued: ${res.queued} | Skipped opt-out: ${res.skippedOptOut} | Rate-limited: ${res.skippedRateLimit} | No channel: ${res.skippedNoChannel}`,
      );
      void loadCampaigns();
    } catch (err) {
      setCampaignReceipt(
        err instanceof ApiError
          ? err.message
          : "Could not queue campaign.",
      );
    } finally {
      setSendingCampaign(false);
    }
  }

  const topPeakHours = analytics?.peakHours
    ? [...analytics.peakHours]
        .filter((h) => h.stamps > 0)
        .sort((a, b) => b.stamps - a.stamps)
        .slice(0, 4)
    : [];

  const splitTotal = analytics
    ? analytics.split.QR + analytics.split.Staff + analytics.split.NFC
    : 0;

  return (
    <View style={styles.root}>
      {/* Sub-tab switcher */}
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
            { key: "overview", label: "Overview" },
            { key: "customers", label: "Customers" },
            { key: "campaigns", label: "Campaigns" },
          ] as const
        ).map((t) => {
          const active = subTab === t.key;
          return (
            <TouchableOpacity
              key={t.key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setSubTab(t.key)}
              style={[
                styles.modeTab,
                active && { backgroundColor: theme.colors.lavender },
              ]}
            >
              <Text
                style={{
                  color: active ? theme.colors.darkText : theme.colors.muted,
                  fontSize: 13,
                  fontWeight: "700",
                }}
              >
                {t.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* M19: OVERVIEW */}
      {subTab === "overview" ? (
        <View style={{ gap: 12 }}>
          {/* Range selector */}
          <View style={styles.chipRow}>
            {(["7d", "30d", "90d", "all"] as const).map((r) => {
              const active = range === r;
              return (
                <TouchableOpacity
                  key={r}
                  onPress={() => setRange(r)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active
                        ? theme.colors.lavender
                        : theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.darkText : theme.colors.text,
                      fontSize: 13,
                      fontWeight: "700",
                    }}
                  >
                    {r === "all" ? "All Time" : r.toUpperCase()}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Location filter */}
          {locations.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              <TouchableOpacity
                onPress={() => setLocationFilter(null)}
                style={[
                  styles.chip,
                  {
                    backgroundColor:
                      locationFilter === null
                        ? theme.colors.lavender
                        : theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color:
                      locationFilter === null
                        ? theme.colors.darkText
                        : theme.colors.text,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  All Locations
                </Text>
              </TouchableOpacity>
              {locations.map((loc) => {
                const selected = locationFilter === loc.id;
                return (
                  <TouchableOpacity
                    key={loc.id}
                    onPress={() => setLocationFilter(loc.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.lavender
                          : theme.colors.surface,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: selected
                          ? theme.colors.darkText
                          : theme.colors.text,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {loc.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : null}

          {loadingStats ? (
            <ActivityIndicator
              size="large"
              color={theme.colors.lavender}
              style={{ marginVertical: 24 }}
            />
          ) : statsError ? (
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.red,
                },
              ]}
            >
              <Text style={{ color: theme.colors.red, ...type.body }}>
                {statsError}
              </Text>
            </View>
          ) : analytics ? (
            <>
              {analytics.stampsGiven === 0 && analytics.activePasses === 0 ? (
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[styles.sectionTitle, { color: theme.colors.text }]}
                  >
                    No activity recorded yet
                  </Text>
                  <Text style={{ color: theme.colors.muted, ...type.body }}>
                    Share your pass link or scan your first customer pass at the
                    counter to see real-time loyalty metrics here.
                  </Text>
                </View>
              ) : null}

              {/* KPI Grid */}
              <View style={styles.kpiGrid}>
                {[
                  { label: "STAMPS GIVEN", value: String(analytics.stampsGiven) },
                  { label: "ACTIVE PASSES", value: String(analytics.activePasses) },
                  {
                    label: "UNIQUE VISITORS",
                    value: String(analytics.uniqueVisitors),
                  },
                  {
                    label: "REPEAT RATE",
                    value: `${Math.round(
                      analytics.repeatRate <= 1
                        ? analytics.repeatRate * 100
                        : analytics.repeatRate,
                    )}%`,
                  },
                  {
                    label: "REDEMPTIONS",
                    value: String(analytics.redemptionCount),
                  },
                  {
                    label: "REDEEM RATE",
                    value: `${Math.round(
                      analytics.redemptionRate <= 1
                        ? analytics.redemptionRate * 100
                        : analytics.redemptionRate,
                    )}%`,
                  },
                ].map((kpi) => (
                  <View
                    key={kpi.label}
                    style={[
                      styles.kpiCard,
                      {
                        backgroundColor: theme.colors.surface,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.label, { color: theme.colors.muted }]}>
                      {kpi.label}
                    </Text>
                    <Text style={[styles.kpiNum, { color: theme.colors.text }]}>
                      {kpi.value}
                    </Text>
                  </View>
                ))}
              </View>

              {/* BarChart */}
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                  Stamp Volume
                </Text>
                <BarChart
                  data={
                    analytics.series.length > 0
                      ? analytics.series
                      : [{ label: "-", stamps: 0 }]
                  }
                />
                <ChartLegend />
              </View>

              {/* Method Split */}
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                  Method Split
                </Text>
                {(["QR", "Staff", "NFC"] as const).map((m) => {
                  const count = analytics.split[m] ?? 0;
                  const pct =
                    splitTotal > 0 ? Math.round((count / splitTotal) * 100) : 0;
                  return (
                    <View key={m} style={styles.splitRow}>
                      <Text
                        style={{
                          color: theme.colors.text,
                          fontWeight: "600",
                          width: 56,
                        }}
                      >
                        {m}
                      </Text>
                      <View
                        style={[
                          styles.splitTrack,
                          { backgroundColor: theme.colors.surface2 },
                        ]}
                      >
                        <View
                          style={[
                            styles.splitFill,
                            {
                              width: `${pct}%`,
                              backgroundColor: theme.colors.lavenderDeep,
                            },
                          ]}
                        />
                      </View>
                      <Text
                        style={[styles.splitVal, { color: theme.colors.muted }]}
                      >
                        {count} ({pct}%)
                      </Text>
                    </View>
                  );
                })}
              </View>

              {/* Peak Hours */}
              {topPeakHours.length > 0 ? (
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[styles.sectionTitle, { color: theme.colors.text }]}
                  >
                    Peak Hours
                  </Text>
                  <View style={styles.peakGrid}>
                    {topPeakHours.map((slot) => (
                      <View
                        key={slot.hour}
                        style={[
                          styles.peakPill,
                          {
                            backgroundColor: theme.colors.surface2,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: theme.colors.text,
                            fontSize: 15,
                            fontWeight: "700",
                          }}
                        >
                          {formatHourLabel(slot.hour)}
                        </Text>
                        <Text
                          style={{ color: theme.colors.muted, ...type.caption }}
                        >
                          {slot.stamps} {slot.stamps === 1 ? "stamp" : "stamps"}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}

              {/* Staff Leaderboard */}
              {analytics.staffLeaderboard &&
              analytics.staffLeaderboard.length > 0 ? (
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[styles.sectionTitle, { color: theme.colors.text }]}
                  >
                    Staff Leaderboard
                  </Text>
                  {analytics.staffLeaderboard.map((entry, idx) => (
                    <View
                      key={entry.staffId ?? `${entry.staffName}-${idx}`}
                      style={[
                        styles.recentRow,
                        { borderBottomColor: theme.colors.border },
                      ]}
                    >
                      <Text
                        style={[
                          styles.rankBadge,
                          { color: theme.colors.lavenderDeep },
                        ]}
                      >
                        #{idx + 1}
                      </Text>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: theme.colors.text,
                            ...type.bodyStrong,
                          }}
                        >
                          {entry.staffName}
                        </Text>
                        <Text
                          style={{ color: theme.colors.muted, ...type.caption }}
                        >
                          {entry.stamps} stamps - {entry.redemptions} redemptions
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}

              {/* Recent Activity */}
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                  Recent Activity
                </Text>
                {analytics.recent.length === 0 ? (
                  <Text style={{ color: theme.colors.muted, ...type.body }}>
                    No recent counter events in this range.
                  </Text>
                ) : (
                  analytics.recent.map((ev) => (
                    <TouchableOpacity
                      key={ev.id}
                      onPress={() => void openCustomerDetail(ev.membershipId)}
                      style={[
                        styles.recentRow,
                        { borderBottomColor: theme.colors.border },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: theme.colors.text,
                            ...type.bodyStrong,
                          }}
                        >
                          {ev.customerName} ({ev.kind === "redeem" ? "Redeemed" : "+1 Stamp"})
                        </Text>
                        <Text
                          style={{ color: theme.colors.muted, ...type.caption }}
                        >
                          {ev.method} by {ev.staffName} -{" "}
                          {new Date(ev.createdAt).toLocaleString()}
                        </Text>
                      </View>
                      <Ionicons
                        name="chevron-forward"
                        size={18}
                        color={theme.colors.faint}
                      />
                    </TouchableOpacity>
                  ))
                )}
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {/* M20: CUSTOMERS DIRECTORY */}
      {subTab === "customers" ? (
        <View style={{ gap: 12 }}>
          <View style={styles.searchRow}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search by name or pass ID"
              placeholderTextColor={theme.colors.faint}
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
            <TouchableOpacity
              onPress={() => void loadCustomers()}
              style={[
                styles.searchBtn,
                { backgroundColor: theme.colors.lavender },
              ]}
            >
              <Ionicons name="search" size={20} color={theme.colors.darkText} />
            </TouchableOpacity>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8 }}
          >
            {(
              [
                { key: "all", label: "All" },
                { key: "reward-ready", label: "Reward Ready" },
                { key: "lapsed", label: "Lapsed" },
                { key: "birthdays", label: "Birthdays" },
                { key: "opted-in", label: "Opted-In" },
                { key: "vip", label: "VIP" },
                { key: "new", label: "New" },
              ] as const
            ).map((f) => {
              const active = filter === f.key;
              return (
                <TouchableOpacity
                  key={f.key}
                  onPress={() => setFilter(f.key)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active
                        ? theme.colors.lavender
                        : theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.darkText : theme.colors.text,
                      fontSize: 12,
                      fontWeight: "700",
                    }}
                  >
                    {f.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {loadingCustomers ? (
            <ActivityIndicator
              size="large"
              color={theme.colors.lavender}
              style={{ marginVertical: 20 }}
            />
          ) : customersError ? (
            <Text style={{ color: theme.colors.red }}>{customersError}</Text>
          ) : customers.length === 0 ? (
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={{ color: theme.colors.muted, ...type.body }}>
                No customers match this filter.
              </Text>
            </View>
          ) : (
            customers.map((c) => (
              <TouchableOpacity
                key={c.membershipId}
                onPress={() => void openCustomerDetail(c.membershipId)}
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text
                      style={{ color: theme.colors.text, ...type.bodyStrong }}
                    >
                      {c.customerName || "Anonymous Pass Holder"}
                    </Text>
                    <Text style={{ color: theme.colors.muted, ...type.caption }}>
                      {formatMemberLabel(c.memberCode, c.passId)} - {c.stamps} /{" "}
                      {c.target} stamps - {c.totalVisits} visits -{" "}
                      {c.marketingOptIn ? "Opted in" : "No marketing"}
                    </Text>
                  </View>
                  <View style={styles.badgeCol}>
                    {(c.rewardsAvailable ?? 0) > 0 ? (
                      <View
                        style={[
                          styles.statePill,
                          { backgroundColor: "rgba(61,220,151,0.16)" },
                        ]}
                      >
                        <Text
                          style={{
                            color: theme.colors.green,
                            fontSize: 11,
                            fontWeight: "700",
                          }}
                        >
                          {c.rewardsAvailable} ready
                        </Text>
                      </View>
                    ) : null}
                    <View
                      style={[
                        styles.statePill,
                        { backgroundColor: theme.colors.surface2 },
                      ]}
                    >
                      <Text
                        style={{
                          color:
                            c.state === "reward-earned"
                              ? theme.colors.green
                              : theme.colors.muted,
                          fontSize: 11,
                          fontWeight: "700",
                        }}
                      >
                        {String(c.state || "active").toUpperCase()}
                      </Text>
                    </View>
                  </View>
                </View>
              </TouchableOpacity>
            ))
          )}
        </View>
      ) : null}

      {/* M22: CAMPAIGNS */}
      {subTab === "campaigns" ? (
        <View style={{ gap: 12 }}>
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
              CAMPAIGN COMPOSER (OPTED-IN CUSTOMERS ONLY)
            </Text>
            <Text style={{ color: theme.colors.muted, ...type.caption }}>
              Messages are only queued for customers who explicitly opted in and
              have an active Wallet push or email channel.
            </Text>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              CAMPAIGN KIND
            </Text>
            <View style={styles.chipRow}>
              {(
                [
                  { key: "winback", label: "Win-Back" },
                  { key: "birthday", label: "Birthday" },
                  { key: "broadcast", label: "Broadcast" },
                ] as const
              ).map((opt) => {
                const active = campaignKind === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setCampaignKind(opt.key)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.darkText : theme.colors.text,
                        fontSize: 12,
                        fontWeight: "700",
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              SEGMENT
            </Text>
            <View style={styles.chipRow}>
              {(
                [
                  { key: "all", label: "All" },
                  { key: "lapsed", label: "Lapsed" },
                  { key: "reward-ready", label: "Reward Ready" },
                  { key: "birthdays", label: "Birthdays" },
                  { key: "vip", label: "VIP" },
                  { key: "new", label: "New" },
                ] as const
              ).map((opt) => {
                const active = campaignSegment === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setCampaignSegment(opt.key)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.darkText : theme.colors.text,
                        fontSize: 12,
                        fontWeight: "700",
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: theme.colors.muted }]}>
              CHANNEL
            </Text>
            <View style={styles.chipRow}>
              {(
                [
                  { key: "both", label: "Wallet + Email" },
                  { key: "wallet", label: "Wallet Only" },
                  { key: "email", label: "Email Only" },
                ] as const
              ).map((opt) => {
                const active = campaignChannel === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setCampaignChannel(opt.key)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active
                          ? theme.colors.lavender
                          : theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.darkText : theme.colors.text,
                        fontSize: 12,
                        fontWeight: "700",
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TextInput
              value={campaignMsg}
              onChangeText={setCampaignMsg}
              multiline
              placeholder="Write your campaign message..."
              placeholderTextColor={theme.colors.faint}
              style={[
                styles.input,
                {
                  minHeight: 84,
                  textAlignVertical: "top",
                  paddingTop: 12,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
            />
            {campaignReceipt ? (
              <Text
                style={{
                  color: theme.colors.lavenderDeep,
                  ...type.caption,
                  fontWeight: "600",
                }}
              >
                {campaignReceipt}
              </Text>
            ) : null}
            <TouchableOpacity
              accessibilityRole="button"
              disabled={sendingCampaign || !canManagePasses}
              onPress={() => void handleSendCampaign()}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: canManagePasses
                    ? theme.colors.lavender
                    : theme.colors.surface2,
                },
              ]}
            >
              {sendingCampaign ? (
                <ActivityIndicator color={theme.colors.darkText} />
              ) : (
                <Text
                  style={{
                    color: canManagePasses
                      ? theme.colors.darkText
                      : theme.colors.faint,
                    fontWeight: "700",
                    fontSize: 14,
                  }}
                >
                  Queue Campaign
                </Text>
              )}
            </TouchableOpacity>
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
            <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
              Delivery Receipts
            </Text>
            {loadingCampaigns ? (
              <ActivityIndicator color={theme.colors.lavender} />
            ) : campaigns.length === 0 ? (
              <Text style={{ color: theme.colors.muted, ...type.body }}>
                No campaigns queued yet.
              </Text>
            ) : (
              campaigns.map((camp) => (
                <View
                  key={camp.id}
                  style={[
                    styles.recentRow,
                    { borderBottomColor: theme.colors.border },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{ color: theme.colors.text, ...type.bodyStrong }}
                    >
                      {String(camp.kind || "winback").toUpperCase()}: {camp.message}
                    </Text>
                    <Text style={{ color: theme.colors.muted, ...type.caption }}>
                      Queued: {camp.queued} | Opt-out: {camp.skippedOptOut} |
                      Rate-limited: {camp.skippedRateLimit} | No channel:{" "}
                      {camp.skippedNoChannel}
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>
        </View>
      ) : null}

      {/* M21: CUSTOMER PASS DETAIL MODAL */}
      <Modal
        visible={detail !== null || detailLoading}
        transparent
        animationType="slide"
        onRequestClose={() => setDetail(null)}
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
                Customer Pass Detail
              </Text>
              <TouchableOpacity
                onPress={() => setDetail(null)}
                style={styles.closeIcon}
              >
                <Ionicons name="close" size={22} color={theme.colors.text} />
              </TouchableOpacity>
            </View>

            {detailLoading ? (
              <ActivityIndicator
                size="large"
                color={theme.colors.lavender}
                style={{ marginVertical: 28 }}
              />
            ) : detail ? (
              <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ gap: 12, paddingBottom: 24 }}
              >
                <View
                  style={[
                    styles.detailSummary,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{ color: theme.colors.text, ...type.section }}
                  >
                    {detail.customer.customerName || "Anonymous Pass Holder"}
                  </Text>
                  <Text style={{ color: theme.colors.muted, ...type.caption }}>
                    Member:{" "}
                    {formatMemberLabel(
                      detail.customer.memberCode,
                      detail.customer.passId,
                    )}{" "}
                    - Balance: {detail.customer.stamps} /{" "}
                    {detail.customer.target} ({detail.customer.state})
                    {(detail.customer.rewardsAvailable ?? 0) > 0
                      ? ` - ${detail.customer.rewardsAvailable} ready`
                      : ""}
                  </Text>
                </View>

                <View style={{ gap: 8 }}>
                  <Text style={[styles.label, { color: theme.colors.muted }]}>
                    STAFF NOTES
                  </Text>
                  <View style={styles.rowGap}>
                    <TextInput
                      value={staffNotesInput}
                      onChangeText={setStaffNotesInput}
                      placeholder="Add internal notes (e.g. Oat latte, extra hot)"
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
                    <TouchableOpacity
                      accessibilityRole="button"
                      disabled={savingNotes}
                      onPress={() => void handleSaveStaffNotes()}
                      style={[
                        styles.primaryBtn,
                        { backgroundColor: theme.colors.lavender },
                      ]}
                    >
                      {savingNotes ? (
                        <ActivityIndicator
                          size="small"
                          color={theme.colors.darkText}
                        />
                      ) : (
                        <Text
                          style={{
                            color: theme.colors.darkText,
                            fontWeight: "700",
                          }}
                        >
                          Save
                        </Text>
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {canManagePasses ? (
                  <View style={{ gap: 8 }}>
                    <Text style={[styles.label, { color: theme.colors.muted }]}>
                      MANAGER ACTIONS (AUDIT LOGGED)
                    </Text>
                    <TextInput
                      value={auditReason}
                      onChangeText={setAuditReason}
                      placeholder="Required audit reason (e.g. Missed scan at counter)"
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
                      <TouchableOpacity
                        disabled={managerBusy}
                        onPress={() => void handleManualStamp()}
                        style={[
                          styles.primaryBtn,
                          { backgroundColor: theme.colors.lavender, flex: 1 },
                        ]}
                      >
                        <Text
                          style={{
                            color: theme.colors.darkText,
                            fontWeight: "700",
                          }}
                        >
                          +1 Manual Stamp
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        disabled={managerBusy}
                        onPress={() => void handleVoidPass()}
                        style={[
                          styles.primaryBtn,
                          { backgroundColor: theme.colors.red, flex: 1 },
                        ]}
                      >
                        <Text style={{ color: "#FFFFFF", fontWeight: "700" }}>
                          Void Pass
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}

                {detailFeedback ? (
                  <Text
                    style={{
                      color: theme.colors.lavenderDeep,
                      ...type.caption,
                    }}
                  >
                    {detailFeedback}
                  </Text>
                ) : null}

                <Text style={[styles.label, { color: theme.colors.muted }]}>
                  EVENT LEDGER
                </Text>
                {detail.events.length === 0 ? (
                  <Text style={{ color: theme.colors.muted, ...type.body }}>
                    No events recorded on this pass yet.
                  </Text>
                ) : (
                  detail.events.map((ev) => (
                    <View
                      key={ev.id}
                      style={[
                        styles.recentRow,
                        { borderBottomColor: theme.colors.border },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: theme.colors.text,
                            ...type.bodyStrong,
                          }}
                        >
                          {String(ev.kind || "stamp").toUpperCase()} ({ev.delta >= 0 ? `+${ev.delta}` : ev.delta}) - {ev.method}
                        </Text>
                        <Text
                          style={{ color: theme.colors.muted, ...type.caption }}
                        >
                          {ev.staffName}
                          {ev.reason ? ` - Reason: ${ev.reason}` : ""} -{" "}
                          {new Date(ev.createdAt).toLocaleString()}
                        </Text>
                      </View>
                    </View>
                  ))
                )}
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  badgeCol: {
    alignItems: "flex-end",
    gap: 4,
  },
  card: {
    borderRadius: spacing.radiusCard,
    borderWidth: 1,
    gap: 10,
    padding: spacing.card,
  },
  chip: {
    borderRadius: spacing.radiusPill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 38,
    paddingHorizontal: 14,
  },
  chipRow: {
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
  detailSummary: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    gap: 4,
    padding: 14,
  },
  input: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flex: 1,
    fontSize: 15,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  kpiCard: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexBasis: "47%",
    flexGrow: 1,
    gap: 4,
    padding: 14,
  },
  kpiGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  kpiNum: {
    fontSize: 28,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  label: {
    ...type.label,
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
  peakGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  peakPill: {
    borderRadius: spacing.radiusInner,
    borderWidth: 1,
    flexBasis: "47%",
    flexGrow: 1,
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  primaryBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusPill,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  rankBadge: {
    fontSize: 14,
    fontWeight: "700",
    width: 30,
  },
  recentRow: {
    alignItems: "center",
    borderBottomWidth: 1,
    flexDirection: "row",
    paddingVertical: 10,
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
  searchBtn: {
    alignItems: "center",
    borderRadius: spacing.radiusInner,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  searchRow: {
    flexDirection: "row",
    gap: 8,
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
  splitFill: {
    borderRadius: 999,
    height: "100%",
  },
  splitRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  splitTrack: {
    borderRadius: 999,
    flex: 1,
    height: 10,
    overflow: "hidden",
  },
  splitVal: {
    fontVariant: ["tabular-nums"],
    minWidth: 70,
    textAlign: "right",
    ...type.caption,
  },
  statePill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
});
