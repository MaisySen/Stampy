/**
 * Typed Stampies API client implementing docs/API_CONTRACT.md.
 * Handles Bearer JWT auth, automatic 401 token refresh, Idempotency-Key
 * UUID generation, and clean ApiError normalization.
 */
import appConfig from "../../app.json";
import type {
  AnalyticsSummary,
  AuditLogEntry,
  BillingSummary,
  CampaignRecord,
  LocationRecord,
  MerchantPassView,
  MerchantSummary,
  ProgramRecord,
  RecentCounterEvent,
  StaffRole,
  StampIconKey,
  StampMethod,
  StampTransactionResult,
  TeamMemberRecord,
  UserProfile,
} from "./contracts";
import { authSession, AuthSessionManager } from "./auth";

export const DEFAULT_API_ORIGIN = "https://stampies.fintex.au";
export const API_ORIGIN_OVERRIDE_KEY = "stampies:api_origin_override";

interface OriginStorageLike {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

function getOriginStorage(): OriginStorageLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@react-native-async-storage/async-storage") as {
      default?: OriginStorageLike;
    };
    if (mod?.default && typeof mod.default.getItem === "function") {
      return mod.default;
    }
  } catch {
    // Fallback to web localStorage or no-op in Node unit tests.
  }
  try {
    const ls = (globalThis as { localStorage?: OriginStorageLike }).localStorage;
    if (ls && typeof ls.getItem === "function") {
      return ls;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return null;
}

export function normalizeOriginOverride(input: string | null | undefined): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new Error("Server URL must start with https:// or http://");
  }
  return trimmed;
}

export interface ApiErrorDetails {
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorDetails;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: ApiErrorDetails,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiFetchResponse {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}

export type ApiFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<ApiFetchResponse>;

export function resolveApiOrigin(override?: string | null): string {
  if (override && override.trim() !== "") {
    return override.trim().replace(/\/+$/, "");
  }
  const envUrl =
    typeof process !== "undefined" &&
    process.env &&
    typeof process.env.EXPO_PUBLIC_API_URL === "string"
      ? process.env.EXPO_PUBLIC_API_URL.trim()
      : "";
  if (envUrl !== "") {
    return envUrl.replace(/\/+$/, "");
  }
  const extra = (
    appConfig as {
      expo?: { extra?: { apiOrigin?: unknown; walletOrigin?: unknown } };
    }
  ).expo?.extra;
  const fromApiOrigin =
    typeof extra?.apiOrigin === "string" ? extra.apiOrigin.trim() : "";
  if (fromApiOrigin !== "") {
    return fromApiOrigin.replace(/\/+$/, "");
  }
  const fromWalletOrigin =
    typeof extra?.walletOrigin === "string" ? extra.walletOrigin.trim() : "";
  if (fromWalletOrigin !== "") {
    return fromWalletOrigin.replace(/\/+$/, "");
  }
  return DEFAULT_API_ORIGIN;
}

/**
 * Generate a UUID v4 suitable for HTTP Idempotency-Key headers.
 */
export function generateIdempotencyKey(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } })
    .crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  const template = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx";
  return template.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getDefaultFetch(): ApiFetch {
  const fn = (globalThis as { fetch?: unknown }).fetch;
  if (typeof fn !== "function") {
    throw new Error("Global fetch is not available.");
  }
  return fn as ApiFetch;
}

