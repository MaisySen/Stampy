/**
 * Shared Stampies API types and WCAG PassKit contrast helpers.
 * Imported by mobile app screens, API client, and pass builders.
 */

export type StaffRole = "owner" | "admin" | "manager" | "staff" | "viewer";
export type StampMethod = "QR" | "Staff" | "NFC";
export type PassState = "active" | "reward-earned" | "redeemed" | "expired";
export type BillingStatus = "trial" | "active" | "past_due" | "cancelled";

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface MerchantSummary {
  id: string;
  businessId: string;
  name: string;
  category: string;
  role: StaffRole;
  status: "active" | "suspended";
  billingStatus: BillingStatus;
  trialEndsAt: string | null;
  locationQuota: number;
}

export interface LocationRecord {
  id: string;
  businessId: string;
  code: string;
  name: string;
  address: string;
  openingHours?: string | null;
  lat: number | null;
  lng: number | null;
  timeZone: string;
  active: boolean;
}

export type StampIconKey =
  | "coffee"
  | "star"
  | "heart"
  | "croissant"
  | "scissors"
  | "dumbbell"
  | "burger"
  | "cocktail"
  | "paw"
  | "sparkle";

export interface ProgramRecord {
  id: string;
  businessId: string;
  publicCode: string;
  businessName: string;
  rewardText: string;
  target: number;
  dailyLimit: number;
  cooldownSeconds: number;
  timeZone: string;
  brandColor: string;
  foregroundColor: string;
  coverStyle: string;
  stampIcon?: StampIconKey;
  welcomeStamps?: number;
  milestoneAt?: number | null;
  milestoneReward?: string | null;
  referralEnabled?: boolean;
  referralBonusStamps?: number;
  doubleStampDays?: number[];
  doubleStampStartHour?: number | null;
  doubleStampEndHour?: number | null;
  termsText?: string | null;
  autoWelcomeEnabled?: boolean;
  autoBirthdayEnabled?: boolean;
  autoWinbackEnabled?: boolean;
  autoExpiryWarnEnabled?: boolean;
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
  status: "draft" | "active" | "published" | "paused";
  publishedAt: string | null;
  shareUrl: string;
}

export interface MerchantPassView {
  membershipId: string;
  passId: string;
  memberCode?: string | null;
  businessId: string;
  programId: string;
  programReward: string;
  customerName: string | null;
  stamps: number;
  target: number;
  rewardsAvailable?: number;
  state: PassState;
  totalVisits: number;
  lastVisitAt: string | null;
  expiryIso: string | null;
  expiresAt?: string | null;
  birthdayToday: boolean;
  birthdayMonth: number | null;
  birthdayDay: number | null;
  marketingOptIn: boolean;
  walletConnected: boolean;
  staffNotes?: string | null;
  isTest?: boolean;
  referralUrl?: string | null;
}

export interface StampTransactionResult {
  eventId: string;
  duplicate: boolean;
  balance: number;
  target: number;
  effectiveCount?: number;
  earnedRewards?: number;
  rewardsAvailable?: number;
  doubleStampApplied?: boolean;
  referralAwarded?: boolean;
  rewardAvailable: boolean;
  state: PassState;
  walletQueued: boolean;
}

export interface RecentCounterEvent {
  id: string;
  kind: "stamp" | "redeem" | "undo" | "bonus" | "milestone" | "referral";
  delta: number;
  method: StampMethod;
  membershipId: string;
  passId: string;
  memberCode: string | null;
  customerName: string;
  previousBalance: number;
  nextBalance: number;
  locationName: string | null;
  staffName: string;
  isReversed: boolean;
  canUndo: boolean;
  createdAt: string;
}

export interface AnalyticsSummary {
  range: "7d" | "30d" | "90d" | "all";
  stampsGiven: number;
  activePasses: number;
  uniqueVisitors: number;
  repeatRate: number;
  redemptionCount: number;
  redemptionRate: number;
  split: Record<StampMethod, number>;
  peakHours?: Array<{ hour: number; stamps: number }>;
  staffLeaderboard?: Array<{
    staffId: string | null;
    staffName: string;
    stamps: number;
    redemptions: number;
  }>;
  series: Array<{ label: string; date: string; stamps: number }>;
  recent: Array<{
    id: string;
    customerName: string;
    passId: string;
    memberCode?: string | null;
    membershipId: string;
    method: StampMethod;
    kind: "stamp" | "redeem" | "undo" | "bonus" | "milestone" | "referral";
    delta?: number;
    createdAt: string;
    staffName: string;
  }>;
}

export interface TeamMemberRecord {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  status: "active" | "invited" | "suspended" | "revoked";
  hasPin: boolean;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actorName: string;
  actorRole: string;
  locationName: string | null;
  reason: string | null;
  createdAt: string;
}

export interface BillingSummary {
  plan: BillingStatus;
  trialEndsAt: string | null;
  locationQuota: number;
  locationsUsed: number;
  monthlyAudExGst: number;
  stripeConfigured: boolean;
}

export interface CampaignRecord {
  id: string;
  kind: "winback" | "birthday";
  message: string;
  queued: number;
  skippedOptOut: number;
  skippedRateLimit: number;
  skippedNoChannel: number;
  createdAt: string;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return 1;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

/**
 * Returns WCAG AA (>= 4.5:1) accessible ink color (#17171E or #FFFFFF)
 * for any 6-digit hex pass background color.
 */
export function accessiblePassInkColor(bgHex: string): "#17171E" | "#FFFFFF" {
  const darkInk = "#17171E";
  const lightInk = "#FFFFFF";
  return contrastRatio(bgHex, darkInk) >= contrastRatio(bgHex, lightInk)
    ? darkInk
    : lightInk;
}