function parseJsonSafely(text: string): unknown {
  if (!text || text.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface CustomerListItem {
  membershipId: string;
  passId: string;
  memberCode?: string | null;
  customerName: string | null;
  stamps: number;
  target: number;
  rewardsAvailable?: number;
  state: "active" | "reward-earned" | "redeemed" | "expired";
  totalVisits: number;
  lastVisitAt: string | null;
  expiresAt?: string | null;
  staffNotes?: string | null;
  birthdayMonth: number | null;
  birthdayDay: number | null;
  marketingOptIn: boolean;
  walletConnected: boolean;
}

export interface CustomerDetailResponse {
  customer: CustomerListItem & {
    email?: string | null;
    expiryIso?: string | null;
    programReward?: string;
  };
  events: Array<{
    id: string;
    kind: "stamp" | "redeem" | "void";
    method: StampMethod;
    delta: number;
    staffName: string;
    reason: string | null;
    createdAt: string;
  }>;
}

export interface CounterQrResponse {
  code: string;
  url: string;
  expiresAt: string;
}

export interface EnrollPublicResponse {
  passId: string;
  passToken: string;
  cardUrl: string;
  appleGrant?: { token: string; expiresAt: string };
  googleGrant?: { token: string; expiresAt: string };
}

export interface CreateApiClientOptions {
  baseUrl?: string;
  sessionManager?: AuthSessionManager;
  fetchImpl?: ApiFetch;
  onUnauthorized?: () => void;
}

export class StampiesApiClient {
  private baseUrl: string;
  private readonly sessionManager: AuthSessionManager;
  private readonly fetchImpl?: ApiFetch;
  private readonly onUnauthorized?: () => void;
  private refreshFlight: Promise<boolean> | null = null;

  constructor(options: CreateApiClientOptions = {}) {
    this.baseUrl = resolveApiOrigin(options.baseUrl);
    this.sessionManager = options.sessionManager ?? authSession;
    this.fetchImpl = options.fetchImpl;
    this.onUnauthorized = options.onUnauthorized;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(override?: string | null): string {
    const normalized = normalizeOriginOverride(override);
    this.baseUrl = resolveApiOrigin(normalized);
    return this.baseUrl;
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    options: {
      body?: unknown;
      auth?: boolean;
      idempotencyKey?: string;
      bearerOverride?: string;
      retried?: boolean;
    } = {},
  ): Promise<T> {
    const useAuth = options.auth ?? true;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    if (options.bearerOverride) {
      headers.Authorization = `Bearer ${options.bearerOverride}`;
    } else if (useAuth) {
      const token = this.sessionManager.getAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    const fetcher = this.fetchImpl ?? getDefaultFetch();
    const url = `${this.baseUrl}${path}`;
    let response: ApiFetchResponse;
    try {
      response = await fetcher(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "Network request failed. Check your connection.";
      throw new ApiError(0, "NETWORK_ERROR", msg);
    }

    if (
      response.status === 401 &&
      useAuth &&
      !options.bearerOverride &&
      !options.retried &&
      !path.startsWith("/api/v1/auth/login") &&
      !path.startsWith("/api/v1/auth/refresh")
    ) {
      const refreshed = await this.tryRefreshTokens();
      if (refreshed) {
        return this.request<T>(method, path, { ...options, retried: true });
      }
      await this.sessionManager.clearSession();
      this.onUnauthorized?.();
    }

    const rawText = await response.text();
    const parsed = parseJsonSafely(rawText);

    if (!response.ok) {
      const errObj =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as { error?: unknown }).error === "object"
          ? ((parsed as { error: Record<string, unknown> }).error ?? {})
          : {};
      const code =
        typeof errObj.code === "string"
          ? errObj.code
          : `HTTP_${response.status}`;
      const message =
        typeof errObj.message === "string"
          ? errObj.message
          : `Request failed with status ${response.status}.`;
      const details =
        errObj.details && typeof errObj.details === "object"
          ? (errObj.details as ApiErrorDetails)
          : undefined;
      throw new ApiError(response.status, code, message, details);
    }

    return parsed as T;
  }

  private async tryRefreshTokens(): Promise<boolean> {
    const refreshToken = this.sessionManager.getRefreshToken();
    if (!refreshToken) {
      return false;
    }
    if (this.refreshFlight) {
      return this.refreshFlight;
    }
    this.refreshFlight = (async () => {
      try {
        const res = await this.request<{
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
        }>("POST", "/api/v1/auth/refresh", {
          auth: false,
          body: { refreshToken },
          retried: true,
        });
        await this.sessionManager.updateTokens(res);
        return true;
      } catch {
        return false;
      } finally {
        this.refreshFlight = null;
      }
    })();
    return this.refreshFlight;
  }

  // ---- 1. Health ----

  getHealth() {
    return this.request<{ ok: boolean; service: string; version: string }>(
      "GET",
      "/health",
      { auth: false },
    );
  }

  // ---- 2. Authentication & Account ----

  async signup(input: {
    name: string;
    email: string;
    password: string;
    acceptedTerms: true;
  }) {
    const res = await this.request<{
      user: UserProfile;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    }>("POST", "/api/v1/auth/signup", { auth: false, body: input });
    await this.sessionManager.setFromAuthPayload(res);
    return res;
  }

  async login(input: { email: string; password: string }) {
    const res = await this.request<{
      user: UserProfile;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      merchants: MerchantSummary[];
    }>("POST", "/api/v1/auth/login", { auth: false, body: input });
    await this.sessionManager.setFromAuthPayload(res);
    return res;
  }

  async logout(): Promise<void> {
    const refreshToken = this.sessionManager.getRefreshToken();
    try {
      if (refreshToken) {
        await this.request<void>("POST", "/api/v1/auth/logout", {
          auth: false,
          body: { refreshToken },
        });
      }
    } catch {
      // Always clear local session even if server logout fails
    } finally {
      await this.sessionManager.clearSession();
    }
  }

  forgotPassword(email: string) {
    return this.request<{ sent: boolean }>(
      "POST",
      "/api/v1/auth/forgot-password",
      { auth: false, body: { email } },
    );
  }

  resetPassword(token: string, password: string) {
    return this.request<{ reset: boolean }>(
      "POST",
      "/api/v1/auth/reset-password",
      { auth: false, body: { token, password } },
    );
  }

  getMe() {
    return this.request<{
      user: UserProfile;
      merchants: MerchantSummary[];
      isPlatformAdmin: boolean;
    }>("GET", "/api/v1/me");
  }

  async acceptInvite(
    token: string,
    input?: { name: string; email: string; password: string; pin?: string },
  ) {
    const res = await this.request<{
      merchant: MerchantSummary;
      accessToken?: string;
      refreshToken?: string;
      expiresIn?: number;
      user?: UserProfile;
    }>("POST", `/api/v1/invites/${encodeURIComponent(token.trim())}/accept`, {
      auth: !input,
      body: input ?? {},
    });
    if (res.accessToken && res.refreshToken) {
      await this.sessionManager.setFromAuthPayload({
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresIn: res.expiresIn ?? 3600,
        user: res.user ?? null,
      });
    }
    return res;
  }

  exportAccount() {
    return this.request<{
      exportedAt: string;
      user: Record<string, unknown>;
      merchants: Array<Record<string, unknown>>;
    }>("POST", "/api/v1/account/export", { body: {} });
  }

  async deleteAccount(input: {
    password: string;
    confirmText: "DELETE";
    deleteOwnedBusinesses?: boolean;
  }) {
    const res = await this.request<{ deleted: boolean }>(
      "DELETE",
      "/api/v1/account",
      { body: input },
    );
    await this.sessionManager.clearSession();
    return res;
  }

  // ---- 3. Public Customer & Wallet ----

  enrollPublicProgram(
    publicCode: string,
    input: {
      customerName?: string;
      birthdayMonth?: number;
      birthdayDay?: number;
      email?: string;
      marketingOptIn: boolean;
      isTest?: boolean;
      referralCode?: string;
    },
  ) {
    return this.request<EnrollPublicResponse>(
      "POST",
      `/api/v1/public/programs/${encodeURIComponent(publicCode)}/enroll`,
      { auth: false, body: input },
    );
  }

  requestGoogleWalletSaveUrl(grantToken: string) {
    return this.request<{ saveUrl: string }>("POST", "/wallet/google", {
      auth: false,
      bearerOverride: grantToken,
      body: {},
    });
  }

  // ---- 4. Merchant Onboarding, Locations, Team & Programs ----

  createMerchant(input: {
    name: string;
    category: string;
    abn?: string;
    location: {
      name: string;
      address: string;
      lat?: number;
      lng?: number;
      timeZone: string;
    };
    program: {
      rewardText: string;
      target: number;
      dailyLimit?: number;
      cooldownSeconds?: number;
      brandColor?: string;
      coverStyle?: string;
    };
  }) {
    return this.request<{
      merchant: MerchantSummary;
      location: LocationRecord;
      program: ProgramRecord;
    }>("POST", "/api/v1/merchants", { body: input });
  }

  getMerchant(businessId: string) {
    return this.request<{
      merchant: MerchantSummary & { abn?: string | null };
      locations: LocationRecord[];
      programs: ProgramRecord[];
    }>("GET", `/api/v1/merchants/${encodeURIComponent(businessId)}`);
  }

  updateMerchant(
    businessId: string,
    input: Partial<{ name: string; category: string; abn: string }>,
  ) {
    return this.request<{ merchant: MerchantSummary }>(
      "PATCH",
      `/api/v1/merchants/${encodeURIComponent(businessId)}`,
      { body: input },
    );
  }

  listLocations(businessId: string) {
    return this.request<{ locations: LocationRecord[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/locations`,
    );
  }

  createLocation(
    businessId: string,
    input: {
      name: string;
      address: string;
      openingHours?: string | null;
      lat?: number | null;
      lng?: number | null;
      timeZone: string;
    },
  ) {
    return this.request<{ location: LocationRecord }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/locations`,
      { body: input },
    );
  }

  updateLocation(
    businessId: string,
    locationId: string,
    input: Partial<{
      name: string;
      address: string;
      openingHours: string | null;
      lat: number | null;
      lng: number | null;
      timeZone: string;
      active: boolean;
    }>,
  ) {
    return this.request<{ location: LocationRecord }>(
      "PATCH",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/locations/${encodeURIComponent(locationId)}`,
      { body: input },
    );
  }

  listTeam(businessId: string) {
    return this.request<{ members: TeamMemberRecord[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/team`,
    );
  }

  inviteTeamMember(
    businessId: string,
    input: { email: string; role: StaffRole; name?: string },
  ) {
    return this.request<{
      invite: { id: string; token?: string; email: string; role: StaffRole };
      inviteUrl?: string;
      emailSent?: boolean;
    }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/team/invites`,
      { body: input },
    );
  }

  updateTeamMember(
    businessId: string,
    memberId: string,
    input: Partial<{ role: StaffRole; pin: string; status: string }>,
  ) {
    return this.request<{ member: TeamMemberRecord }>(
      "PATCH",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/team/${encodeURIComponent(memberId)}`,
      { body: input },
    );
  }

  revokeTeamMember(businessId: string, memberId: string) {
    return this.request<{ revoked: boolean }>(
      "DELETE",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/team/${encodeURIComponent(memberId)}`,
    );
  }

  verifyStaffPin(businessId: string, pin: string) {
    return this.request<{
      verified: boolean;
      member: { id: string; name: string; role: StaffRole };
    }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/team/pin-verify`,
      { body: { pin } },
    );
  }

  listPrograms(businessId: string) {
    return this.request<{ programs: ProgramRecord[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/programs`,
    );
  }

  updateProgram(
    businessId: string,
    programId: string,
    input: Partial<{
      businessName: string;
      rewardText: string;
      target: number;
      dailyLimit: number;
      cooldownSeconds: number;
      brandColor: string;
      foregroundColor: string;
      coverStyle: string;
      stampIcon: StampIconKey;
      welcomeStamps: number;
      milestoneAt: number | null;
      milestoneReward: string | null;
      referralEnabled: boolean;
      referralBonusStamps: number;
      doubleStampDays: number[];
      doubleStampStartHour: number | null;
      doubleStampEndHour: number | null;
      termsText: string | null;
      autoWelcomeEnabled: boolean;
      autoBirthdayEnabled: boolean;
      autoWinbackEnabled: boolean;
      autoExpiryWarnEnabled: boolean;
      photoUrl: string | null;
      logoUrl: string | null;
      menuUrl: string | null;
      wifiSsid: string | null;
      wifiPassword: string | null;
      feedbackUrl: string | null;
      externalLabel: string | null;
      externalUrl: string | null;
      nearbyEnabled: boolean;
      nearbyText: string | null;
      birthdayEnabled: boolean;
      birthdayRewardText: string | null;
      winbackDays: number;
      expiryPolicy: "none" | "rolling_days" | "fixed_date";
      expiryDays: number | null;
      expiryDate: string | null;
      status: "draft" | "published" | "paused";
    }>,
  ) {
    return this.request<{ program: ProgramRecord }>(
      "PATCH",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/programs/${encodeURIComponent(programId)}`,
      { body: input },
    );
  }

  uploadMedia(
    businessId: string,
    input: { kind: "logo" | "strip"; dataUri: string },
  ) {
    return this.request<{ id: string; url: string; mimeType: string; bytes: number }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/media`,
      { body: input },
    );
  }

  getStandeeUrl(businessId: string, programId: string): string {
    return `${this.baseUrl}/api/v1/merchants/${encodeURIComponent(businessId)}/programs/${encodeURIComponent(programId)}/standee`;
  }

  publishProgram(businessId: string, programId: string) {
    return this.request<{ program: ProgramRecord; shareUrl: string }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/programs/${encodeURIComponent(programId)}/publish`,
      { body: {} },
    );
  }

  mintCounterQr(
    businessId: string,
    input: { locationId: string; programId: string; kind: "enroll" | "checkin" },
  ) {
    return this.request<CounterQrResponse>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/counter-qr`,
      { body: input },
    );
  }

  listAuditLogs(businessId: string, limit = 50) {
    return this.request<{ logs: AuditLogEntry[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/audit-logs?limit=${limit}`,
    );
  }

  // ---- 5. Loyalty Counter Transactions ----

  lookupPass(passId: string, businessId: string) {
    return this.request<{ pass: MerchantPassView }>(
      "GET",
      `/api/v1/loyalty/passes/${encodeURIComponent(passId)}?businessId=${encodeURIComponent(businessId)}`,
    );
  }

  issueStamp(
    input: {
      businessId: string;
      membershipId?: string;
      passId?: string;
      locationId: string;
      method?: StampMethod;
      count?: number;
      auditReason?: string;
    },
    idempotencyKey = generateIdempotencyKey(),
  ) {
    return this.request<{ transaction: StampTransactionResult }>(
      "POST",
      "/api/v1/loyalty/stamps",
      { body: input, idempotencyKey },
    );
  }

  redeemReward(
    input: {
      businessId: string;
      membershipId?: string;
      passId?: string;
      locationId: string;
      kind?: "reward" | "birthday" | "milestone";
      auditReason?: string;
    },
    idempotencyKey = generateIdempotencyKey(),
  ) {
    return this.request<{ transaction: StampTransactionResult }>(
      "POST",
      "/api/v1/loyalty/redemptions",
      { body: input, idempotencyKey },
    );
  }

  undoStamp(eventId: string, input: { businessId: string; reason?: string }) {
    return this.request<{
      undo: {
        undoEventId: string;
        reversedEventId: string;
        balance: number;
        rewardsAvailable: number;
        target: number;
      };
    }>(
      "POST",
      `/api/v1/loyalty/stamps/${encodeURIComponent(eventId)}/undo`,
      { body: input },
    );
  }

  listRecentEvents(businessId: string, limit = 15) {
    return this.request<{ events: RecentCounterEvent[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/recent-events?limit=${limit}`,
    );
  }

  voidPass(membershipId: string, input: { businessId: string; reason: string }) {
    return this.request<{ voided: boolean }>(
      "POST",
      `/api/v1/loyalty/passes/${encodeURIComponent(membershipId)}/void`,
      { body: input },
    );
  }

  // ---- 6. Analytics, Customers, Campaigns & Billing ----

  getAnalytics(
    businessId: string,
    range: "7d" | "30d" | "90d" | "all",
    locationId?: string | null,
  ) {
    const params = new URLSearchParams({ range });
    if (locationId) {
      params.set("locationId", locationId);
    }
    return this.request<AnalyticsSummary>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/analytics?${params.toString()}`,
    );
  }

  listCustomers(
    businessId: string,
    query = "",
    filter: "all" | "reward-ready" | "lapsed" | "birthdays" | "opted-in" | "vip" | "new" = "all",
  ) {
    const params = new URLSearchParams({ filter });
    if (query.trim() !== "") {
      params.set("q", query.trim());
    }
    return this.request<{ customers: CustomerListItem[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/customers?${params.toString()}`,
    );
  }

  updateCustomerNotes(
    businessId: string,
    membershipId: string,
    staffNotes: string | null,
  ) {
    return this.request<{ membershipId: string; staffNotes: string | null }>(
      "PATCH",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/customers/${encodeURIComponent(membershipId)}/notes`,
      { body: { staffNotes } },
    );
  }

  sendCampaign(
    businessId: string,
    input: {
      kind?: "winback" | "birthday" | "broadcast";
      segment?: "all" | "lapsed" | "reward-ready" | "birthdays" | "vip" | "new";
      channel?: "both" | "wallet" | "email";
      membershipIds?: string[];
      message: string;
    },
  ) {
    return this.request<{
      campaignId: string;
      kind: string;
      queued: number;
      skippedOptOut: number;
      skippedRateLimit: number;
      skippedNoChannel: number;
    }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/campaigns/send`,
      { body: input },
    );
  }

  getCustomerDetail(businessId: string, membershipId: string) {
    return this.request<CustomerDetailResponse>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/customers/${encodeURIComponent(membershipId)}`,
    );
  }

  listCampaigns(businessId: string) {
    return this.request<{ campaigns: CampaignRecord[] }>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/campaigns`,
    );
  }

  sendWinbackCampaign(
    businessId: string,
    input: { membershipIds?: string[]; message: string },
  ) {
    return this.request<{
      campaignId: string;
      queued: number;
      skippedOptOut: number;
      skippedRateLimit: number;
      skippedNoChannel: number;
    }>(
      "POST",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/campaigns/winback`,
      { body: input },
    );
  }

  getBilling(businessId: string) {
    return this.request<BillingSummary>(
      "GET",
      `/api/v1/merchants/${encodeURIComponent(businessId)}/billing`,
    );
  }
}

export function createApiClient(
  options: CreateApiClientOptions = {},
): StampiesApiClient {
  return new StampiesApiClient(options);
}

export const apiClient = createApiClient();

export async function loadApiOriginOverride(): Promise<string | null> {
  const storage = getOriginStorage();
  if (!storage) return null;
  try {
    const saved = await storage.getItem(API_ORIGIN_OVERRIDE_KEY);
    const normalized = normalizeOriginOverride(saved);
    if (normalized) {
      apiClient.setBaseUrl(normalized);
      return normalized;
    }
  } catch {
    // Ignore corrupt or inaccessible storage.
  }
  return null;
}

export async function saveApiOriginOverride(
  origin: string | null,
): Promise<string> {
  const normalized = normalizeOriginOverride(origin);
  const storage = getOriginStorage();
  if (storage) {
    if (normalized) {
      await storage.setItem(API_ORIGIN_OVERRIDE_KEY, normalized);
    } else {
      await storage.removeItem(API_ORIGIN_OVERRIDE_KEY);
    }
  }
  return apiClient.setBaseUrl(normalized);
}
