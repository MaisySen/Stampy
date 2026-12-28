// Unified Stampies Production Platform Server (Milestones M2 + M3).
// Implements docs/API_CONTRACT.md, mounts Apple/Google Wallet + PassKit /v1/*,
// mounts Web Surfaces router, and enforces least-privilege & atomic Postgres invariants.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { derivePassState } from '../../src/lib/pass.ts';
import { generateQrMatrix } from '../../src/lib/qr.ts';
import { createWebRouter } from '../../web/router.mjs';
import { buildSecurityHeaders, escapeAttr, escapeHtml } from '../../web/layout.mjs';
import {
  renderCardPage,
  renderEnrollPage,
  renderPortalNotFoundPage,
  renderPreferencesPage,
} from '../../web/pages/portal.mjs';
import { accessiblePassColors } from '../wallet/pass-assets.mjs';
import {
  createStampiesOidcIssuer,
  hashPassword,
  hashPin,
  hashToken,
  PIN_LOCKOUT_SECONDS,
  PIN_MAX_ATTEMPTS,
  validatePinFormat,
  verifyPassword,
  verifyPin,
} from '../auth/oidc-issuer.mjs';
import { createWalletService } from '../wallet/service.mjs';
import { openPostgresIssueGrants } from '../wallet/postgres/issue-grants.mjs';
import { openPostgresAppleUpdates } from '../wallet/postgres/apple-registrations.mjs';
import { openPostgresStampLedger } from '../wallet/postgres/stamp-ledger.mjs';
import { cleanupDeadAppleWakes } from '../wallet/postgres/apple-wake-cleanup.mjs';
import { createWalletOutboxWorker } from '../wallet/outbox-worker.mjs';
import { passwordResetEmail, staffInviteEmail } from './email.mjs';
import {
  calculateSubscriptionPricing,
  createStripeCheckoutSession,
  createStripePortalSession,
  verifyStripeWebhookSignature,
} from './billing.mjs';

const MAX_BODY_BYTES = 131072;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUSINESS_ID_RE = /^[A-Za-z0-9_-]{1,60}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COUNTER_QR_TTL_MS = 10 * 60 * 1000;

const JSON_HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
});

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function errorResponse(status, code, message, details) {
  const error = details !== undefined ? { code, message, details } : { code, message };
  return jsonResponse({ error }, status);
}

function slugify(value) {
  const base = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'merchant';
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function localDayString(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function isValidTimeZone(zone) {
  if (typeof zone !== 'string' || zone.length < 1 || zone.length > 100) return false;
  try {
    localDayString(new Date(), zone);
    return true;
  } catch {
    return false;
  }
}

async function readRawBody(request, maxBytes = MAX_BODY_BYTES) {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) {
    throw Object.assign(new Error('Payload too large.'), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length > maxBytes) {
    throw Object.assign(new Error('Payload too large.'), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  return buf.toString('utf8');
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const text = await readRawBody(request, maxBytes);
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON body must be an object.');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('Invalid JSON body.'), { status: 400, code: 'INVALID_JSON' });
  }
}

function formatUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function formatMerchantSummary(row) {
  const plan = row.plan ?? 'trial';
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    status: row.status,
    role: row.role ?? undefined,
    category: row.category ?? 'cafe',
    logoUrl: row.logo_url ?? null,
    plan,
    billingStatus: plan,
    locationQuota: Number(row.location_quota ?? 1),
    trialEndsAt: row.trial_ends_at ? new Date(row.trial_ends_at).toISOString() : null,
  };
}

function formatLocation(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address ?? '',
    openingHours: row.opening_hours ?? null,
    lat: row.latitude ?? null,
    lng: row.longitude ?? null,
    timeZone: row.time_zone ?? 'Australia/Sydney',
    active: row.active ?? row.status === 'active',
    status: row.status,
  };
}

function renderQrSvg(value, label = 'Pass QR code') {
  try {
    const matrix = generateQrMatrix(String(value || 'stampies'));
    const quiet = 4;
    const total = matrix.size + quiet * 2;
    let d = '';
    for (let y = 0; y < matrix.size; y += 1) {
      const row = matrix.cells[y];
      for (let x = 0; x < matrix.size; x += 1) {
        if (row[x]) {
          d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg viewBox="0 0 ${total} ${total}" width="100%" height="100%" role="img" aria-label="${escapeAttr(label)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#FFFFFF"/><path d="${d}" fill="#141413"/></svg>`;
  } catch {
    return '';
  }
}

function formatProgram(row, origin, businessName = null, businessId = null) {
  const brandColor = HEX_COLOR_RE.test(row.brand_color || '') ? row.brand_color : '#154734';
  const fg = accessiblePassColors(brandColor).foregroundHex;
  const resolvedBizName = businessName ?? row.business_name ?? '';
  const resolvedBizId = businessId ?? row.business_id ?? '';
  const expiryPolicy = row.expiry_policy || (row.expiry_iso ? 'fixed_date' : 'none');
  return {
    id: row.id,
    businessId: resolvedBizId,
    businessName: resolvedBizName,
    publicCode: row.public_code,
    rewardText: row.reward_text,
    target: Number(row.target),
    dailyLimit: Number(row.daily_limit),
    cooldownSeconds: Number(row.cooldown_seconds),
    timeZone: row.time_zone,
    status: row.status,
    brandColor,
    foregroundColor: fg,
    coverStyle: row.cover_style ?? 'classic',
    photoUrl: row.photo_url ?? null,
    logoUrl: row.logo_url ?? null,
    menuUrl: row.menu_url ?? null,
    wifiSsid: row.wifi_ssid ?? null,
    wifiPassword: row.wifi_password ?? null,
    feedbackUrl: row.feedback_url ?? null,
    customLinkLabel: row.custom_link_label ?? null,
    customLinkUrl: row.custom_link_url ?? null,
    externalLabel: row.custom_link_label ?? null,
    externalUrl: row.custom_link_url ?? null,
    geofenceEnabled: Boolean(row.geofence_enabled),
    geofenceMessage: row.geofence_message ?? null,
    nearbyEnabled: Boolean(row.geofence_enabled),
    nearbyText: row.geofence_message ?? null,
    birthdayEnabled: Boolean(row.birthday_enabled),
    birthdayReward: row.birthday_reward ?? null,
    birthdayRewardText: row.birthday_reward ?? null,
    winbackEnabled: Boolean(row.winback_enabled),
    winbackDays: Number(row.winback_days ?? 30),
    expiryPolicy,
    expiryDays: row.expiry_days !== undefined && row.expiry_days !== null ? Number(row.expiry_days) : null,
    expiryDate: row.expiry_iso ?? null,
    expiryIso: row.expiry_iso ?? null,
    stampIcon: row.stamp_icon || 'coffee',
    welcomeStamps: Number(row.welcome_stamps ?? 0),
    milestoneAt: row.milestone_at !== undefined && row.milestone_at !== null ? Number(row.milestone_at) : null,
    milestoneReward: row.milestone_reward ?? null,
    referralEnabled: Boolean(row.referral_enabled),
    referralBonusStamps: Number(row.referral_bonus_stamps ?? 1),
    doubleStampDays: Array.isArray(row.double_stamp_days) ? row.double_stamp_days.map(Number) : [],
    doubleStampStartHour: row.double_stamp_start_hour !== undefined && row.double_stamp_start_hour !== null ? Number(row.double_stamp_start_hour) : null,
    doubleStampEndHour: row.double_stamp_end_hour !== undefined && row.double_stamp_end_hour !== null ? Number(row.double_stamp_end_hour) : null,
    termsText: row.terms_text ?? null,
    autoWelcomeEnabled: row.auto_welcome_enabled !== false,
    autoBirthdayEnabled: Boolean(row.auto_birthday_enabled),
    autoWinbackEnabled: Boolean(row.auto_winback_enabled),
    autoExpiryWarnEnabled: row.auto_expiry_warn_enabled !== false,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    shareUrl: `${origin}/p/${row.public_code}`,
  };
}

function isDoubleStampActive(program, nowDate) {
  const days = Array.isArray(program.double_stamp_days) ? program.double_stamp_days.map(Number) : [];
  if (days.length === 0) return false;
  const tz = program.time_zone || 'Australia/Sydney';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hour12: false })
      .formatToParts(nowDate)
      .map((p) => [p.type, p.value]),
  );
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dow = dowMap[parts.weekday];
  const hour = Number(parts.hour) % 24;
  if (!days.includes(dow)) return false;
  const startH = program.double_stamp_start_hour !== null && program.double_stamp_start_hour !== undefined ? Number(program.double_stamp_start_hour) : 0;
  const endH = program.double_stamp_end_hour !== null && program.double_stamp_end_hour !== undefined ? Number(program.double_stamp_end_hour) : 24;
  return hour >= startH && hour < endH;
}

function computeMemberExpiryIso(program, nowDate) {
  const policy = program.expiry_policy || (program.expiry_iso ? 'fixed_date' : 'none');
  if (policy === 'rolling_days' && Number.isInteger(Number(program.expiry_days)) && Number(program.expiry_days) >= 1) {
    const exp = new Date(nowDate.getTime() + Number(program.expiry_days) * 24 * 60 * 60 * 1000);
    return exp.toISOString();
  }
  if (policy === 'fixed_date' && typeof program.expiry_iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(program.expiry_iso)) {
    return `${program.expiry_iso}T23:59:59.000Z`;
  }
  return null;
}

function isBirthdayTodayInZone(month, day, nowDate, timeZone) {
  if (!Number.isInteger(month) || !Number.isInteger(day)) return false;
  const today = localDayString(nowDate, timeZone || 'Australia/Sydney');
  const [, mm, dd] = today.split('-').map(Number);
  return mm === month && dd === day;
}

function formatCustomerCard(row, nowDate, origin = '') {
  const tz = row.time_zone || 'Australia/Sydney';
  const todayIso = localDayString(nowDate, tz);
  const bal = Number(row.balance);
  const tgt = Number(row.target);
  const rewardsAvailable = Number(row.rewards_available ?? 0);
  const rawStatus = row.membership_status ?? row.status ?? 'active';
  const effectiveExpiryIso = row.expires_at
    ? new Date(row.expires_at).toISOString().slice(0, 10)
    : (row.expiry_iso ?? undefined);
  const state = rawStatus === 'blocked'
    ? 'expired'
    : derivePassState({
        stamps: rewardsAvailable > 0 ? tgt : bal,
        target: tgt,
        redeemed: false,
        expiryIso: effectiveExpiryIso,
        todayIso,
      });
  const bMonth = row.birthday_month !== undefined && row.birthday_month !== null ? Number(row.birthday_month) : null;
  const bDay = row.birthday_day !== undefined && row.birthday_day !== null ? Number(row.birthday_day) : null;
  const memberCode = row.member_code ?? String(row.pass_id || '').replace(/^stp_/, '').slice(0, 6).toUpperCase();
  const referralUrl = (row.referral_enabled && row.public_code && origin)
    ? `${origin}/p/${encodeURIComponent(row.public_code)}?ref=${encodeURIComponent(memberCode)}`
    : null;
  return {
    membershipId: row.membership_id ?? row.id,
    passId: row.pass_id,
    memberCode,
    businessId: row.business_id ?? '',
    programId: row.program_id ?? '',
    businessName: row.business_name,
    businessCategory: row.category ?? 'cafe',
    logoUrl: row.program_logo_url ?? row.merchant_logo_url ?? null,
    photoUrl: row.photo_url ?? null,
    stampIcon: row.stamp_icon ?? 'coffee',
    rewardText: row.reward_text,
    programReward: row.reward_text,
    balance: bal,
    stamps: bal,
    target: tgt,
    stampsLeft: Math.max(0, tgt - bal),
    rewardsAvailable,
    rewardAvailable: rawStatus === 'active' && (rewardsAvailable > 0 || bal >= tgt),
    lifetimeStamps: Number(row.lifetime_stamps ?? 0),
    rewardsRedeemed: Number(row.rewards_redeemed ?? 0),
    totalVisits: Number(row.total_visits ?? 0),
    lastVisitAt: row.last_visit_at ? new Date(row.last_visit_at).toISOString() : null,
    state,
    status: rawStatus,
    isTest: Boolean(row.is_test),
    brandColor: row.brand_color ?? '#154734',
    coverStyle: row.cover_style ?? 'classic',
    customerName: row.customer_name ?? null,
    birthdayMonth: bMonth,
    birthdayDay: bDay,
    birthdayToday: isBirthdayTodayInZone(bMonth, bDay, nowDate, tz),
    marketingOptIn: Boolean(row.marketing_opt_in),
    walletConnected: Boolean(row.has_wallet),
    wifiSsid: row.wifi_ssid ?? null,
    wifiPassword: row.wifi_password ?? null,
    menuUrl: row.menu_url ?? null,
    feedbackUrl: row.feedback_url ?? null,
    customLinkLabel: row.custom_link_label ?? null,
    customLinkUrl: row.custom_link_url ?? null,
    referralUrl,
    milestoneAt: row.milestone_at !== undefined && row.milestone_at !== null ? Number(row.milestone_at) : null,
    milestoneReward: row.milestone_reward ?? null,
    lastMessage: row.last_message ?? null,
    expiryIso: effectiveExpiryIso ?? null,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
  };
}

export async function createPlatformServer({
  pool,
  origin,
  oidc = {},
  wallet = {},
  stripe = {},
  adminEmails = [],
  now = () => new Date(),
  clock = () => now().getTime(),
  fetchImpl = globalThis.fetch,
  onPasswordReset = null,
  mailer = null,
  log = () => {},
} = {}) {
  if (typeof pool?.query !== 'function' || typeof pool?.connect !== 'function') {
    throw new Error('Platform server requires a PostgreSQL pool.');
  }
  const adminEmailSet = new Set(
    (Array.isArray(adminEmails) ? adminEmails : [])
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const normalizedOrigin = new URL(origin).origin;
  const issuerUrl = oidc.issuer || `${normalizedOrigin}/`;
  const oidcIssuer = oidc.instance || createStampiesOidcIssuer({
    issuer: issuerUrl,
    audience: oidc.audience || 'stampies-api',
    privateKeyPem: oidc.privateKeyPem,
    keyId: oidc.keyId,
    allowEphemeral: Boolean(oidc.allowEphemeral),
    clock,
  });

  const webRouter = createWebRouter({ origin: normalizedOrigin, apiBase: normalizedOrigin });

  // Build canonical pass record loader for Apple & Google Wallet.
  async function loadPassRecordByPassId(passId) {
    const res = await pool.query(
      `SELECT m.id AS membership_id, m.merchant_id, m.pass_id, m.balance, m.rewards_available,
              m.member_code, m.expires_at, m.last_message, m.source_version,
              m.status AS membership_status, m.card_token,
              p.public_code, p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
              p.stamp_icon, p.logo_url, p.referral_enabled,
              p.menu_url, p.feedback_url, p.custom_link_label, p.custom_link_url,
              p.wifi_ssid, p.wifi_password,
              p.geofence_enabled, p.geofence_message, p.expiry_iso,
              mer.name AS business_name
       FROM stampies_loyalty.memberships AS m
       JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
       JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
       WHERE m.pass_id = $1 AND m.status IN ('active', 'blocked') AND mer.status = 'active'`,
      [passId],
    );
    if (res.rows.length !== 1) return null;
    const row = res.rows[0];
    const locRes = await pool.query(
      `SELECT name, latitude, longitude
       FROM stampies_loyalty.locations
       WHERE merchant_id = $1 AND status = 'active' AND active = true
         AND latitude IS NOT NULL AND longitude IS NOT NULL
       ORDER BY created_at ASC
       LIMIT 10`,
      [row.merchant_id],
    );
    const locations = locRes.rows.map((l) => ({
      latitude: Number(l.latitude),
      longitude: Number(l.longitude),
      relevantText: row.geofence_message || `You are near ${row.business_name} (${l.name}).`,
    }));
    let customLogoPng = null;
    const mediaMatch = typeof row.logo_url === 'string' && /\/api\/v1\/media\/([0-9a-f-]{36})$/i.exec(row.logo_url);
    if (mediaMatch) {
      const mRes = await pool.query(
        "SELECT bytes, content_type FROM stampies_loyalty.media_assets WHERE id = $1 AND content_type = 'image/png'",
        [mediaMatch[1]],
      );
      if (mRes.rows.length === 1 && Buffer.isBuffer(mRes.rows[0].bytes)) {
        customLogoPng = mRes.rows[0].bytes;
      }
    }
    const firstLoc = locations[0];
    const safeTarget = Math.min(12, Math.max(4, Number(row.target)));
    const safeStamps = Math.min(safeTarget, Math.max(0, Number(row.balance)));
    const rewardsAvailable = Number(row.rewards_available ?? 0);
    const isVoided = row.membership_status === 'blocked';
    const effectiveExpiryIso = row.expires_at
      ? new Date(row.expires_at).toISOString().slice(0, 10)
      : (row.expiry_iso || undefined);
    const memberCode = row.member_code || String(row.pass_id || '').replace(/^stp_/, '').slice(0, 6).toUpperCase();
    const record = {
      passId: row.pass_id,
      cardToken: row.card_token || undefined,
      memberCode,
      rewardsAvailable,
      lastMessage: row.last_message || undefined,
      customLogoPng,
      timeZone: row.time_zone || 'Australia/Sydney',
      stamps: safeStamps,
      redeemed: false,
      voided: isVoided,
      program: {
        businessName: String(row.business_name).slice(0, 60),
        reward: String(row.reward_text).slice(0, 160),
        target: safeTarget,
        brandColor: HEX_COLOR_RE.test(row.brand_color || '') ? row.brand_color : '#154734',
        cover: String(row.cover_style || 'classic').slice(0, 64),
        stampIcon: row.stamp_icon || 'coffee',
        barcodeValue: row.pass_id,
        ...(firstLoc ? { latitude: firstLoc.latitude, longitude: firstLoc.longitude } : {}),
        ...(effectiveExpiryIso ? { expiryIso: effectiveExpiryIso } : {}),
      },
      ...(row.geofence_enabled && locations.length > 0 ? { locations } : {}),
      backLinks: {
        menuUrl: row.menu_url || undefined,
        feedbackUrl: row.feedback_url || undefined,
        customLinkLabel: row.custom_link_label || undefined,
        customLinkUrl: row.custom_link_url || undefined,
        wifiSsid: row.wifi_ssid || undefined,
        wifiPassword: row.wifi_password || undefined,
        referralUrl: row.referral_enabled && row.public_code
          ? `${normalizedOrigin}/p/${encodeURIComponent(row.public_code)}?ref=${encodeURIComponent(memberCode)}`
          : undefined,
        preferencesUrl: row.card_token
          ? `${normalizedOrigin}/card/${encodeURIComponent(row.card_token)}/preferences`
          : `${normalizedOrigin}/p/${encodeURIComponent(row.public_code)}`,
      },
      changeMessage: isVoided
        ? 'Pass voided: %@'
        : (rewardsAvailable > 0 || safeStamps >= safeTarget)
          ? 'Reward ready! %@'
          : 'Stamps updated: %@',
    };
    return { version: Number(row.source_version) || 1, record };
  }

  let walletService = wallet.service || null;
  const walletOrigin = wallet.origin || (normalizedOrigin.startsWith('https://') ? normalizedOrigin : 'https://stampies.local');
  if (!walletService && (wallet.apple || wallet.google)) {
    walletService = createWalletService({
      origin: walletOrigin,
      now: clock,
      grantStore: openPostgresIssueGrants({ pool }),
      stampStore: openPostgresStampLedger({ pool }),
      openUpdates: (opts) => openPostgresAppleUpdates({ pool, ...opts }),
      lookupOwnedPass: async ({ ownerId, passId }) => {
        const res = await pool.query(
          'SELECT id FROM stampies_loyalty.memberships WHERE id = $1 AND pass_id = $2 AND status = $3',
          [ownerId, passId, 'active'],
        );
        if (res.rows.length !== 1) return null;
        return loadPassRecordByPassId(passId);
      },
      apple: wallet.apple
        ? {
            rootKey: wallet.apple.rootKey,
            push: wallet.apple.push,
            makeSigner: wallet.apple.makeSigner,
            loadCommittedPass: loadPassRecordByPassId,
          }
        : undefined,
      google: wallet.google,
      googleUpdates: wallet.googleUpdates
        ? { ...wallet.googleUpdates, loadCommittedPass: loadPassRecordByPassId }
        : undefined,
    });
  }

  const appleConfigured = Boolean(wallet.apple || wallet.appleConfigured);
  const googleConfigured = Boolean(wallet.google || wallet.googleConfigured);
  const apnsEnabled = Boolean(wallet.apple?.apnsEnabled || wallet.apple?.push);
  const appleCertSerial = wallet.apple?.certSerial || null;
  const appleCertExpiresAt = wallet.apple?.certExpiresAt || null;
  const stripeSecretKey = stripe.secretKey || '';
  const stripeWebhookSecret = stripe.webhookSecret || '';
  const stripeConfigured = Boolean(stripeSecretKey);

  const outboxWorker = createWalletOutboxWorker({
    pool,
    walletService,
    mailer,
    origin: normalizedOrigin,
    log,
  });

  async function writeAuditLog(client, { merchantId = null, actorUserId = null, actorRole = null, action, targetType = null, targetId = null, details = {} }) {
    await client.query(
      `INSERT INTO stampies_loyalty.audit_logs
       (merchant_id, actor_user_id, actor_role, action, target_type, target_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [merchantId, actorUserId, actorRole, action, targetType, targetId, JSON.stringify(details)],
    );
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
      throw err;
    } finally {
      client.release();
    }
  }

  async function authenticate(request) {
    const auth = request.headers.get('authorization') || '';
    const match = /^Bearer\s+([^\s]+)$/.exec(auth);
    if (!match) return null;
    const claims = await oidcIssuer.verifyAccessToken(match[1]);
    if (!claims || !UUID_RE.test(claims.sub)) return null;
    const userRes = await pool.query(
      `SELECT u.id, u.name, u.email, u.status, u.created_at,
              (pa.user_id IS NOT NULL) AS is_platform_admin
       FROM stampies_identity.users AS u
       LEFT JOIN stampies_identity.platform_admins AS pa ON pa.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active'`,
      [claims.sub],
    );
    if (userRes.rows.length !== 1) return null;
    return {
      user: userRes.rows[0],
      claims,
      isPlatformAdmin: Boolean(userRes.rows[0].is_platform_admin),
    };
  }

  async function requireAuth(request) {
    const ctx = await authenticate(request);
    if (!ctx) {
      throw Object.assign(new Error('Authentication required.'), { status: 401, code: 'UNAUTHORIZED' });
    }
    return ctx;
  }

  async function requirePlatformAdmin(request) {
    const ctx = await requireAuth(request);
    if (!ctx.isPlatformAdmin) {
      throw Object.assign(new Error('Platform admin access required.'), { status: 403, code: 'FORBIDDEN' });
    }
    return ctx;
  }

  async function requireMerchantRole(client, userId, businessId, allowedRoles) {
    if (!BUSINESS_ID_RE.test(businessId || '')) {
      throw Object.assign(new Error('Invalid business ID.'), { status: 400, code: 'INVALID_BUSINESS_ID' });
    }
    const res = await client.query(
      `SELECT m.id, m.business_id, m.name, m.status, mm.role, mm.status AS member_status,
              mp.category, mp.abn, mp.logo_url, mp.website_url, mp.support_email,
              mp.plan, mp.trial_ends_at, mp.location_quota, mp.billing_interval,
              mp.stripe_customer_id, mp.stripe_subscription_id, mp.suspended_reason
       FROM stampies_identity.merchants AS m
       JOIN stampies_identity.merchant_memberships AS mm
         ON mm.merchant_id = m.id AND mm.issuer = $2 AND mm.subject = $3
       LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
       WHERE m.business_id = $1 OR m.id::text = $1`,
      [businessId, oidcIssuer.issuer, userId],
    );
    if (res.rows.length !== 1) {
      throw Object.assign(new Error('Merchant access denied.'), { status: 403, code: 'FORBIDDEN' });
    }
    const row = res.rows[0];
    if (row.status !== 'active' || row.member_status !== 'active') {
      throw Object.assign(new Error('Merchant or staff membership is not active.'), { status: 403, code: 'FORBIDDEN' });
    }
    if (allowedRoles && !allowedRoles.includes(row.role)) {
      throw Object.assign(new Error('Insufficient role for this operation.'), { status: 403, code: 'FORBIDDEN' });
    }
    return row;
  }

  async function loadUserMerchants(userId) {
    const res = await pool.query(
      `SELECT m.id, m.business_id, m.name, m.status, mm.role,
              mp.category, mp.logo_url, mp.plan, mp.trial_ends_at
       FROM stampies_identity.merchant_memberships AS mm
       JOIN stampies_identity.merchants AS m ON m.id = mm.merchant_id
       LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
       WHERE mm.issuer = $1 AND mm.subject = $2 AND mm.status = 'active' AND m.status <> 'closed'
       ORDER BY m.created_at ASC`,
      [oidcIssuer.issuer, userId],
    );
    return res.rows.map(formatMerchantSummary);
  }

  async function issueSessionTokens(client, userRow, isPlatformAdmin = false) {
    const { token: accessToken, expiresIn } = oidcIssuer.signAccessToken({
      sub: userRow.id,
      email: userRow.email,
      name: userRow.name,
      isPlatformAdmin,
    });
    const refresh = oidcIssuer.generateRefreshToken();
    const expiresAt = new Date(clock() + REFRESH_TTL_MS).toISOString();
    await client.query(
      `INSERT INTO stampies_identity.refresh_tokens (token_hash, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [refresh.tokenHash, userRow.id, expiresAt],
    );
    return { accessToken, refreshToken: refresh.token, expiresIn };
  }

  async function mintWalletGrants(membershipId, passId) {
    const out = {};
    if (!walletService) return out;
    if (appleConfigured) {
      const grant = await walletService.mint({ ownerId: membershipId, passId, platform: 'apple' });
      if (grant) out.appleGrant = { token: grant.token, expiresAt: grant.expiresAt };
    }
    if (googleConfigured) {
      const grant = await walletService.mint({ ownerId: membershipId, passId, platform: 'google' });
      if (grant) out.googleGrant = { token: grant.token, expiresAt: grant.expiresAt };
    }
    return out;
  }

  async function handleRequest(request) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;
    const method = request.method.toUpperCase();

    try {
      // --- 1. Health & OIDC Discovery ---
      if (method === 'GET' && pathname === '/health') {
        return jsonResponse({ ok: true, service: 'stampies-api', version: '1.0.0' });
      }
      if (method === 'GET' && pathname === '/ready') {
        try {
          await pool.query('SELECT 1');
          return jsonResponse({
            ok: true,
            db: 'ok',
            appleWallet: appleConfigured,
            googleWallet: googleConfigured,
            email: Boolean(mailer?.configured),
          });
        } catch {
          return errorResponse(503, 'DB_UNAVAILABLE', 'Database readiness check failed.');
        }
      }
      if (method === 'GET' && pathname === '/.well-known/openid-configuration') {
        return jsonResponse(oidcIssuer.openidConfiguration());
      }
      if (method === 'GET' && pathname === '/.well-known/jwks.json') {
        return jsonResponse(oidcIssuer.jwks());
      }

      // --- Wallet & PassKit /v1/* ---
      if (pathname === '/wallet/apple' || pathname === '/wallet/google' || pathname.startsWith('/v1/')) {
        if (!walletService) {
          return errorResponse(503, 'WALLET_NOT_CONFIGURED', 'Wallet service is not configured.');
        }
        const walletUrl = new URL(pathname + url.search, walletOrigin);
        const forwarded = new Request(walletUrl.toString(), {
          method: request.method,
          headers: request.headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer(),
        });
        return walletService.handle(forwarded);
      }

      // --- 2. Authentication & Account ---
      if (method === 'POST' && pathname === '/api/v1/auth/signup') {
        const body = await readJsonBody(request);
        const name = cleanText(body.name, 160);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (!name || !EMAIL_RE.test(email) || password.length < 8 || password.length > 256 || body.acceptedTerms !== true) {
          return errorResponse(400, 'INVALID_SIGNUP', 'Valid name, email, 8+ char password, and acceptedTerms=true are required.');
        }
        const passwordHash = hashPassword(password);
        try {
          const result = await withTransaction(async (client) => {
            const created = await client.query(
              `INSERT INTO stampies_identity.users (name, email, password_hash, accepted_terms_at)
               VALUES ($1, $2, $3, $4)
               RETURNING id, name, email, status, created_at`,
              [name, email, passwordHash, now().toISOString()],
            );
            const userRow = created.rows[0];
            const isAdmin = adminEmailSet.has(email);
            if (isAdmin) {
              await client.query(
                'INSERT INTO stampies_identity.platform_admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',
                [userRow.id],
              );
            }
            const tokens = await issueSessionTokens(client, userRow, isAdmin);
            return { user: formatUser(userRow), ...tokens };
          });
          return jsonResponse(result, 201);
        } catch (err) {
          if (err?.code === '23505') {
            return errorResponse(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
          }
          throw err;
        }
      }

      if (method === 'POST' && pathname === '/api/v1/auth/login') {
        const body = await readJsonBody(request);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (!EMAIL_RE.test(email) || !password) {
          return errorResponse(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
        }
        const res = await pool.query(
          `SELECT u.id, u.name, u.email, u.password_hash, u.status, u.created_at,
                  (pa.user_id IS NOT NULL) AS is_platform_admin
           FROM stampies_identity.users AS u
           LEFT JOIN stampies_identity.platform_admins AS pa ON pa.user_id = u.id
           WHERE lower(u.email) = $1`,
          [email],
        );
        const userRow = res.rows[0];
        if (!userRow || userRow.status !== 'active' || !verifyPassword(password, userRow.password_hash)) {
          return errorResponse(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
        }
        let isPlatformAdmin = Boolean(userRow.is_platform_admin);
        if (!isPlatformAdmin && adminEmailSet.has(email)) {
          await pool.query(
            'INSERT INTO stampies_identity.platform_admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',
            [userRow.id],
          );
          isPlatformAdmin = true;
        }
        const tokens = await withTransaction((client) =>
          issueSessionTokens(client, userRow, isPlatformAdmin),
        );
        const merchants = await loadUserMerchants(userRow.id);
        return jsonResponse({ user: formatUser(userRow), ...tokens, merchants });
      }

      if (method === 'POST' && pathname === '/api/v1/auth/refresh') {
        const body = await readJsonBody(request);
        if (typeof body.refreshToken !== 'string' || body.refreshToken.length < 16) {
          return errorResponse(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token.');
        }
        const oldHash = hashToken(body.refreshToken);
        const result = await withTransaction(async (client) => {
          const found = await client.query(
            `SELECT rt.token_hash, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at,
                    u.id, u.name, u.email, u.status,
                    (pa.user_id IS NOT NULL) AS is_platform_admin
             FROM stampies_identity.refresh_tokens AS rt
             JOIN stampies_identity.users AS u ON u.id = rt.user_id
             LEFT JOIN stampies_identity.platform_admins AS pa ON pa.user_id = u.id
             WHERE rt.token_hash = $1
             FOR UPDATE OF rt`,
            [oldHash],
          );
          const row = found.rows[0];
          if (!row || row.status !== 'active') return null;
          if (row.revoked_at !== null) {
            // Replay detected: revoke the entire token family.
            await client.query(
              'UPDATE stampies_identity.refresh_tokens SET revoked_at = COALESCE(revoked_at, $2) WHERE family_id = $1',
              [row.family_id, now().toISOString()],
            );
            return null;
          }
          if (new Date(row.expires_at).getTime() <= clock()) return null;
          const next = oidcIssuer.generateRefreshToken();
          const nextExpires = new Date(clock() + REFRESH_TTL_MS).toISOString();
          await client.query(
            `INSERT INTO stampies_identity.refresh_tokens (token_hash, user_id, family_id, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [next.tokenHash, row.user_id, row.family_id, nextExpires],
          );
          await client.query(
            `UPDATE stampies_identity.refresh_tokens
             SET revoked_at = $2, replaced_by_hash = $3
             WHERE token_hash = $1`,
            [oldHash, now().toISOString(), next.tokenHash],
          );
          const { token: accessToken, expiresIn } = oidcIssuer.signAccessToken({
            sub: row.id,
            email: row.email,
            name: row.name,
            isPlatformAdmin: Boolean(row.is_platform_admin),
          });
          return { accessToken, refreshToken: next.token, expiresIn };
        });
        if (!result) return errorResponse(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
        return jsonResponse(result);
      }

      if (method === 'POST' && pathname === '/api/v1/auth/logout') {
        const body = await readJsonBody(request);
        if (typeof body.refreshToken === 'string' && body.refreshToken.length >= 16) {
          await pool.query(
            'UPDATE stampies_identity.refresh_tokens SET revoked_at = COALESCE(revoked_at, $2) WHERE token_hash = $1',
            [hashToken(body.refreshToken), now().toISOString()],
          );
        }
        return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
      }

      if (method === 'POST' && pathname === '/api/v1/auth/forgot-password') {
        const body = await readJsonBody(request);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (EMAIL_RE.test(email)) {
          const userRes = await pool.query(
            "SELECT id, email FROM stampies_identity.users WHERE lower(email) = $1 AND status = 'active'",
            [email],
          );
          if (userRes.rows.length === 1) {
            const reset = oidcIssuer.generateResetToken();
            const expiresAt = new Date(clock() + RESET_TTL_MS).toISOString();
            await pool.query(
              'INSERT INTO stampies_identity.password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
              [reset.tokenHash, userRes.rows[0].id, expiresAt],
            );
            if (typeof onPasswordReset === 'function') {
              await onPasswordReset({ email: userRes.rows[0].email, token: reset.token, expiresAt });
            } else if (mailer?.configured) {
              const msg = passwordResetEmail({ origin: normalizedOrigin, token: reset.token, expiresAt });
              const result = await mailer.send({ to: userRes.rows[0].email, ...msg });
              if (!result.sent) log(`Password reset email not sent (${result.reason}).`);
            }
          }
        }
        return jsonResponse({ sent: true });
      }

      if (method === 'POST' && pathname === '/api/v1/auth/reset-password') {
        const body = await readJsonBody(request);
        const token = typeof body.token === 'string' ? body.token : '';
        const password = typeof body.password === 'string' ? body.password : '';
        if (token.length < 16 || password.length < 8 || password.length > 256) {
          return errorResponse(400, 'INVALID_RESET', 'Valid reset token and 8+ char password are required.');
        }
        const ok = await withTransaction(async (client) => {
          const res = await client.query(
            `SELECT token_hash, user_id, expires_at, used_at
             FROM stampies_identity.password_resets
             WHERE token_hash = $1 FOR UPDATE`,
            [hashToken(token)],
          );
          const row = res.rows[0];
          if (!row || row.used_at !== null || new Date(row.expires_at).getTime() <= clock()) return false;
          await client.query(
            'UPDATE stampies_identity.users SET password_hash = $2, updated_at = $3 WHERE id = $1',
            [row.user_id, hashPassword(password), now().toISOString()],
          );
          await client.query(
            'UPDATE stampies_identity.password_resets SET used_at = $2 WHERE token_hash = $1',
            [row.token_hash, now().toISOString()],
          );
          await client.query(
            'UPDATE stampies_identity.refresh_tokens SET revoked_at = COALESCE(revoked_at, $2) WHERE user_id = $1',
            [row.user_id, now().toISOString()],
          );
          return true;
        });
        if (!ok) return errorResponse(400, 'INVALID_RESET_TOKEN', 'Reset token is invalid or expired.');
        return jsonResponse({ reset: true });
      }

      if (method === 'GET' && pathname === '/api/v1/me') {
        const ctx = await requireAuth(request);
        const merchants = await loadUserMerchants(ctx.user.id);
        return jsonResponse({
          user: formatUser(ctx.user),
          merchants,
          isPlatformAdmin: ctx.isPlatformAdmin,
        });
      }

      let match;

      // Accept staff invite
      if (method === 'POST' && (match = /^\/api\/v1\/invites\/([A-Za-z0-9_-]{16,128})\/accept$/.exec(pathname))) {
        const inviteToken = match[1];
        const body = await readJsonBody(request);
        const existingCtx = await authenticate(request);
        const inviteHash = hashToken(inviteToken);

        const result = await withTransaction(async (client) => {
          const invRes = await client.query(
            `SELECT si.*, m.business_id, m.name AS merchant_name, m.status AS merchant_status,
                    mp.category, mp.logo_url, mp.plan, mp.trial_ends_at
             FROM stampies_identity.staff_invites AS si
             JOIN stampies_identity.merchants AS m ON m.id = si.merchant_id
             LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
             WHERE si.token_hash = $1
             FOR UPDATE OF si`,
            [inviteHash],
          );
          const inv = invRes.rows[0];
          if (!inv || inv.accepted_at !== null || new Date(inv.expires_at).getTime() <= clock() || inv.merchant_status !== 'active') {
            throw Object.assign(new Error('Invite is invalid or expired.'), { status: 400, code: 'INVALID_INVITE' });
          }

          let userRow;
          let tokens = null;
          if (existingCtx) {
            userRow = existingCtx.user;
          } else {
            const name = cleanText(body.name || inv.name || 'Staff Member', 160);
            const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : inv.email.toLowerCase();
            const password = typeof body.password === 'string' ? body.password : '';
            if (!name || !EMAIL_RE.test(email) || password.length < 8 || password.length > 256) {
              throw Object.assign(new Error('Name, email, and 8+ char password are required.'), { status: 400, code: 'INVALID_SIGNUP' });
            }
            const existingUser = await client.query(
              'SELECT id, name, email, status, created_at FROM stampies_identity.users WHERE lower(email) = $1',
              [email],
            );
            if (existingUser.rows.length > 0) {
              throw Object.assign(new Error('Account already exists; sign in to accept invite.'), { status: 409, code: 'EMAIL_EXISTS' });
            }
            const created = await client.query(
              `INSERT INTO stampies_identity.users (name, email, password_hash, accepted_terms_at)
               VALUES ($1, $2, $3, $4)
               RETURNING id, name, email, status, created_at`,
              [name, email, hashPassword(password), now().toISOString()],
            );
            userRow = created.rows[0];
            tokens = await issueSessionTokens(client, userRow, false);
          }

          await client.query(
            `INSERT INTO stampies_identity.merchant_memberships (merchant_id, issuer, subject, role, status)
             VALUES ($1, $2, $3, $4, 'active')
             ON CONFLICT (merchant_id, issuer, subject)
             DO UPDATE SET role = EXCLUDED.role, status = 'active', updated_at = now()`,
            [inv.merchant_id, oidcIssuer.issuer, userRow.id, inv.role],
          );

          if (body.pin !== undefined && body.pin !== null && body.pin !== '') {
            if (!validatePinFormat(String(body.pin))) {
              throw Object.assign(new Error('PIN must be 4 to 6 numeric digits.'), { status: 400, code: 'INVALID_PIN_FORMAT' });
            }
            await client.query(
              `INSERT INTO stampies_identity.staff_pins (merchant_id, user_id, pin_hash, failed_attempts, locked_until)
               VALUES ($1, $2, $3, 0, NULL)
               ON CONFLICT (merchant_id, user_id)
               DO UPDATE SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL, updated_at = now()`,
              [inv.merchant_id, userRow.id, hashPin(String(body.pin))],
            );
          }

          await client.query(
            'UPDATE stampies_identity.staff_invites SET accepted_at = $2 WHERE id = $1',
            [inv.id, now().toISOString()],
          );
          await writeAuditLog(client, {
            merchantId: inv.merchant_id,
            actorUserId: userRow.id,
            actorRole: inv.role,
            action: 'team.invite.accepted',
            targetType: 'user',
            targetId: userRow.id,
          });

          return {
            merchant: formatMerchantSummary({
              id: inv.merchant_id,
              business_id: inv.business_id,
              name: inv.merchant_name,
              status: inv.merchant_status,
              role: inv.role,
              category: inv.category,
              logo_url: inv.logo_url,
              plan: inv.plan,
              trial_ends_at: inv.trial_ends_at,
            }),
            ...(tokens ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : {}),
          };
        });
        return jsonResponse(result);
      }

      if (method === 'POST' && pathname === '/api/v1/account/export') {
        const ctx = await requireAuth(request);
        const merchants = await loadUserMerchants(ctx.user.id);
        const merchantIds = merchants.map((m) => m.id);
        let locations = [];
        let programs = [];
        let customers = [];
        let recentEvents = [];
        let campaigns = [];
        let auditLogs = [];
        if (merchantIds.length > 0) {
          const [locRes, progRes, custRes, evRes, campRes, logRes] = await Promise.all([
            pool.query('SELECT * FROM stampies_loyalty.locations WHERE merchant_id = ANY($1::uuid[]) ORDER BY created_at ASC', [merchantIds]),
            pool.query('SELECT * FROM stampies_loyalty.programs WHERE merchant_id = ANY($1::uuid[]) ORDER BY created_at ASC', [merchantIds]),
            pool.query('SELECT id, merchant_id, pass_id, member_code, customer_name, email, birthday_month, birthday_day, marketing_opt_in, balance, rewards_available, lifetime_stamps, rewards_redeemed, total_visits, last_visit_at, status, is_test, staff_notes, created_at FROM stampies_loyalty.memberships WHERE merchant_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 2000', [merchantIds]),
            pool.query('SELECT id, merchant_id, membership_id, location_id, event_type, delta, previous_balance, next_balance, method, audit_reason, created_at FROM stampies_loyalty.events WHERE merchant_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 2000', [merchantIds]),
            pool.query('SELECT id, merchant_id, kind, message, queued_count, skipped_opt_out, skipped_rate_limit, skipped_no_channel, created_at FROM stampies_loyalty.campaigns WHERE merchant_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 200', [merchantIds]),
            pool.query('SELECT id, merchant_id, actor_role, action, target_type, target_id, details, created_at FROM stampies_loyalty.audit_logs WHERE merchant_id = ANY($1::uuid[]) OR actor_user_id = $2 ORDER BY created_at DESC LIMIT 500', [merchantIds, ctx.user.id]),
          ]);
          locations = locRes.rows.map(formatLocation);
          programs = progRes.rows.map((p) => formatProgram(p, normalizedOrigin));
          customers = custRes.rows;
          recentEvents = evRes.rows;
          campaigns = campRes.rows;
          auditLogs = logRes.rows;
        }
        await writeAuditLog(pool, {
          actorUserId: ctx.user.id,
          actorRole: ctx.isPlatformAdmin ? 'platform_admin' : 'user',
          action: 'account.export',
          targetType: 'user',
          targetId: ctx.user.id,
        });
        return jsonResponse({
          exportedAt: now().toISOString(),
          user: formatUser(ctx.user),
          merchants,
          locations,
          programs,
          customers,
          recentEvents,
          campaigns,
          auditLogs,
        });
      }

      if (method === 'DELETE' && pathname === '/api/v1/account') {
        const ctx = await requireAuth(request);
        const body = await readJsonBody(request);
        if (body.confirmText !== 'DELETE' || typeof body.password !== 'string') {
          return errorResponse(400, 'CONFIRMATION_REQUIRED', 'Password and confirmText="DELETE" are required.');
        }
        await withTransaction(async (client) => {
          const userRes = await client.query(
            'SELECT id, password_hash FROM stampies_identity.users WHERE id = $1 AND status = $2 FOR UPDATE',
            [ctx.user.id, 'active'],
          );
          const userRow = userRes.rows[0];
          if (!userRow || !verifyPassword(body.password, userRow.password_hash)) {
            throw Object.assign(new Error('Invalid password.'), { status: 401, code: 'INVALID_CREDENTIALS' });
          }
          if (body.deleteOwnedBusinesses === true) {
            await client.query(
              `UPDATE stampies_identity.merchants
               SET status = 'closed', updated_at = $3
               WHERE id IN (
                 SELECT merchant_id FROM stampies_identity.merchant_memberships
                 WHERE issuer = $1 AND subject = $2 AND role = 'owner' AND status = 'active'
               )`,
              [oidcIssuer.issuer, ctx.user.id, now().toISOString()],
            );
          }
          await client.query(
            "UPDATE stampies_identity.merchant_memberships SET status = 'revoked', updated_at = $3 WHERE issuer = $1 AND subject = $2",
            [oidcIssuer.issuer, ctx.user.id, now().toISOString()],
          );
          await client.query('DELETE FROM stampies_identity.staff_pins WHERE user_id = $1', [ctx.user.id]);
          await client.query(
            'UPDATE stampies_identity.refresh_tokens SET revoked_at = COALESCE(revoked_at, $2) WHERE user_id = $1',
            [ctx.user.id, now().toISOString()],
          );
          await client.query(
            `UPDATE stampies_identity.users
             SET status = 'deleted', name = 'Deleted User', email = $2, updated_at = $3
             WHERE id = $1`,
            [ctx.user.id, `deleted-${ctx.user.id}@deleted.invalid`, now().toISOString()],
          );
          await writeAuditLog(client, {
            actorUserId: ctx.user.id,
            action: 'account.delete',
            targetType: 'user',
            targetId: ctx.user.id,
            details: { deleteOwnedBusinesses: Boolean(body.deleteOwnedBusinesses) },
          });
        });
        return jsonResponse({ deleted: true });
      }

      // --- 3. Public Customer & Wallet (Zero Login Required) ---
      // Direct GET Apple Wallet .pkpass download for iOS Safari & native mobile handoff.
      if (method === 'GET' && (match = /^\/api\/v1\/public\/wallet\/apple\/([A-Za-z0-9_-]{43,100})$/.exec(pathname))) {
        if (!walletService || !appleConfigured) {
          return errorResponse(503, 'WALLET_NOT_CONFIGURED', 'Apple Wallet signing is not configured.');
        }
        const grantToken = match[1];
        const forwarded = new Request(new URL('/wallet/apple', walletOrigin).toString(), {
          method: 'POST',
          headers: { Authorization: `Bearer ${grantToken}` },
        });
        const walletRes = await walletService.handle(forwarded);
        if (!walletRes.ok) {
          return errorResponse(
            walletRes.status === 404 ? 404 : walletRes.status === 401 ? 401 : 503,
            'WALLET_PASS_UNAVAILABLE',
            'Apple Wallet pass link has expired or already been used. Refresh your card to generate a fresh pass.',
          );
        }
        const pkpassBytes = await walletRes.arrayBuffer();
        return new Response(pkpassBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.apple.pkpass',
            'Content-Disposition': 'attachment; filename="stampies.pkpass"',
            'Cache-Control': 'private, no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      // 1-Click Spam Act 2003 Unsubscribe (no login required, supports GET + RFC 8058 POST)
      if ((method === 'GET' || method === 'POST') && (match = /^\/u\/([A-Za-z0-9_-]{16,128})$/.exec(pathname))) {
        const unsubToken = match[1];
        const unsubHash = hashToken(unsubToken);
        const res = await pool.query(
          `UPDATE stampies_loyalty.memberships
           SET marketing_opt_in = false, updated_at = $2
           WHERE unsubscribe_token_hash = $1
           RETURNING id, merchant_id`,
          [unsubHash, now().toISOString()],
        );
        if (res.rows.length === 1) {
          await writeAuditLog(pool, {
            merchantId: res.rows[0].merchant_id,
            action: 'customer.unsubscribe.one_click',
            targetType: 'membership',
            targetId: res.rows[0].id,
          });
        }
        if (method === 'POST') {
          return new Response('Unsubscribed', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Unsubscribed - Stampies</title><style>body{font-family:system-ui,-apple-system,sans-serif;background:#F7F5F0;color:#141413;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.card{background:#fff;border:1px solid #E5E2DA;border-radius:16px;padding:32px;max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 10px}p{color:#57534E;line-height:1.5;margin:0}</style></head><body><div class="card"><h1>You're unsubscribed</h1><p>You will no longer receive promotional messages for this loyalty card. Your digital stamp card and rewards remain active.</p></div></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
        );
      }

      // Real Counter Check-In QR landing (/c/:code)
      if (method === 'GET' && (match = /^\/c\/([A-Za-z0-9_-]{16,64})$/.exec(pathname))) {
        const code = match[1];
        const res = await pool.query(
          `SELECT dc.code, dc.kind, dc.expires_at, p.public_code, m.name AS business_name
           FROM stampies_loyalty.dynamic_counter_codes AS dc
           JOIN stampies_loyalty.programs AS p ON p.id = dc.program_id
           JOIN stampies_identity.merchants AS m ON m.id = dc.merchant_id
           WHERE dc.code = $1 AND dc.expires_at > $2 AND p.status = 'active' AND m.status = 'active'`,
          [code, now().toISOString()],
        );
        if (res.rows.length !== 1) {
          return new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>QR Code Expired - Stampies</title><style>body{font-family:system-ui,sans-serif;background:#F7F5F0;color:#141413;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.card{background:#fff;border:1px solid #E5E2DA;border-radius:16px;padding:32px;max-width:420px;text-align:center}</style></head><body><div class="card"><h1>Counter QR Expired</h1><p>Ask the counter staff to refresh the check-in QR code and scan again.</p></div></body></html>`,
            { status: 410, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
          );
        }
        const row = res.rows[0];
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${normalizedOrigin}/p/${encodeURIComponent(row.public_code)}?checkin=${encodeURIComponent(code)}`,
            'Cache-Control': 'no-store',
          },
        });
      }

      // Durable Merchant Media Serving (GET /api/v1/media/:mediaId)
      if (method === 'GET' && (match = /^\/api\/v1\/media\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const mediaId = match[1];
        const res = await pool.query(
          'SELECT content_type, bytes, sha256 FROM stampies_loyalty.media_assets WHERE id = $1',
          [mediaId],
        );
        if (res.rows.length !== 1) {
          return errorResponse(404, 'MEDIA_NOT_FOUND', 'Media asset not found.');
        }
        const asset = res.rows[0];
        const etag = `"${asset.sha256}"`;
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable' } });
        }
        return new Response(asset.bytes, {
          status: 200,
          headers: {
            'Content-Type': asset.content_type,
            'Cache-Control': 'public, max-age=31536000, immutable',
            ETag: etag,
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      // Durable Merchant Media Upload (POST /api/v1/merchants/:businessId/media)
      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/media$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const body = await readJsonBody(request);
        const kind = body.kind === 'strip' ? 'strip' : body.kind === 'logo' ? 'logo' : null;
        if (!kind || typeof body.dataUrl !== 'string') {
          return errorResponse(400, 'INVALID_MEDIA', 'kind (logo|strip) and base64 dataUrl are required.');
        }
        const dataMatch = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(body.dataUrl.trim());
        if (!dataMatch) {
          return errorResponse(400, 'INVALID_MEDIA_FORMAT', 'Only PNG, JPEG, or WebP base64 data URLs are supported.');
        }
        const contentType = dataMatch[1].toLowerCase();
        const rawBytes = Buffer.from(dataMatch[2].replace(/\s+/g, ''), 'base64');
        if (rawBytes.length < 16 || rawBytes.length > 524288) {
          return errorResponse(400, 'INVALID_MEDIA_SIZE', 'Media file must be between 16 bytes and 512 KB.');
        }
        const sha = createHash('sha256').update(rawBytes).digest('hex');
        const ins = await pool.query(
          `INSERT INTO stampies_loyalty.media_assets (merchant_id, kind, content_type, bytes, sha256)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, created_at`,
          [merchant.id, kind, contentType, rawBytes, sha],
        );
        const id = ins.rows[0].id;
        return jsonResponse({
          id,
          kind,
          contentType,
          bytes: rawBytes.length,
          url: `${normalizedOrigin}/api/v1/media/${id}`,
        }, 201);
      }

      if (method === 'GET' && (match = /^\/api\/v1\/public\/programs\/([A-Za-z0-9_-]{8,64})$/.exec(pathname))) {
        const publicCode = match[1];
        const res = await pool.query(
          `SELECT p.*, m.business_id, m.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
           FROM stampies_loyalty.programs AS p
           JOIN stampies_identity.merchants AS m ON m.id = p.merchant_id
           LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
           WHERE p.public_code = $1 AND p.status = 'active' AND m.status = 'active'`,
          [publicCode],
        );
        if (res.rows.length !== 1) {
          return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found or not published.');
        }
        const row = res.rows[0];
        return jsonResponse({
          program: formatProgram(row, normalizedOrigin, row.business_name, row.business_id),
          business: {
            name: row.business_name,
            category: row.category ?? 'cafe',
            logoUrl: row.logo_url ?? row.merchant_logo_url ?? null,
          },
          wallets: { apple: appleConfigured, google: googleConfigured },
        });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/public\/programs\/([A-Za-z0-9_-]{8,64})\/enroll$/.exec(pathname))) {
        const publicCode = match[1];
        const body = await readJsonBody(request);
        const rawName = body.customerName ?? body.name;
        const customerName = rawName ? cleanText(rawName, 120) : null;
        const email = typeof body.email === 'string' && body.email.trim()
          ? (EMAIL_RE.test(body.email.trim()) ? body.email.trim().toLowerCase() : null)
          : null;
        if (body.email && !email) {
          return errorResponse(400, 'INVALID_EMAIL', 'Invalid email address.');
        }
        const birthdayMonth = body.birthdayMonth !== undefined && body.birthdayMonth !== null ? Number(body.birthdayMonth) : null;
        const birthdayDay = body.birthdayDay !== undefined && body.birthdayDay !== null ? Number(body.birthdayDay) : null;
        if (birthdayMonth !== null && (!Number.isInteger(birthdayMonth) || birthdayMonth < 1 || birthdayMonth > 12)) {
          return errorResponse(400, 'INVALID_BIRTHDAY', 'birthdayMonth must be 1 to 12.');
        }
        if (birthdayDay !== null && (!Number.isInteger(birthdayDay) || birthdayDay < 1 || birthdayDay > 31)) {
          return errorResponse(400, 'INVALID_BIRTHDAY', 'birthdayDay must be 1 to 31.');
        }
        const marketingOptIn = body.marketingOptIn === true;
        const isTest = body.isTest === true;
        const referralCode = typeof body.referralCode === 'string'
          ? body.referralCode.trim().replace(/^#/, '').toUpperCase().slice(0, 16)
          : null;

        const enrolled = await withTransaction(async (client) => {
          const progRes = await client.query(
            `SELECT p.*, m.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
             FROM stampies_loyalty.programs AS p
             JOIN stampies_identity.merchants AS m ON m.id = p.merchant_id
             LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
             WHERE p.public_code = $1 AND p.status = 'active' AND m.status = 'active'`,
            [publicCode],
          );
          if (progRes.rows.length !== 1) {
            throw Object.assign(new Error('Program not found or not published.'), { status: 404, code: 'PROGRAM_NOT_FOUND' });
          }
          const prog = progRes.rows[0];
          const at = now();
          const passId = 'stp_' + randomUUID().replaceAll('-', '');
          const passToken = randomBytes(32).toString('base64url');
          const tokenHash = hashToken(passToken);
          const unsubToken = randomBytes(24).toString('base64url');
          const unsubHash = hashToken(unsubToken);
          const memberCode = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
          const welcomeStamps = Math.max(0, Math.min(Number(prog.target) - 1, Number(prog.welcome_stamps ?? 0)));
          const expiresAt = computeMemberExpiryIso(prog, at);

          let referredById = null;
          if (prog.referral_enabled && referralCode && !isTest) {
            const refRes = await client.query(
              `SELECT id FROM stampies_loyalty.memberships
               WHERE merchant_id = $1 AND member_code = $2 AND status = 'active' AND is_test = false
               LIMIT 1`,
              [prog.merchant_id, referralCode],
            );
            if (refRes.rows.length === 1) {
              referredById = refRes.rows[0].id;
            }
          }

          const memRes = await client.query(
            `INSERT INTO stampies_loyalty.memberships
             (merchant_id, program_id, pass_id, member_code, balance, lifetime_stamps, is_test, expires_at,
              referred_by_membership_id, customer_name, birthday_month, birthday_day, email, marketing_opt_in,
              preference_token_hash, unsubscribe_token_hash, card_token, source_version)
             VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 1)
             RETURNING *`,
            [
              prog.merchant_id, prog.id, passId, memberCode, welcomeStamps, isTest, expiresAt,
              referredById, customerName, birthdayMonth, birthdayDay, email, marketingOptIn,
              tokenHash, unsubHash, passToken,
            ],
          );
          const mem = memRes.rows[0];
          await client.query(
            `INSERT INTO stampies_loyalty.wallet_projection_outbox
             (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
             VALUES ($1, $2, $3, 1, 'enroll', 'Welcome to Stampies! %@')`,
            [prog.merchant_id, mem.id, passId],
          );
          return { mem, prog, passId, passToken };
        });

        const grants = await mintWalletGrants(enrolled.mem.id, enrolled.passId);
        const card = formatCustomerCard({
          ...enrolled.prog,
          ...enrolled.mem,
          membership_id: enrolled.mem.id,
          membership_status: enrolled.mem.status,
          program_logo_url: enrolled.prog.logo_url,
          merchant_logo_url: enrolled.prog.merchant_logo_url,
        }, now(), normalizedOrigin);
        return jsonResponse({
          passId: enrolled.passId,
          passToken: enrolled.passToken,
          memberCode: enrolled.mem.member_code,
          cardUrl: `${normalizedOrigin}/card/${enrolled.passToken}`,
          ...grants,
          card,
        }, 201);
      }

      if (method === 'GET' && (match = /^\/api\/v1\/public\/cards\/([A-Za-z0-9_-]{16,128})$/.exec(pathname))) {
        const passToken = match[1];
        const res = await pool.query(
          `SELECT m.*, m.id AS membership_id, m.status AS membership_status,
                  p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
                  p.logo_url AS program_logo_url, p.menu_url, p.feedback_url,
                  p.custom_link_label, p.custom_link_url, p.wifi_ssid, p.wifi_password, p.expiry_iso,
                  mer.business_id, mer.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url,
                  EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
           LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = mer.id
           WHERE m.preference_token_hash = $1 AND m.status = 'active'`,
          [hashToken(passToken)],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'CARD_NOT_FOUND', 'Card not found.');
        const row = res.rows[0];
        const grants = await mintWalletGrants(row.membership_id, row.pass_id);
        return jsonResponse({ card: formatCustomerCard(row, now()), ...grants });
      }

      if ((match = /^\/api\/v1\/public\/cards\/([A-Za-z0-9_-]{16,128})\/preferences$/.exec(pathname))) {
        const passToken = match[1];
        const tokenHash = hashToken(passToken);
        if (method === 'GET') {
          const res = await pool.query(
            `SELECT m.customer_name, m.birthday_month, m.birthday_day, m.email, m.marketing_opt_in,
                    mer.name AS business_name
             FROM stampies_loyalty.memberships AS m
             JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
             WHERE m.preference_token_hash = $1 AND m.status = 'active'`,
            [tokenHash],
          );
          if (res.rows.length !== 1) return errorResponse(404, 'CARD_NOT_FOUND', 'Card not found.');
          const r = res.rows[0];
          return jsonResponse({
            customerName: r.customer_name ?? null,
            birthdayMonth: r.birthday_month ?? null,
            birthdayDay: r.birthday_day ?? null,
            email: r.email ?? null,
            marketingOptIn: Boolean(r.marketing_opt_in),
            businessName: r.business_name,
          });
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(request);
          const res = await pool.query(
            `SELECT id, customer_name, birthday_month, birthday_day, marketing_opt_in
             FROM stampies_loyalty.memberships
             WHERE preference_token_hash = $1 AND status = 'active'`,
            [tokenHash],
          );
          if (res.rows.length !== 1) return errorResponse(404, 'CARD_NOT_FOUND', 'Card not found.');
          const current = res.rows[0];
          const nextName = body.customerName !== undefined ? cleanText(body.customerName, 120) : current.customer_name;
          const nextMonth = body.birthdayMonth !== undefined ? (body.birthdayMonth === null ? null : Number(body.birthdayMonth)) : current.birthday_month;
          const nextDay = body.birthdayDay !== undefined ? (body.birthdayDay === null ? null : Number(body.birthdayDay)) : current.birthday_day;
          const nextOptIn = typeof body.marketingOptIn === 'boolean' ? body.marketingOptIn : Boolean(current.marketing_opt_in);
          await pool.query(
            `UPDATE stampies_loyalty.memberships
             SET customer_name = $2, birthday_month = $3, birthday_day = $4, marketing_opt_in = $5, updated_at = $6
             WHERE id = $1`,
            [current.id, nextName, nextMonth, nextDay, nextOptIn, now().toISOString()],
          );
          return jsonResponse({ updated: true, marketingOptIn: nextOptIn });
        }
        if (method === 'DELETE') {
          const res = await pool.query(
            `UPDATE stampies_loyalty.memberships
             SET customer_name = NULL, birthday_month = NULL, birthday_day = NULL,
                 email = NULL, marketing_opt_in = false, updated_at = $2
             WHERE preference_token_hash = $1 AND status = 'active'
             RETURNING id, merchant_id`,
            [tokenHash, now().toISOString()],
          );
          if (res.rows.length !== 1) return errorResponse(404, 'CARD_NOT_FOUND', 'Card not found.');
          await writeAuditLog(pool, {
            merchantId: res.rows[0].merchant_id,
            action: 'customer.preferences.delete',
            targetType: 'membership',
            targetId: res.rows[0].id,
          });
          return jsonResponse({ deleted: true });
        }
      }

      // --- 4. Merchant Onboarding, Locations, Team & Programs ---
      if (method === 'POST' && pathname === '/api/v1/merchants') {
        const ctx = await requireAuth(request);
        const body = await readJsonBody(request);
        const name = cleanText(body.name, 160);
        const category = cleanText(body.category || 'cafe', 80);
        const abn = body.abn ? cleanText(body.abn, 32) : null;
        const loc = body.location || {};
        const prog = body.program || {};
        const locName = cleanText(loc.name, 160);
        const locAddress = cleanText(loc.address || '', 240) || '';
        const timeZone = loc.timeZone || 'Australia/Sydney';
        const rewardText = cleanText(prog.rewardText, 200);
        const target = Number(prog.target);
        const dailyLimit = prog.dailyLimit !== undefined ? Number(prog.dailyLimit) : 1;
        const cooldownSeconds = prog.cooldownSeconds !== undefined ? Number(prog.cooldownSeconds) : 60;
        const brandColor = prog.brandColor && HEX_COLOR_RE.test(prog.brandColor) ? prog.brandColor : '#1F2937';
        const coverStyle = cleanText(prog.coverStyle || 'classic', 64) || 'classic';

        if (!name || !category || !locName || !isValidTimeZone(timeZone) || !rewardText ||
            !Number.isInteger(target) || target < 1 || target > 100 ||
            !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20 ||
            !Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 86400) {
          return errorResponse(400, 'INVALID_ONBOARDING', 'Invalid merchant, location, or program fields.');
        }

        const businessId = `${slugify(name)}-${randomBytes(3).toString('hex')}`;
        const locationCode = `${slugify(locName)}-${randomBytes(2).toString('hex')}`;
        const publicCode = randomBytes(24).toString('base64url');

        const created = await withTransaction(async (client) => {
          const mRes = await client.query(
            `INSERT INTO stampies_identity.merchants (business_id, name, status)
             VALUES ($1, $2, 'active') RETURNING *`,
            [businessId, name],
          );
          const merchant = mRes.rows[0];
          const trialEnds = new Date(clock() + 30 * 24 * 60 * 60 * 1000).toISOString();
          const mpRes = await client.query(
            `INSERT INTO stampies_identity.merchant_profiles (merchant_id, category, abn, plan, trial_ends_at, location_quota)
             VALUES ($1, $2, $3, 'trial', $4, 1) RETURNING *`,
            [merchant.id, category, abn, trialEnds],
          );
          await client.query(
            `INSERT INTO stampies_identity.merchant_memberships (merchant_id, issuer, subject, role, status)
             VALUES ($1, $2, $3, 'owner', 'active')`,
            [merchant.id, oidcIssuer.issuer, ctx.user.id],
          );
          const lRes = await client.query(
            `INSERT INTO stampies_loyalty.locations (merchant_id, code, name, address, latitude, longitude, time_zone, active, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true, 'active') RETURNING *`,
            [merchant.id, locationCode, locName, locAddress, Number.isFinite(loc.lat) ? loc.lat : null, Number.isFinite(loc.lng) ? loc.lng : null, timeZone],
          );
          const pRes = await client.query(
            `INSERT INTO stampies_loyalty.programs
             (merchant_id, public_code, reward_text, target, daily_limit, cooldown_seconds, time_zone, status, brand_color, cover_style)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9) RETURNING *`,
            [merchant.id, publicCode, rewardText, target, dailyLimit, cooldownSeconds, timeZone, brandColor, coverStyle],
          );
          await writeAuditLog(client, {
            merchantId: merchant.id,
            actorUserId: ctx.user.id,
            actorRole: 'owner',
            action: 'merchant.created',
            targetType: 'merchant',
            targetId: merchant.id,
          });
          return {
            merchant: formatMerchantSummary({ ...merchant, ...mpRes.rows[0], role: 'owner' }),
            location: formatLocation(lRes.rows[0]),
            program: formatProgram(pRes.rows[0], normalizedOrigin, merchant.name, merchant.business_id),
          };
        });
        return jsonResponse(created, 201);
      }

      // Merchant detail & update
      if ((match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        if (method === 'GET') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
          const [locs, progs] = await Promise.all([
            pool.query('SELECT * FROM stampies_loyalty.locations WHERE merchant_id = $1 ORDER BY created_at ASC', [merchant.id]),
            pool.query('SELECT * FROM stampies_loyalty.programs WHERE merchant_id = $1 ORDER BY created_at ASC', [merchant.id]),
          ]);
          return jsonResponse({
            merchant: {
              ...formatMerchantSummary(merchant),
              abn: merchant.abn ?? null,
              websiteUrl: merchant.website_url ?? null,
              supportEmail: merchant.support_email ?? null,
              locationQuota: Number(merchant.location_quota ?? 1),
            },
            locations: locs.rows.map(formatLocation),
            programs: progs.rows.map((p) => formatProgram(p, normalizedOrigin, merchant.name, merchant.business_id)),
          });
        }
        if (method === 'PATCH') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
          const body = await readJsonBody(request);
          const nextName = body.name ? cleanText(body.name, 160) : merchant.name;
          if (!nextName) return errorResponse(400, 'INVALID_NAME', 'Business name is invalid.');
          await withTransaction(async (client) => {
            await client.query(
              'UPDATE stampies_identity.merchants SET name = $2, updated_at = $3 WHERE id = $1',
              [merchant.id, nextName, now().toISOString()],
            );
            await client.query(
              `UPDATE stampies_identity.merchant_profiles
               SET category = COALESCE($2, category),
                   abn = COALESCE($3, abn),
                   logo_url = COALESCE($4, logo_url),
                   website_url = COALESCE($5, website_url),
                   support_email = COALESCE($6, support_email),
                   updated_at = $7
               WHERE merchant_id = $1`,
              [
                merchant.id,
                body.category ? cleanText(body.category, 80) : null,
                body.abn !== undefined ? cleanText(body.abn, 32) : null,
                body.logoUrl !== undefined ? body.logoUrl : null,
                body.websiteUrl !== undefined ? body.websiteUrl : null,
                body.supportEmail !== undefined ? body.supportEmail : null,
                now().toISOString(),
              ],
            );
            await writeAuditLog(client, {
              merchantId: merchant.id,
              actorUserId: ctx.user.id,
              actorRole: merchant.role,
              action: 'merchant.updated',
              targetType: 'merchant',
              targetId: merchant.id,
            });
          });
          const refreshed = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
          return jsonResponse({ merchant: formatMerchantSummary(refreshed) });
        }
      }

      // Locations CRUD
      if ((match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/locations$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        if (method === 'GET') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
          const locs = await pool.query('SELECT * FROM stampies_loyalty.locations WHERE merchant_id = $1 ORDER BY created_at ASC', [merchant.id]);
          return jsonResponse({ locations: locs.rows.map(formatLocation) });
        }
        if (method === 'POST') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
          const body = await readJsonBody(request);
          const name = cleanText(body.name, 160);
          const address = cleanText(body.address || '', 240) || '';
          const openingHours = body.openingHours ? cleanText(body.openingHours, 240) : null;
          const timeZone = body.timeZone || 'Australia/Sydney';
          if (!name || !isValidTimeZone(timeZone)) {
            return errorResponse(400, 'INVALID_LOCATION', 'Valid location name and timezone are required.');
          }
          const quota = Math.max(1, Number(merchant.location_quota || 1));
          const activeRes = await pool.query(
            "SELECT COUNT(*)::int AS total FROM stampies_loyalty.locations WHERE merchant_id = $1 AND status = 'active' AND active = true",
            [merchant.id],
          );
          if (Number(activeRes.rows[0].total) >= quota) {
            return errorResponse(402, 'LOCATION_QUOTA_EXCEEDED', `Your plan allows up to ${quota} active location${quota === 1 ? '' : 's'}. Upgrade your location quota to add more.`);
          }
          const code = `${slugify(name)}-${randomBytes(2).toString('hex')}`;
          const res = await pool.query(
            `INSERT INTO stampies_loyalty.locations (merchant_id, code, name, address, opening_hours, latitude, longitude, time_zone, active, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, 'active') RETURNING *`,
            [merchant.id, code, name, address, openingHours, Number.isFinite(body.lat) ? body.lat : null, Number.isFinite(body.lng) ? body.lng : null, timeZone],
          );
          return jsonResponse({ location: formatLocation(res.rows[0]) }, 201);
        }
      }

      if (method === 'PATCH' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/locations\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, locationId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const body = await readJsonBody(request);
        const res = await pool.query(
          `UPDATE stampies_loyalty.locations
           SET name = COALESCE($3, name),
               address = COALESCE($4, address),
               opening_hours = COALESCE($5, opening_hours),
               latitude = COALESCE($6, latitude),
               longitude = COALESCE($7, longitude),
               time_zone = COALESCE($8, time_zone),
               active = COALESCE($9, active),
               status = CASE WHEN $9 IS FALSE THEN 'suspended' WHEN $9 IS TRUE THEN 'active' ELSE status END,
               updated_at = $10
           WHERE merchant_id = $1 AND id = $2
           RETURNING *`,
          [
            merchant.id,
            locationId,
            body.name ? cleanText(body.name, 160) : null,
            body.address !== undefined ? String(body.address).slice(0, 240) : null,
            body.openingHours !== undefined ? (body.openingHours ? String(body.openingHours).slice(0, 240) : '') : null,
            Number.isFinite(body.lat) ? body.lat : null,
            Number.isFinite(body.lng) ? body.lng : null,
            body.timeZone && isValidTimeZone(body.timeZone) ? body.timeZone : null,
            typeof body.active === 'boolean' ? body.active : null,
            now().toISOString(),
          ],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'LOCATION_NOT_FOUND', 'Location not found.');
        return jsonResponse({ location: formatLocation(res.rows[0]) });
      }

      // Team, Invites & PIN Verify
      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/team$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
        const [membersRes, invitesRes] = await Promise.all([
          pool.query(
            `SELECT u.id, u.name, u.email, mm.role, mm.status, mm.created_at, (sp.user_id IS NOT NULL) AS has_pin
             FROM stampies_identity.merchant_memberships AS mm
             JOIN stampies_identity.users AS u ON u.id::text = mm.subject
             LEFT JOIN stampies_identity.staff_pins AS sp ON sp.merchant_id = mm.merchant_id AND sp.user_id = u.id
             WHERE mm.merchant_id = $1 AND mm.issuer = $2
             ORDER BY mm.created_at ASC`,
            [merchant.id, oidcIssuer.issuer],
          ),
          pool.query(
            `SELECT id, email, name, role, expires_at, accepted_at, created_at
             FROM stampies_identity.staff_invites
             WHERE merchant_id = $1 AND accepted_at IS NULL
             ORDER BY created_at DESC`,
            [merchant.id],
          ),
        ]);
        return jsonResponse({
          members: membersRes.rows.map((m) => ({
            id: m.id,
            userId: m.id,
            name: m.name,
            email: m.email,
            role: m.role,
            status: m.status,
            hasPin: Boolean(m.has_pin),
            createdAt: m.created_at ? new Date(m.created_at).toISOString() : null,
          })),
          invites: invitesRes.rows.map((i) => ({
            id: i.id,
            email: i.email,
            name: i.name,
            role: i.role,
            expiresAt: new Date(i.expires_at).toISOString(),
          })),
        });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/team\/invites$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager']);
        const body = await readJsonBody(request);
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        const name = body.name ? cleanText(body.name, 160) : null;
        const role = body.role || 'staff';
        if (!EMAIL_RE.test(email) || !['admin', 'manager', 'staff', 'viewer'].includes(role)) {
          return errorResponse(400, 'INVALID_INVITE', 'Valid email and role (admin|manager|staff|viewer) are required.');
        }
        const rawToken = randomBytes(24).toString('base64url');
        const expiresAt = new Date(clock() + INVITE_TTL_MS).toISOString();
        const res = await pool.query(
          `INSERT INTO stampies_identity.staff_invites (merchant_id, token_hash, email, name, role, invited_by, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, email, name, role, expires_at`,
          [merchant.id, hashToken(rawToken), email, name, role, ctx.user.id, expiresAt],
        );
        await writeAuditLog(pool, {
          merchantId: merchant.id,
          actorUserId: ctx.user.id,
          actorRole: merchant.role,
          action: 'team.invite.created',
          targetType: 'staff_invite',
          targetId: res.rows[0].id,
          details: { role },
        });
        const inviteUrl = `${normalizedOrigin}/app/invite/${rawToken}`;
        let emailSent = false;
        if (mailer?.configured) {
          const msg = staffInviteEmail({ businessName: merchant.name, role, inviteUrl, token: rawToken });
          const result = await mailer.send({ to: email, ...msg });
          emailSent = Boolean(result.sent);
          if (!result.sent) log(`Staff invite email not sent (${result.reason}).`);
        }
        return jsonResponse({
          invite: {
            id: res.rows[0].id,
            token: rawToken,
            email: res.rows[0].email,
            name: res.rows[0].name,
            role: res.rows[0].role,
            expiresAt: new Date(res.rows[0].expires_at).toISOString(),
          },
          inviteToken: rawToken,
          inviteUrl,
          emailSent,
        }, 201);
      }

      if ((match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/team\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, targetUserId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        if (method === 'PATCH') {
          const body = await readJsonBody(request);
          if (body.role && !['owner', 'admin', 'manager', 'staff', 'viewer'].includes(body.role)) {
            return errorResponse(400, 'INVALID_ROLE', 'Invalid team role.');
          }
          if (body.pin !== undefined && body.pin !== null) {
            if (!validatePinFormat(String(body.pin))) {
              return errorResponse(400, 'INVALID_PIN_FORMAT', 'PIN must be 4 to 6 numeric digits.');
            }
            await pool.query(
              `INSERT INTO stampies_identity.staff_pins (merchant_id, user_id, pin_hash, failed_attempts, locked_until)
               VALUES ($1, $2, $3, 0, NULL)
               ON CONFLICT (merchant_id, user_id)
               DO UPDATE SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL, updated_at = now()`,
              [merchant.id, targetUserId, hashPin(String(body.pin))],
            );
          }
          if (body.role || body.status) {
            await pool.query(
              `UPDATE stampies_identity.merchant_memberships
               SET role = COALESCE($4, role), status = COALESCE($5, status), updated_at = $6
               WHERE merchant_id = $1 AND issuer = $2 AND subject = $3`,
              [merchant.id, oidcIssuer.issuer, targetUserId, body.role ?? null, body.status ?? null, now().toISOString()],
            );
          }
          return jsonResponse({ updated: true });
        }
        if (method === 'DELETE') {
          await withTransaction(async (client) => {
            await client.query(
              `UPDATE stampies_identity.merchant_memberships
               SET status = 'revoked', updated_at = $4
               WHERE merchant_id = $1 AND issuer = $2 AND subject = $3`,
              [merchant.id, oidcIssuer.issuer, targetUserId, now().toISOString()],
            );
            await client.query(
              'DELETE FROM stampies_identity.staff_pins WHERE merchant_id = $1 AND user_id = $2',
              [merchant.id, targetUserId],
            );
            await writeAuditLog(client, {
              merchantId: merchant.id,
              actorUserId: ctx.user.id,
              actorRole: merchant.role,
              action: 'team.member.revoked',
              targetType: 'user',
              targetId: targetUserId,
            });
          });
          return jsonResponse({ revoked: true });
        }
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/team\/pin-verify$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const body = await readJsonBody(request);
        const pin = typeof body.pin === 'string' ? body.pin : '';
        if (!validatePinFormat(pin)) {
          return errorResponse(400, 'INVALID_PIN_FORMAT', 'PIN must be 4 to 6 numeric digits.');
        }
        const explicitUserId = UUID_RE.test(body.userId || '') ? body.userId : null;
        const result = await withTransaction(async (client) => {
          const querySql = explicitUserId
            ? `SELECT sp.user_id, sp.pin_hash, sp.failed_attempts, sp.locked_until, u.name, mm.role
               FROM stampies_identity.staff_pins AS sp
               JOIN stampies_identity.users AS u ON u.id = sp.user_id
               JOIN stampies_identity.merchant_memberships AS mm
                 ON mm.merchant_id = sp.merchant_id AND mm.issuer = $3 AND mm.subject = sp.user_id::text
               WHERE sp.merchant_id = $1 AND sp.user_id = $2 AND mm.status = 'active'
               FOR UPDATE`
            : `SELECT sp.user_id, sp.pin_hash, sp.failed_attempts, sp.locked_until, u.name, mm.role
               FROM stampies_identity.staff_pins AS sp
               JOIN stampies_identity.users AS u ON u.id = sp.user_id
               JOIN stampies_identity.merchant_memberships AS mm
                 ON mm.merchant_id = sp.merchant_id AND mm.issuer = $2 AND mm.subject = sp.user_id::text
               WHERE sp.merchant_id = $1 AND mm.status = 'active'
               ORDER BY (sp.user_id = $3) DESC, sp.updated_at DESC
               FOR UPDATE`;
          const queryParams = explicitUserId
            ? [merchant.id, explicitUserId, oidcIssuer.issuer]
            : [merchant.id, oidcIssuer.issuer, ctx.user.id];
          const pinRes = await client.query(querySql, queryParams);
          if (pinRes.rows.length === 0) {
            return { status: 404, code: 'PIN_NOT_SET', message: 'No PIN configured for this store. Set a staff PIN in Team & Staff RBAC first.' };
          }
          const nowMs = clock();
          let anyLocked = false;
          for (const row of pinRes.rows) {
            if (row.locked_until && new Date(row.locked_until).getTime() > nowMs) {
              anyLocked = true;
              continue;
            }
            if (verifyPin(pin, row.pin_hash)) {
              await client.query(
                'UPDATE stampies_identity.staff_pins SET failed_attempts = 0, locked_until = NULL, updated_at = $3 WHERE merchant_id = $1 AND user_id = $2',
                [merchant.id, row.user_id, now().toISOString()],
              );
              return {
                status: 200,
                body: { verified: true, member: { id: row.user_id, name: row.name, role: row.role } },
              };
            }
          }
          const penalizeRow = pinRes.rows.find((r) => r.user_id === (explicitUserId || ctx.user.id)) || pinRes.rows[0];
          if (penalizeRow.locked_until && new Date(penalizeRow.locked_until).getTime() > nowMs) {
            return { status: 429, code: 'PIN_LOCKED', message: 'PIN is temporarily locked due to failed attempts.' };
          }
          const nextAttempts = Number(penalizeRow.failed_attempts) + 1;
          const lockUntil = nextAttempts >= PIN_MAX_ATTEMPTS
            ? new Date(nowMs + PIN_LOCKOUT_SECONDS * 1000).toISOString()
            : null;
          await client.query(
            'UPDATE stampies_identity.staff_pins SET failed_attempts = $3, locked_until = $4, updated_at = $5 WHERE merchant_id = $1 AND user_id = $2',
            [merchant.id, penalizeRow.user_id, nextAttempts, lockUntil, now().toISOString()],
          );
          if (lockUntil || anyLocked) {
            return { status: 429, code: 'PIN_LOCKED', message: 'Too many failed PIN attempts. Locked for 60 seconds.' };
          }
          return { status: 401, code: 'INVALID_PIN', message: 'Incorrect PIN.' };
        });
        if (result.status !== 200) {
          return errorResponse(result.status, result.code, result.message);
        }
        return jsonResponse(result.body);
      }

      // Programs CRUD + Publish
      if ((match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/programs$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        if (method === 'GET') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
          const progs = await pool.query('SELECT * FROM stampies_loyalty.programs WHERE merchant_id = $1 ORDER BY created_at ASC', [merchant.id]);
          return jsonResponse({ programs: progs.rows.map((p) => formatProgram(p, normalizedOrigin, merchant.name, merchant.business_id)) });
        }
        if (method === 'POST') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
          const body = await readJsonBody(request);
          const rewardText = cleanText(body.rewardText, 200);
          const target = Number(body.target);
          const dailyLimit = body.dailyLimit !== undefined ? Number(body.dailyLimit) : 1;
          const cooldownSeconds = body.cooldownSeconds !== undefined ? Number(body.cooldownSeconds) : 60;
          const timeZone = body.timeZone || 'Australia/Sydney';
          const brandColor = body.brandColor && HEX_COLOR_RE.test(body.brandColor) ? body.brandColor : '#154734';
          const coverStyle = cleanText(body.coverStyle || 'classic', 64) || 'classic';
          if (!rewardText || !Number.isInteger(target) || target < 1 || target > 100 || !isValidTimeZone(timeZone)) {
            return errorResponse(400, 'INVALID_PROGRAM', 'Invalid program parameters.');
          }
          const publicCode = randomBytes(24).toString('base64url');
          const res = await pool.query(
            `INSERT INTO stampies_loyalty.programs
             (merchant_id, public_code, reward_text, target, daily_limit, cooldown_seconds, time_zone, status, brand_color, cover_style)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9) RETURNING *`,
            [merchant.id, publicCode, rewardText, target, dailyLimit, cooldownSeconds, timeZone, brandColor, coverStyle],
          );
          return jsonResponse({ program: formatProgram(res.rows[0], normalizedOrigin, merchant.name, merchant.business_id) }, 201);
        }
      }

      if (method === 'PATCH' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/programs\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, programId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const body = await readJsonBody(request);

        const optStr = (val, max = 500) => {
          if (val === null || val === '') return null;
          if (typeof val !== 'string') return null;
          const t = val.trim();
          return t ? t.slice(0, max) : null;
        };

        const optMediaUrl = (val) => {
          if (val === null || val === '') return null;
          if (typeof val !== 'string') return null;
          const t = val.trim();
          if (!t) return null;
          if (!/^(https?:\/\/|data:image\/)/i.test(t) || t.length > 200000) {
            throw Object.assign(new Error('Media URL must be an https:// URL or compact image data URI.'), {
              status: 400,
              code: 'INVALID_MEDIA_URL',
            });
          }
          return t;
        };

        const updated = await withTransaction(async (client) => {
          const curRes = await client.query(
            'SELECT * FROM stampies_loyalty.programs WHERE merchant_id = $1 AND id = $2 FOR UPDATE',
            [merchant.id, programId],
          );
          if (curRes.rows.length !== 1) return null;
          const cur = curRes.rows[0];

          let nextBizName = merchant.name;
          if (Object.hasOwn(body, 'businessName')) {
            const cleanedBiz = cleanText(body.businessName, 160);
            if (cleanedBiz) {
              await client.query(
                'UPDATE stampies_identity.merchants SET name = $2, updated_at = $3 WHERE id = $1',
                [merchant.id, cleanedBiz, now().toISOString()],
              );
              nextBizName = cleanedBiz;
            }
          }

          const has = (k) => Object.hasOwn(body, k);
          const nextReward = has('rewardText') && cleanText(body.rewardText, 200) ? cleanText(body.rewardText, 200) : cur.reward_text;
          const nextTarget = has('target') && Number.isInteger(body.target) && body.target >= 1 && body.target <= 100 ? body.target : Number(cur.target);
          const nextDaily = has('dailyLimit') && Number.isInteger(body.dailyLimit) && body.dailyLimit >= 1 && body.dailyLimit <= 20 ? body.dailyLimit : Number(cur.daily_limit);
          const nextCooldown = has('cooldownSeconds') && Number.isInteger(body.cooldownSeconds) && body.cooldownSeconds >= 0 && body.cooldownSeconds <= 86400 ? body.cooldownSeconds : Number(cur.cooldown_seconds);
          const nextColor = has('brandColor') && HEX_COLOR_RE.test(body.brandColor || '') ? body.brandColor : cur.brand_color;
          const nextCover = has('coverStyle') && cleanText(body.coverStyle, 64) ? cleanText(body.coverStyle, 64) : cur.cover_style;
          const nextLogo = has('logoUrl') ? optMediaUrl(body.logoUrl) : cur.logo_url;
          const nextPhoto = has('photoUrl') ? optMediaUrl(body.photoUrl) : cur.photo_url;
          const nextMenu = has('menuUrl') ? optStr(body.menuUrl, 500) : cur.menu_url;
          const nextWifiSsid = has('wifiSsid') ? optStr(body.wifiSsid, 120) : cur.wifi_ssid;
          const nextWifiPass = has('wifiPassword') ? optStr(body.wifiPassword, 120) : cur.wifi_password;
          const nextFeedback = has('feedbackUrl') ? optStr(body.feedbackUrl, 500) : cur.feedback_url;
          const nextCustomLabel = has('customLinkLabel') ? optStr(body.customLinkLabel, 80) : has('externalLabel') ? optStr(body.externalLabel, 80) : cur.custom_link_label;
          const nextCustomUrl = has('customLinkUrl') ? optStr(body.customLinkUrl, 500) : has('externalUrl') ? optStr(body.externalUrl, 500) : cur.custom_link_url;
          const nextGeoEnabled = has('geofenceEnabled') && typeof body.geofenceEnabled === 'boolean'
            ? body.geofenceEnabled
            : has('nearbyEnabled') && typeof body.nearbyEnabled === 'boolean'
              ? body.nearbyEnabled
              : Boolean(cur.geofence_enabled);
          const nextGeoMsg = has('geofenceMessage') ? optStr(body.geofenceMessage, 160) : has('nearbyText') ? optStr(body.nearbyText, 160) : cur.geofence_message;
          const nextBdayEnabled = has('birthdayEnabled') && typeof body.birthdayEnabled === 'boolean' ? body.birthdayEnabled : Boolean(cur.birthday_enabled);
          const nextBdayReward = has('birthdayReward') ? optStr(body.birthdayReward, 200) : has('birthdayRewardText') ? optStr(body.birthdayRewardText, 200) : cur.birthday_reward;
          const nextWinbackEnabled = has('winbackEnabled') && typeof body.winbackEnabled === 'boolean' ? body.winbackEnabled : Boolean(cur.winback_enabled);
          const nextWinbackDays = has('winbackDays') && Number.isInteger(body.winbackDays) && body.winbackDays >= 1 && body.winbackDays <= 365 ? body.winbackDays : Number(cur.winback_days ?? 30);
          const nextExpiryPolicy = has('expiryPolicy') && ['none', 'rolling_days', 'fixed_date'].includes(body.expiryPolicy) ? body.expiryPolicy : (cur.expiry_policy || 'none');
          const nextExpiryDays = has('expiryDays')
            ? (body.expiryDays === null ? null : (Number.isInteger(Number(body.expiryDays)) && Number(body.expiryDays) >= 1 && Number(body.expiryDays) <= 3650 ? Number(body.expiryDays) : cur.expiry_days))
            : cur.expiry_days;
          const nextExpiryIso = has('expiryIso') ? optStr(body.expiryIso, 10) : has('expiryDate') ? optStr(body.expiryDate, 10) : cur.expiry_iso;
          const validIcons = ['coffee', 'star', 'heart', 'croissant', 'scissors', 'dumbbell', 'burger', 'cocktail', 'paw', 'sparkle'];
          const nextStampIcon = has('stampIcon') && validIcons.includes(body.stampIcon) ? body.stampIcon : (cur.stamp_icon || 'coffee');
          const nextWelcome = has('welcomeStamps') && Number.isInteger(Number(body.welcomeStamps)) && Number(body.welcomeStamps) >= 0 && Number(body.welcomeStamps) <= 3
            ? Number(body.welcomeStamps) : Number(cur.welcome_stamps ?? 0);
          const nextMilestoneAt = has('milestoneAt')
            ? (body.milestoneAt === null ? null : (Number.isInteger(Number(body.milestoneAt)) && Number(body.milestoneAt) >= 1 && Number(body.milestoneAt) < nextTarget ? Number(body.milestoneAt) : cur.milestone_at))
            : cur.milestone_at;
          const nextMilestoneReward = has('milestoneReward') ? optStr(body.milestoneReward, 160) : cur.milestone_reward;
          const nextReferralEnabled = has('referralEnabled') && typeof body.referralEnabled === 'boolean' ? body.referralEnabled : Boolean(cur.referral_enabled);
          const nextReferralBonus = has('referralBonusStamps') && Number.isInteger(Number(body.referralBonusStamps)) && Number(body.referralBonusStamps) >= 1 && Number(body.referralBonusStamps) <= 5
            ? Number(body.referralBonusStamps) : Number(cur.referral_bonus_stamps ?? 1);
          const nextDoubleDays = has('doubleStampDays')
            ? (Array.isArray(body.doubleStampDays) ? body.doubleStampDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : null)
            : cur.double_stamp_days;
          const nextDoubleStart = has('doubleStampStartHour')
            ? (body.doubleStampStartHour === null ? null : Math.max(0, Math.min(23, Number(body.doubleStampStartHour))))
            : cur.double_stamp_start_hour;
          const nextDoubleEnd = has('doubleStampEndHour')
            ? (body.doubleStampEndHour === null ? null : Math.max(1, Math.min(24, Number(body.doubleStampEndHour))))
            : cur.double_stamp_end_hour;
          const nextTerms = has('termsText') ? optStr(body.termsText, 1000) : cur.terms_text;
          const nextAutoWelcome = has('autoWelcomeEnabled') && typeof body.autoWelcomeEnabled === 'boolean' ? body.autoWelcomeEnabled : (cur.auto_welcome_enabled !== false);
          const nextAutoBday = has('autoBirthdayEnabled') && typeof body.autoBirthdayEnabled === 'boolean' ? body.autoBirthdayEnabled : Boolean(cur.auto_birthday_enabled);
          const nextAutoWinback = has('autoWinbackEnabled') && typeof body.autoWinbackEnabled === 'boolean' ? body.autoWinbackEnabled : Boolean(cur.auto_winback_enabled);
          const nextAutoExpiry = has('autoExpiryWarnEnabled') && typeof body.autoExpiryWarnEnabled === 'boolean' ? body.autoExpiryWarnEnabled : (cur.auto_expiry_warn_enabled !== false);
          let nextStatus = cur.status;
          if (has('status') && typeof body.status === 'string') {
            const rawStatus = body.status === 'published' ? 'active' : body.status;
            if (['draft', 'active', 'paused', 'retired'].includes(rawStatus)) {
              nextStatus = rawStatus;
            }
          }

          const res = await client.query(
            `UPDATE stampies_loyalty.programs
             SET reward_text = $3, target = $4, daily_limit = $5, cooldown_seconds = $6,
                 brand_color = $7, cover_style = $8, logo_url = $9, photo_url = $10,
                 menu_url = $11, wifi_ssid = $12, wifi_password = $13, feedback_url = $14,
                 custom_link_label = $15, custom_link_url = $16, geofence_enabled = $17,
                 geofence_message = $18, birthday_enabled = $19, birthday_reward = $20,
                 winback_enabled = $21, winback_days = $22, expiry_policy = $23,
                 expiry_days = $24, expiry_iso = $25, status = $26,
                 stamp_icon = $27, welcome_stamps = $28, milestone_at = $29, milestone_reward = $30,
                 referral_enabled = $31, referral_bonus_stamps = $32, double_stamp_days = $33,
                 double_stamp_start_hour = $34, double_stamp_end_hour = $35, terms_text = $36,
                 auto_welcome_enabled = $37, auto_birthday_enabled = $38,
                 auto_winback_enabled = $39, auto_expiry_warn_enabled = $40, updated_at = $41
             WHERE merchant_id = $1 AND id = $2
             RETURNING *`,
            [
              merchant.id, programId, nextReward, nextTarget, nextDaily, nextCooldown,
              nextColor, nextCover, nextLogo, nextPhoto, nextMenu, nextWifiSsid, nextWifiPass,
              nextFeedback, nextCustomLabel, nextCustomUrl, nextGeoEnabled, nextGeoMsg,
              nextBdayEnabled, nextBdayReward, nextWinbackEnabled, nextWinbackDays,
              nextExpiryPolicy, nextExpiryDays, nextExpiryIso, nextStatus,
              nextStampIcon, nextWelcome, nextMilestoneAt, nextMilestoneReward,
              nextReferralEnabled, nextReferralBonus, nextDoubleDays, nextDoubleStart, nextDoubleEnd,
              nextTerms, nextAutoWelcome, nextAutoBday, nextAutoWinback, nextAutoExpiry, now().toISOString(),
            ],
          );

          // Bump active passes and enqueue wallet projection updates so live Wallet cards refresh.
          const bumped = await client.query(
            `UPDATE stampies_loyalty.memberships
             SET source_version = source_version + 1, updated_at = $3
             WHERE merchant_id = $1 AND program_id = $2 AND status = 'active'
             RETURNING id, pass_id, source_version`,
            [merchant.id, programId, now().toISOString()],
          );
          for (const m of bumped.rows) {
            await client.query(
              `INSERT INTO stampies_loyalty.wallet_projection_outbox
               (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
               VALUES ($1, $2, $3, $4, 'program_update', 'Program details updated: %@')`,
              [merchant.id, m.id, m.pass_id, m.source_version],
            );
          }

          return { row: res.rows[0], nextBizName };
        });

        if (!updated) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        return jsonResponse({ program: formatProgram(updated.row, normalizedOrigin, updated.nextBizName, merchant.business_id) });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/programs\/([0-9a-f-]{36})\/publish$/i.exec(pathname))) {
        const [, businessId, programId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const res = await pool.query(
          `UPDATE stampies_loyalty.programs
           SET status = 'active', published_at = COALESCE(published_at, $3), updated_at = $3
           WHERE merchant_id = $1 AND id = $2
           RETURNING *`,
          [merchant.id, programId, now().toISOString()],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        await writeAuditLog(pool, {
          merchantId: merchant.id,
          actorUserId: ctx.user.id,
          actorRole: merchant.role,
          action: 'program.published',
          targetType: 'program',
          targetId: programId,
        });
        const program = formatProgram(res.rows[0], normalizedOrigin, merchant.name, merchant.business_id);
        return jsonResponse({ program, shareUrl: program.shareUrl });
      }

      // Print-Ready Counter Standee (A5/A6 tabletop QR tent)
      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/programs\/([0-9a-f-]{36})\/standee$/i.exec(pathname))) {
        const [, businessId, programId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
        const pRes = await pool.query('SELECT * FROM stampies_loyalty.programs WHERE merchant_id = $1 AND id = $2', [merchant.id, programId]);
        if (pRes.rows.length !== 1) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        const p = pRes.rows[0];
        const shareUrl = `${normalizedOrigin}/p/${p.public_code}`;
        const qrSvg = renderQrSvg(shareUrl, `${merchant.name} loyalty card QR`);
        const brandColor = HEX_COLOR_RE.test(p.brand_color || '') ? p.brand_color : '#154734';
        const fg = accessiblePassColors(brandColor).foregroundHex;
        const logoHtml = p.logo_url
          ? `<img src="${escapeAttr(p.logo_url)}" alt="${escapeAttr(merchant.name)}" style="max-height:56px;max-width:180px;object-fit:contain;margin-bottom:12px"/>`
          : '';
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(merchant.name)} - Counter Standee</title><style>@page{size:A5 portrait;margin:10mm}body{font-family:system-ui,-apple-system,sans-serif;background:#F5F3EE;color:#141413;margin:0;padding:24px;display:flex;flex-direction:column;align-items:center}.no-print{margin-bottom:16px;display:flex;gap:10px}.btn{background:#154734;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-weight:700;cursor:pointer}.tent{width:148mm;min-height:200mm;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.12);display:flex;flex-direction:column;border:1px solid #E5E2DA}.hero{background:${brandColor};color:${fg};padding:28px 24px;text-align:center}.kicker{font-size:11px;letter-spacing:.14em;text-transform:uppercase;opacity:.85;font-weight:700}.biz{font-size:28px;font-weight:800;margin:8px 0 6px}.reward{font-size:18px;font-weight:600;opacity:.95;margin:0}.body{padding:28px 24px;text-align:center;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center}.qr{width:220px;height:220px;padding:14px;background:#fff;border:2px solid #E5E2DA;border-radius:18px;margin-bottom:18px}.cta{font-size:20px;font-weight:800;margin:0 0 6px}.sub{color:#57534E;font-size:14px;margin:0 0 18px}.badges{display:flex;gap:10px;justify-content:center;font-size:12px;font-weight:700;color:#141413}.badge{background:#F5F3EE;border:1px solid #E5E2DA;border-radius:999px;padding:6px 14px}.foot{padding:14px;text-align:center;font-size:11px;color:#78716C;border-top:1px solid #EFECE5}@media print{body{background:#fff;padding:0}.no-print{display:none}.tent{box-shadow:none;border:none}}</style></head><body><div class="no-print"><button class="btn" onclick="window.print()">Print A5 Counter Standee</button></div><div class="tent"><div class="hero">${logoHtml}<div class="kicker">DIGITAL LOYALTY CARD</div><div class="biz">${escapeHtml(merchant.name)}</div><p class="reward">Collect ${Number(p.target)} stamps -> ${escapeHtml(p.reward_text)}</p></div><div class="body"><div class="qr">${qrSvg}</div><h2 class="cta">Scan to Join in 10 Seconds</h2><p class="sub">No app download needed. Add straight to your phone wallet.</p><div class="badges"><span class="badge">Apple Wallet</span><span class="badge">Google Wallet</span></div></div><div class="foot">Powered by Stampies - ${escapeHtml(shareUrl)}</div></div></body></html>`;
        return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/counter-qr$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const body = await readJsonBody(request);
        const { locationId, programId, kind = 'enroll' } = body;
        if (!UUID_RE.test(locationId || '') || !UUID_RE.test(programId || '') || !['enroll', 'checkin'].includes(kind)) {
          return errorResponse(400, 'INVALID_COUNTER_QR', 'Valid locationId, programId, and kind (enroll|checkin) are required.');
        }
        const progRes = await pool.query(
          'SELECT public_code, status FROM stampies_loyalty.programs WHERE id = $1 AND merchant_id = $2',
          [programId, merchant.id],
        );
        if (progRes.rows.length !== 1) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        if (progRes.rows[0].status !== 'active') {
          return errorResponse(409, 'PROGRAM_NOT_PUBLISHED', 'Publish your loyalty program before generating a Counter QR.');
        }
        const code = randomBytes(18).toString('base64url');
        const expiresAt = new Date(clock() + COUNTER_QR_TTL_MS).toISOString();
        await pool.query(
          `INSERT INTO stampies_loyalty.dynamic_counter_codes (code, merchant_id, location_id, program_id, kind, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [code, merchant.id, locationId, programId, kind, expiresAt],
        );
        return jsonResponse({
          code,
          kind,
          url: kind === 'checkin'
            ? `${normalizedOrigin}/c/${code}`
            : `${normalizedOrigin}/p/${progRes.rows[0].public_code}?qr=${code}`,
          expiresAt,
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/audit-logs$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager']);
        const limit = Math.max(1, Math.min(200, Number(searchParams.get('limit')) || 50));
        const res = await pool.query(
          `SELECT al.id, al.actor_user_id, al.actor_role, al.action, al.target_type, al.target_id, al.details, al.created_at,
                  u.name AS actor_name, u.email AS actor_email
           FROM stampies_loyalty.audit_logs AS al
           LEFT JOIN stampies_identity.users AS u ON u.id = al.actor_user_id
           WHERE al.merchant_id = $1
           ORDER BY al.created_at DESC
           LIMIT $2`,
          [merchant.id, limit],
        );
        return jsonResponse({
          logs: res.rows.map((r) => ({
            id: r.id,
            actorUserId: r.actor_user_id,
            actorName: r.actor_name || r.actor_email || 'System',
            actorEmail: r.actor_email || null,
            actorRole: r.actor_role,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            reason: r.details?.reason ?? null,
            locationName: r.details?.locationName ?? null,
            details: r.details,
            createdAt: new Date(r.created_at).toISOString(),
          })),
        });
      }

      // --- 5. Loyalty Counter Transactions ---
      if (method === 'GET' && (match = /^\/api\/v1\/loyalty\/passes\/([A-Za-z0-9#_-]{6,80})$/.exec(pathname))) {
        const passLookup = decodeURIComponent(match[1]);
        const businessId = searchParams.get('businessId') || '';
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const byUuid = UUID_RE.test(passLookup);
        const normalizedCode = passLookup.replace(/^#/, '').toUpperCase();
        const res = await pool.query(
          `SELECT m.*, m.id AS membership_id, m.status AS membership_status,
                  p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
                  p.stamp_icon, p.milestone_at, p.milestone_reward, p.referral_enabled, p.referral_bonus_stamps,
                  p.logo_url AS program_logo_url, p.menu_url, p.feedback_url,
                  p.custom_link_label, p.custom_link_url, p.wifi_ssid, p.wifi_password, p.expiry_iso,
                  p.expiry_policy, p.expiry_days, p.birthday_enabled, p.birthday_reward,
                  mer.business_id, mer.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url,
                  EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
           LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = mer.id
           WHERE m.merchant_id = $1 AND ${byUuid ? 'm.id = $2' : '(m.pass_id = $2 OR m.card_token = $2 OR upper(COALESCE(m.member_code, \'\')) = $3)'}`,
          byUuid ? [merchant.id, passLookup] : [merchant.id, passLookup, normalizedCode],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'PASS_NOT_FOUND', 'Pass not found.');
        return jsonResponse({ pass: formatCustomerCard(res.rows[0], now(), normalizedOrigin) });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/recent-events$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const limit = Math.max(1, Math.min(30, Number(searchParams.get('limit')) || 15));
        const res = await pool.query(
          `SELECT e.id, e.event_type, e.delta, e.method, e.previous_balance, e.next_balance, e.created_at,
                  e.membership_id, e.actor_subject, m.pass_id, m.member_code, m.customer_name,
                  l.name AS location_name, u.name AS staff_name,
                  EXISTS(SELECT 1 FROM stampies_loyalty.events rev WHERE rev.reversed_event_id = e.id) AS is_reversed
           FROM stampies_loyalty.events AS e
           JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id
           LEFT JOIN stampies_loyalty.locations AS l ON l.id = e.location_id
           LEFT JOIN stampies_identity.users AS u ON u.id::text = e.actor_subject
           WHERE e.merchant_id = $1
           ORDER BY e.created_at DESC
           LIMIT $2`,
          [merchant.id, limit],
        );
        const nowMs = clock();
        const isManager = ['owner', 'admin', 'manager'].includes(merchant.role);
        return jsonResponse({
          events: res.rows.map((r) => {
            const ageMs = nowMs - new Date(r.created_at).getTime();
            const canUndo = r.event_type === 'stamp' && !r.is_reversed && (ageMs <= 30000 || isManager);
            return {
              id: r.id,
              kind: r.event_type,
              delta: Number(r.delta ?? (Number(r.next_balance) - Number(r.previous_balance))),
              method: r.method,
              membershipId: r.membership_id,
              passId: r.pass_id,
              memberCode: r.member_code ?? null,
              customerName: r.customer_name || 'Guest',
              previousBalance: Number(r.previous_balance),
              nextBalance: Number(r.next_balance),
              locationName: r.location_name || null,
              staffName: r.staff_name || 'Staff',
              isReversed: Boolean(r.is_reversed),
              canUndo,
              createdAt: new Date(r.created_at).toISOString(),
            };
          }),
        });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/loyalty\/stamps\/([0-9a-f-]{36})\/undo$/i.exec(pathname))) {
        const eventId = match[1];
        const ctx = await requireAuth(request);
        const body = await readJsonBody(request);
        const businessId = body.businessId || '';
        const reason = cleanText(body.reason || '', 200);
        if (!BUSINESS_ID_RE.test(businessId)) {
          return errorResponse(400, 'INVALID_UNDO', 'Valid businessId is required.');
        }

        const undoResult = await withTransaction(async (client) => {
          const merchant = await requireMerchantRole(client, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
          const evRes = await client.query(
            `SELECT e.*, m.balance AS cur_balance, m.rewards_available AS cur_rewards, m.pass_id, m.source_version,
                    p.target, p.time_zone, p.expiry_iso
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id
             JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
             WHERE e.merchant_id = $1 AND e.id = $2
             FOR UPDATE OF m`,
            [merchant.id, eventId],
          );
          if (evRes.rows.length !== 1) {
            throw Object.assign(new Error('Stamp event not found.'), { status: 404, code: 'EVENT_NOT_FOUND' });
          }
          const orig = evRes.rows[0];
          if (orig.event_type !== 'stamp') {
            throw Object.assign(new Error('Only stamp events can be undone.'), { status: 409, code: 'CANNOT_UNDO' });
          }
          const alreadyRev = await client.query(
            'SELECT 1 FROM stampies_loyalty.events WHERE reversed_event_id = $1 LIMIT 1',
            [eventId],
          );
          if (alreadyRev.rows.length > 0) {
            throw Object.assign(new Error('This stamp has already been undone.'), { status: 409, code: 'ALREADY_UNDONE' });
          }
          const at = now();
          const ageMs = at.getTime() - new Date(orig.created_at).getTime();
          const isManager = ['owner', 'admin', 'manager'].includes(merchant.role);
          if (ageMs > 30000) {
            if (!isManager) {
              throw Object.assign(new Error('Staff can only undo a stamp within 30 seconds. Ask a manager to reverse it.'), { status: 403, code: 'UNDO_WINDOW_EXPIRED' });
            }
            if (!reason) {
              throw Object.assign(new Error('A reason is required to reverse a stamp after 30 seconds.'), { status: 400, code: 'REASON_REQUIRED' });
            }
          }

          const target = Number(orig.target);
          const stampDelta = Math.max(1, Number(orig.delta || (Number(orig.next_balance) - Number(orig.previous_balance)) || 1));
          const curTotal = Number(orig.cur_rewards || 0) * target + Number(orig.cur_balance || 0);
          const nextTotal = Math.max(0, curTotal - stampDelta);
          const nextRewards = Math.floor(nextTotal / target);
          const nextBalance = nextTotal % target;
          const day = localDayString(at, orig.time_zone || 'Australia/Sydney');
          const undoKey = `undo-${eventId.replace(/-/g, '').slice(0, 24)}`;
          const undoDigest = createHash('sha256').update(JSON.stringify(['undo', eventId, ctx.user.id])).digest('hex');

          const revRes = await client.query(
            `INSERT INTO stampies_loyalty.events
             (merchant_id, membership_id, location_id, event_type, delta, reversed_event_id, request_key, request_digest,
              previous_balance, next_balance, local_day, actor_issuer, actor_subject, method, audit_reason, created_at)
             VALUES ($1,$2,$3,'undo',$4,$5,$6,$7,$8,$9,$10,$11,$12,'Staff',$13,$14)
             RETURNING id`,
            [
              merchant.id, orig.membership_id, orig.location_id, -stampDelta, eventId, undoKey, undoDigest,
              Number(orig.cur_balance), nextBalance, day, oidcIssuer.issuer, ctx.user.id,
              reason || 'Counter undo within 30s', at.toISOString(),
            ],
          );

          const nextVersion = Number(orig.source_version || 1) + 1;
          await client.query(
            `UPDATE stampies_loyalty.memberships
             SET balance = $2,
                 rewards_available = $3,
                 lifetime_stamps = GREATEST(0, lifetime_stamps - $4),
                 total_visits = GREATEST(0, total_visits - 1),
                 source_version = $5,
                 updated_at = $6
             WHERE id = $1`,
            [orig.membership_id, nextBalance, nextRewards, stampDelta, nextVersion, at.toISOString()],
          );

          await client.query(
            `INSERT INTO stampies_loyalty.wallet_projection_outbox
             (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
             VALUES ($1, $2, $3, $4, 'undo', 'Stamp adjusted: %@')`,
            [merchant.id, orig.membership_id, orig.pass_id, nextVersion],
          );

          await writeAuditLog(client, {
            merchantId: merchant.id,
            actorUserId: ctx.user.id,
            actorRole: merchant.role,
            action: 'loyalty.stamp.undo',
            targetType: 'membership',
            targetId: orig.membership_id,
            details: { reversedEventId: eventId, delta: -stampDelta, reason: reason || 'Counter undo' },
          });

          return {
            undoEventId: revRes.rows[0].id,
            reversedEventId: eventId,
            balance: nextBalance,
            rewardsAvailable: nextRewards,
            target,
          };
        });

        return jsonResponse({ undo: undoResult });
      }

      if (method === 'POST' && (pathname === '/api/v1/loyalty/stamps' || pathname === '/api/v1/loyalty/redemptions')) {
        const isStamp = pathname.endsWith('/stamps');
        const ctx = await requireAuth(request);
        const idempotencyKey = request.headers.get('idempotency-key') || '';
        if (!IDEMPOTENCY_RE.test(idempotencyKey)) {
          return errorResponse(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key header (16-100 URL-safe chars) is required.');
        }
        const body = await readJsonBody(request);
        const { businessId, membershipId, passId, locationId, auditReason } = body;
        const stampMethod = body.method && ['QR', 'Staff', 'NFC'].includes(body.method) ? body.method : 'QR';
        const stampCount = isStamp ? (body.count !== undefined ? Number(body.count) : 1) : 1;
        const redeemKind = !isStamp && ['birthday', 'milestone'].includes(body.kind) ? body.kind : 'reward';
        if (!BUSINESS_ID_RE.test(businessId || '') || !UUID_RE.test(locationId || '') ||
            (!UUID_RE.test(membershipId || '') && typeof passId !== 'string') ||
            !Number.isInteger(stampCount) || stampCount < 1 || stampCount > 10) {
          return errorResponse(400, 'INVALID_TRANSACTION', 'Valid businessId, locationId, and membershipId or passId are required.');
        }

        const txResult = await withTransaction(async (client) => {
          const merchant = await requireMerchantRole(client, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
          const locRes = await client.query(
            "SELECT id, status, active FROM stampies_loyalty.locations WHERE merchant_id = $1 AND id = $2 FOR SHARE",
            [merchant.id, locationId],
          );
          if (locRes.rows.length !== 1 || locRes.rows[0].status !== 'active' || locRes.rows[0].active === false) {
            throw Object.assign(new Error('Location is not active.'), { status: 409, code: 'LOCATION_UNAVAILABLE' });
          }

          const memLookupSql = UUID_RE.test(membershipId || '')
            ? 'SELECT * FROM stampies_loyalty.memberships WHERE merchant_id = $1 AND id = $2 FOR UPDATE'
            : 'SELECT * FROM stampies_loyalty.memberships WHERE merchant_id = $1 AND (pass_id = $2 OR upper(COALESCE(member_code, \'\')) = upper(replace($2, \'#\', \'\'))) FOR UPDATE';
          const memRes = await client.query(memLookupSql, [merchant.id, UUID_RE.test(membershipId || '') ? membershipId : passId]);
          if (memRes.rows.length !== 1 || memRes.rows[0].status !== 'active') {
            throw Object.assign(new Error('Pass is not available.'), { status: 404, code: 'PASS_UNAVAILABLE' });
          }
          const card = memRes.rows[0];
          const progRes = await client.query(
            'SELECT * FROM stampies_loyalty.programs WHERE merchant_id = $1 AND id = $2 FOR SHARE',
            [merchant.id, card.program_id],
          );
          if (progRes.rows.length !== 1 || progRes.rows[0].status !== 'active') {
            throw Object.assign(new Error('Program is not active.'), { status: 409, code: 'PROGRAM_UNAVAILABLE' });
          }
          const program = progRes.rows[0];

          const kind = isStamp ? 'stamp' : 'redeem';
          const reqDigest = createHash('sha256')
            .update(JSON.stringify([kind, businessId, card.id, locationId, oidcIssuer.issuer, ctx.user.id]))
            .digest('hex');

          const existing = await client.query(
            'SELECT id, event_type, request_digest, next_balance, delta FROM stampies_loyalty.events WHERE membership_id = $1 AND request_key = $2',
            [card.id, idempotencyKey],
          );
          const at = now();
          const day = localDayString(at, program.time_zone || 'Australia/Sydney');

          if (existing.rows.length === 1) {
            const ev = existing.rows[0];
            if (ev.event_type !== kind || ev.request_digest !== reqDigest) {
              throw Object.assign(new Error('Idempotency key reused for a different transaction.'), { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
            }
            const bal = Number(ev.next_balance);
            const banked = Number(card.rewards_available || 0);
            const state = derivePassState({ stamps: bal, target: Number(program.target), expiryIso: program.expiry_iso ?? undefined, todayIso: day });
            return {
              eventId: ev.id,
              duplicate: true,
              balance: bal,
              target: Number(program.target),
              rewardsAvailable: banked,
              rewardAvailable: banked > 0 || bal >= Number(program.target),
              state: banked > 0 ? 'reward_ready' : state,
              walletQueued: false,
            };
          }

          const previous = Number(card.balance);
          const target = Number(program.target);
          let nextRewardsAvailable = Number(card.rewards_available || 0);
          let earnedRewards = 0;
          let doubleStampApplied = false;
          let effectiveCount = stampCount;
          let referralAwarded = false;
          let next = previous;
          let delta = 0;
          let nextMilestoneClaimed = card.milestone_claimed_cycle ?? null;
          let nextExpiresAt = card.expires_at ?? null;

          if (isStamp) {
            const dailyRes = await client.query(
              "SELECT COUNT(*)::int AS total FROM stampies_loyalty.events WHERE membership_id = $1 AND event_type = 'stamp' AND local_day = $2 AND NOT EXISTS (SELECT 1 FROM stampies_loyalty.events rev WHERE rev.reversed_event_id = stampies_loyalty.events.id)",
              [card.id, day],
            );
            if (Number(dailyRes.rows[0].total) >= Number(program.daily_limit)) {
              throw Object.assign(new Error('Daily stamp limit reached for this card.'), { status: 429, code: 'DAILY_LIMIT' });
            }
            const recentRes = await client.query(
              "SELECT created_at FROM stampies_loyalty.events WHERE membership_id = $1 AND event_type = 'stamp' AND NOT EXISTS (SELECT 1 FROM stampies_loyalty.events rev WHERE rev.reversed_event_id = stampies_loyalty.events.id) ORDER BY created_at DESC LIMIT 1",
              [card.id],
            );
            if (recentRes.rows.length === 1) {
              const cooldownMs = Number(program.cooldown_seconds) * 1000;
              const elapsedMs = at.getTime() - new Date(recentRes.rows[0].created_at).getTime();
              if (elapsedMs < cooldownMs) {
                const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
                throw Object.assign(new Error('Stamp cooldown is active.'), {
                  status: 429,
                  code: 'COOLDOWN',
                  details: { retryAfterSeconds },
                });
              }
            }
            doubleStampApplied = isDoubleStampActive(program, at);
            effectiveCount = doubleStampApplied ? stampCount * 2 : stampCount;
            const totalStamps = previous + effectiveCount;
            earnedRewards = Math.floor(totalStamps / target);
            next = totalStamps % target;
            nextRewardsAvailable += earnedRewards;
            delta = effectiveCount;
            if ((program.expiry_policy || 'none') === 'rolling_days') {
              nextExpiresAt = computeMemberExpiryIso(program, at);
            }
          } else {
            if (redeemKind === 'birthday') {
              if (!program.birthday_enabled) {
                throw Object.assign(new Error('Birthday rewards are not enabled for this program.'), { status: 409, code: 'BIRTHDAY_DISABLED' });
              }
              if (!Number.isInteger(card.birthday_month) || !Number.isInteger(card.birthday_day)) {
                throw Object.assign(new Error('Customer has not set their birthday on this card.'), { status: 409, code: 'BIRTHDAY_NOT_SET' });
              }
              const todayStr = localDayString(at, program.time_zone || 'Australia/Sydney');
              const [yr, mm, dd] = todayStr.split('-').map(Number);
              const todayUtc = Date.UTC(yr, mm - 1, dd);
              const bdayThisYear = Date.UTC(yr, card.birthday_month - 1, card.birthday_day);
              const bdayPrevYear = Date.UTC(yr - 1, card.birthday_month - 1, card.birthday_day);
              const bdayNextYear = Date.UTC(yr + 1, card.birthday_month - 1, card.birthday_day);
              const minDiffDays = Math.min(
                Math.abs(todayUtc - bdayThisYear),
                Math.abs(todayUtc - bdayPrevYear),
                Math.abs(todayUtc - bdayNextYear),
              ) / (24 * 60 * 60 * 1000);
              if (minDiffDays > 3) {
                throw Object.assign(new Error('Birthday treat can only be redeemed within 3 days of the customer birthday.'), { status: 409, code: 'NOT_BIRTHDAY_WINDOW' });
              }
              const year = yr;
              if (card.birthday_redeemed_year === year) {
                throw Object.assign(new Error('Birthday reward already redeemed this year.'), { status: 409, code: 'BIRTHDAY_ALREADY_REDEEMED' });
              }
              next = previous;
              delta = 0;
            } else if (redeemKind === 'milestone') {
              const milestoneAt = program.milestone_at ? Number(program.milestone_at) : null;
              const currentCycle = Number(card.rewards_redeemed || 0);
              if (!milestoneAt || previous < milestoneAt) {
                throw Object.assign(new Error('Customer has not reached the milestone stamp yet.'), { status: 409, code: 'MILESTONE_NOT_READY' });
              }
              if (card.milestone_claimed_cycle === currentCycle) {
                throw Object.assign(new Error('Milestone reward already claimed for this card cycle.'), { status: 409, code: 'MILESTONE_ALREADY_CLAIMED' });
              }
              next = previous;
              delta = 0;
              nextMilestoneClaimed = currentCycle;
            } else {
              if (nextRewardsAvailable > 0) {
                nextRewardsAvailable -= 1;
                next = previous;
                delta = -target;
              } else if (previous >= target) {
                next = previous - target;
                delta = -target;
              } else {
                throw Object.assign(new Error('Card has not reached the reward target yet.'), { status: 409, code: 'REWARD_NOT_READY' });
              }
            }
          }

          const evRes = await client.query(
            `INSERT INTO stampies_loyalty.events
             (merchant_id, membership_id, location_id, event_type, delta, request_key, request_digest,
              previous_balance, next_balance, local_day, actor_issuer, actor_subject, method, audit_reason, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             RETURNING id`,
            [
              merchant.id, card.id, locationId, kind, delta, idempotencyKey, reqDigest,
              previous, next, day, oidcIssuer.issuer, ctx.user.id, stampMethod,
              auditReason ? String(auditReason).slice(0, 200) : null, at.toISOString(),
            ],
          );

          // Referral First-Scan Bonus: award both referee and referrer on first real stamp.
          let referralBonusForCard = 0;
          if (isStamp && card.referred_by_membership_id && !card.referral_awarded_at && program.referral_enabled && !card.is_test) {
            const bonus = Math.max(1, Math.min(5, Number(program.referral_bonus_stamps || 1)));
            const refRes = await client.query(
              'SELECT * FROM stampies_loyalty.memberships WHERE id = $1 AND merchant_id = $2 AND status = $3 FOR UPDATE',
              [card.referred_by_membership_id, merchant.id, 'active'],
            );
            if (refRes.rows.length === 1) {
              const referrer = refRes.rows[0];
              const refPrev = Number(referrer.balance);
              const refTotal = refPrev + bonus;
              const refEarned = Math.floor(refTotal / target);
              const refNext = refTotal % target;
              const refNextRewards = Number(referrer.rewards_available || 0) + refEarned;
              const refVer = Number(referrer.source_version || 1) + 1;
              await client.query(
                `UPDATE stampies_loyalty.memberships
                 SET balance = $2, rewards_available = $3, lifetime_stamps = lifetime_stamps + $4, source_version = $5, updated_at = $6
                 WHERE id = $1`,
                [referrer.id, refNext, refNextRewards, bonus, refVer, at.toISOString()],
              );
              await client.query(
                `INSERT INTO stampies_loyalty.events
                 (merchant_id, membership_id, location_id, event_type, delta, request_key, request_digest,
                  previous_balance, next_balance, local_day, actor_issuer, actor_subject, method, audit_reason, created_at)
                 VALUES ($1,$2,$3,'referral',$4,$5,$6,$7,$8,$9,$10,$11,'Staff','Referral bonus',$12)`,
                [
                  merchant.id, referrer.id, locationId, bonus,
                  `ref-r-${card.id.replace(/-/g, '').slice(0, 24)}`,
                  createHash('sha256').update(`ref-r-${card.id}`).digest('hex'),
                  refPrev, refNext, day, oidcIssuer.issuer, ctx.user.id, at.toISOString(),
                ],
              );
              await client.query(
                `INSERT INTO stampies_loyalty.wallet_projection_outbox
                 (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
                 VALUES ($1, $2, $3, $4, 'stamp', $5)`,
                [merchant.id, referrer.id, referrer.pass_id, refVer, `Referral bonus! +${bonus} stamp${bonus === 1 ? '' : 's'}: %@`],
              );
              const cardWithRefTotal = next + bonus;
              const extraRefRewards = Math.floor(cardWithRefTotal / target);
              next = cardWithRefTotal % target;
              nextRewardsAvailable += extraRefRewards;
              earnedRewards += extraRefRewards;
              referralBonusForCard = bonus;
              referralAwarded = true;
            }
          }

          const nextVersion = Number(card.source_version || 1) + 1;
          await client.query(
            `UPDATE stampies_loyalty.memberships
             SET balance = $2,
                 rewards_available = $3,
                 lifetime_stamps = lifetime_stamps + $4,
                 rewards_redeemed = rewards_redeemed + $5,
                 source_version = $6,
                 last_visit_at = $7,
                 total_visits = total_visits + $8,
                 birthday_redeemed_year = COALESCE($9, birthday_redeemed_year),
                 milestone_claimed_cycle = $10,
                 expires_at = $11,
                 referral_awarded_at = CASE WHEN $12 THEN $7 ELSE referral_awarded_at END,
                 updated_at = $7
             WHERE id = $1`,
            [
              card.id,
              next,
              nextRewardsAvailable,
              isStamp ? (effectiveCount + referralBonusForCard) : 0,
              (!isStamp && redeemKind === 'reward') ? 1 : 0,
              nextVersion,
              at.toISOString(),
              isStamp ? 1 : 0,
              (!isStamp && redeemKind === 'birthday') ? Number(localDayString(at, program.time_zone || 'Australia/Sydney').slice(0, 4)) : null,
              nextMilestoneClaimed,
              nextExpiresAt,
              referralAwarded,
            ],
          );

          const changeMsg = isStamp
            ? (nextRewardsAvailable > 0 ? 'Reward ready! %@' : doubleStampApplied ? 'Double stamps! %@' : 'Stamps updated: %@')
            : 'Reward redeemed! %@';
          await client.query(
            `INSERT INTO stampies_loyalty.wallet_projection_outbox
             (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [merchant.id, card.id, card.pass_id, nextVersion, kind, changeMsg],
          );

          await writeAuditLog(client, {
            merchantId: merchant.id,
            actorUserId: ctx.user.id,
            actorRole: merchant.role,
            action: isStamp ? 'loyalty.stamp' : 'loyalty.redeem',
            targetType: 'membership',
            targetId: card.id,
            details: { previous, next, delta, rewardsAvailable: nextRewardsAvailable, doubleStampApplied, referralAwarded, method: stampMethod, kind: redeemKind },
          });

          const state = nextRewardsAvailable > 0
            ? 'reward_ready'
            : derivePassState({ stamps: next, target, expiryIso: program.expiry_iso ?? undefined, todayIso: day });
          return {
            eventId: evRes.rows[0].id,
            duplicate: false,
            balance: next,
            target,
            effectiveCount: isStamp ? effectiveCount : 0,
            earnedRewards,
            rewardsAvailable: nextRewardsAvailable,
            doubleStampApplied,
            referralAwarded,
            rewardAvailable: nextRewardsAvailable > 0 || next >= target,
            state,
            walletQueued: true,
          };
        });

        return jsonResponse({ transaction: txResult });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/loyalty\/passes\/([0-9a-f-]{36})\/void$/i.exec(pathname))) {
        const membershipId = match[1];
        const ctx = await requireAuth(request);
        const body = await readJsonBody(request);
        const reason = cleanText(body.reason || '', 200);
        if (!BUSINESS_ID_RE.test(body.businessId || '') || !reason) {
          return errorResponse(400, 'INVALID_VOID', 'businessId and reason are required.');
        }
        await withTransaction(async (client) => {
          const merchant = await requireMerchantRole(client, ctx.user.id, body.businessId, ['owner', 'admin', 'manager']);
          const memRes = await client.query(
            `UPDATE stampies_loyalty.memberships
             SET status = 'blocked', source_version = source_version + 1, updated_at = $3
             WHERE merchant_id = $1 AND id = $2
             RETURNING id, pass_id, source_version`,
            [merchant.id, membershipId, now().toISOString()],
          );
          if (memRes.rows.length !== 1) {
            throw Object.assign(new Error('Pass not found.'), { status: 404, code: 'PASS_NOT_FOUND' });
          }
          await client.query(
            `INSERT INTO stampies_loyalty.wallet_projection_outbox
             (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
             VALUES ($1, $2, $3, $4, 'void', 'Pass voided')`,
            [merchant.id, membershipId, memRes.rows[0].pass_id, memRes.rows[0].source_version],
          );
          await writeAuditLog(client, {
            merchantId: merchant.id,
            actorUserId: ctx.user.id,
            actorRole: merchant.role,
            action: 'loyalty.pass.voided',
            targetType: 'membership',
            targetId: membershipId,
            details: { reason },
          });
        });
        return jsonResponse({ voided: true });
      }

      // --- 6. Analytics, Customers, Campaigns & Billing ---
      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/analytics$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'viewer']);
        const range = ['7d', '30d', '90d', 'all'].includes(searchParams.get('range')) ? searchParams.get('range') : '30d';
        const locationId = UUID_RE.test(searchParams.get('locationId') || '') ? searchParams.get('locationId') : null;
        const rangeDays = range === '7d' ? 7 : range === '30d' ? 30 : range === '90d' ? 90 : null;
        const sinceIso = rangeDays ? new Date(clock() - rangeDays * 24 * 60 * 60 * 1000).toISOString() : null;

        const eventParams = [merchant.id];
        let eventFilter = 'WHERE e.merchant_id = $1';
        if (sinceIso) {
          eventParams.push(sinceIso);
          eventFilter += ` AND e.created_at >= $${eventParams.length}`;
        }
        if (locationId) {
          eventParams.push(locationId);
          eventFilter += ` AND e.location_id = $${eventParams.length}`;
        }

        const [summaryRes, activeRes, splitRes, seriesRes, recentRes, peakRes, staffRes] = await Promise.all([
          pool.query(
            `SELECT
               COALESCE(SUM(CASE WHEN e.event_type = 'stamp' THEN GREATEST(1, COALESCE(e.delta, e.next_balance - e.previous_balance)) ELSE 0 END), 0)::int AS stamps_given,
               COUNT(*) FILTER (WHERE e.event_type = 'redeem')::int AS redemption_count,
               COUNT(DISTINCT e.membership_id)::int AS unique_visitors
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             ${eventFilter}`,
            eventParams,
          ),
          pool.query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'active')::int AS active_passes,
               COUNT(*) FILTER (WHERE total_visits >= 2)::int AS repeat_visitors,
               COUNT(*) FILTER (WHERE total_visits >= 1)::int AS total_visitors
             FROM stampies_loyalty.memberships
             WHERE merchant_id = $1 AND COALESCE(is_test, false) = false`,
            [merchant.id],
          ),
          pool.query(
            `SELECT e.method, COUNT(*)::int AS total
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             ${eventFilter} AND e.event_type = 'stamp'
             GROUP BY e.method`,
            eventParams,
          ),
          pool.query(
            `SELECT to_char(e.local_day, 'YYYY-MM-DD') AS date,
                    COALESCE(SUM(GREATEST(1, COALESCE(e.delta, e.next_balance - e.previous_balance))), 0)::int AS stamps
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             ${eventFilter} AND e.event_type = 'stamp'
             GROUP BY e.local_day
             ORDER BY e.local_day ASC`,
            eventParams,
          ),
          pool.query(
            `SELECT e.id, e.event_type, e.delta, e.method, e.previous_balance, e.next_balance, e.created_at,
                    e.membership_id, m.pass_id, m.member_code, m.customer_name, l.name AS location_name,
                    u.name AS staff_name
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             JOIN stampies_loyalty.locations AS l ON l.id = e.location_id
             LEFT JOIN stampies_identity.users AS u ON u.id::text = e.actor_subject
             ${eventFilter}
             ORDER BY e.created_at DESC
             LIMIT 20`,
            eventParams,
          ),
          pool.query(
            `SELECT EXTRACT(HOUR FROM e.created_at AT TIME ZONE COALESCE(l.time_zone, 'Australia/Sydney'))::int AS hour,
                    COUNT(*)::int AS stamps
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             JOIN stampies_loyalty.locations AS l ON l.id = e.location_id
             ${eventFilter} AND e.event_type = 'stamp'
             GROUP BY 1
             ORDER BY 1 ASC`,
            eventParams,
          ),
          pool.query(
            `SELECT COALESCE(u.name, 'Staff') AS staff_name, e.actor_subject AS staff_id,
                    COUNT(*) FILTER (WHERE e.event_type = 'stamp')::int AS stamps,
                    COUNT(*) FILTER (WHERE e.event_type = 'redeem')::int AS redemptions
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id AND COALESCE(m.is_test, false) = false
             LEFT JOIN stampies_identity.users AS u ON u.id::text = e.actor_subject
             ${eventFilter} AND e.event_type IN ('stamp', 'redeem')
             GROUP BY 1, 2
             ORDER BY stamps DESC
             LIMIT 10`,
            eventParams,
          ),
        ]);

        const s = summaryRes.rows[0];
        const a = activeRes.rows[0];
        const split = { QR: 0, Staff: 0, NFC: 0 };
        for (const r of splitRes.rows) {
          if (r.method in split) split[r.method] = Number(r.total);
        }
        const peakHours = Array.from({ length: 24 }, (_, hour) => ({ hour, stamps: 0 }));
        for (const r of peakRes.rows) {
          const h = Number(r.hour);
          if (h >= 0 && h < 24) peakHours[h].stamps = Number(r.stamps);
        }
        const repeatRate = Number(a.total_visitors) > 0
          ? Number((Number(a.repeat_visitors) / Number(a.total_visitors)).toFixed(4))
          : 0;
        const redemptionRate = Number(s.stamps_given) > 0
          ? Number((Number(s.redemption_count) / Number(s.stamps_given)).toFixed(4))
          : 0;

        return jsonResponse({
          range,
          stampsGiven: Number(s.stamps_given),
          activePasses: Number(a.active_passes),
          uniqueVisitors: Number(s.unique_visitors),
          repeatRate,
          redemptionCount: Number(s.redemption_count),
          redemptionRate,
          split,
          peakHours,
          staffLeaderboard: staffRes.rows.map((r) => ({
            staffId: r.staff_id,
            staffName: r.staff_name,
            stamps: Number(r.stamps),
            redemptions: Number(r.redemptions),
          })),
          series: seriesRes.rows.map((r) => ({ label: r.date.slice(5), date: r.date, stamps: Number(r.stamps) })),
          recent: recentRes.rows.map((r) => ({
            id: r.id,
            kind: r.event_type,
            type: r.event_type,
            delta: Number(r.delta ?? (Number(r.next_balance) - Number(r.previous_balance))),
            method: r.method,
            membershipId: r.membership_id,
            previousBalance: Number(r.previous_balance),
            nextBalance: Number(r.next_balance),
            passId: r.pass_id,
            memberCode: r.member_code ?? null,
            customerName: r.customer_name || 'Guest',
            locationName: r.location_name,
            staffName: r.staff_name || 'Staff',
            createdAt: new Date(r.created_at).toISOString(),
          })),
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/customers$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
        const q = (searchParams.get('q') || '').trim().toLowerCase().replace(/^#/, '');
        const filter = searchParams.get('filter') || 'all';
        const includeTest = searchParams.get('includeTest') === 'true';
        const params = [merchant.id];
        let where = 'WHERE m.merchant_id = $1';
        if (!includeTest) {
          where += ' AND COALESCE(m.is_test, false) = false';
        }
        if (q) {
          params.push(`%${q}%`);
          where += ` AND (lower(COALESCE(m.customer_name, '')) LIKE $${params.length} OR lower(m.pass_id) LIKE $${params.length} OR lower(COALESCE(m.member_code, '')) LIKE $${params.length} OR lower(COALESCE(m.email, '')) LIKE $${params.length})`;
        }
        if (filter === 'reward-ready') where += ' AND (COALESCE(m.rewards_available, 0) > 0 OR m.balance >= p.target)';
        if (filter === 'lapsed') where += ` AND (m.last_visit_at IS NULL OR m.last_visit_at < now() - make_interval(days => GREATEST(1, COALESCE(p.winback_days, 30))))`;
        if (filter === 'birthdays') where += ` AND m.birthday_month = EXTRACT(MONTH FROM (now() AT TIME ZONE COALESCE(p.time_zone, 'Australia/Sydney')))::int`;
        if (filter === 'opted-in') where += ' AND m.marketing_opt_in = true';
        if (filter === 'vip') where += ' AND m.lifetime_stamps >= p.target';
        if (filter === 'new') where += " AND m.created_at >= now() - interval '7 days'";

        const res = await pool.query(
          `SELECT m.id, m.pass_id, m.member_code, m.customer_name, m.email, m.birthday_month, m.birthday_day,
                  m.marketing_opt_in, m.balance, m.rewards_available, m.lifetime_stamps, m.rewards_redeemed,
                  m.total_visits, m.last_visit_at, m.status, m.is_test, m.expires_at, m.staff_notes, m.created_at,
                  p.target, p.reward_text, p.time_zone, p.expiry_iso
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           ${where}
           ORDER BY m.updated_at DESC
           LIMIT 200`,
          params,
        );
        const nowDate = now();
        return jsonResponse({
          customers: res.rows.map((r) => {
            const tz = r.time_zone || 'Australia/Sydney';
            const bal = Number(r.balance);
            const tgt = Number(r.target);
            const banked = Number(r.rewards_available || 0);
            const computedState = r.status === 'blocked'
              ? 'expired'
              : banked > 0
                ? 'reward_ready'
                : derivePassState({
                    stamps: bal,
                    target: tgt,
                    expiryIso: r.expiry_iso ?? undefined,
                    todayIso: localDayString(nowDate, tz),
                  });
            return {
              id: r.id,
              membershipId: r.id,
              passId: r.pass_id,
              memberCode: r.member_code ?? null,
              customerName: r.customer_name,
              email: r.email,
              birthdayMonth: r.birthday_month,
              birthdayDay: r.birthday_day,
              birthdayToday: isBirthdayTodayInZone(r.birthday_month, r.birthday_day, nowDate, tz),
              marketingOptIn: Boolean(r.marketing_opt_in),
              balance: bal,
              stamps: bal,
              target: tgt,
              rewardsAvailable: banked,
              state: computedState,
              rewardReady: r.status === 'active' && (banked > 0 || bal >= tgt),
              lifetimeStamps: Number(r.lifetime_stamps),
              rewardsRedeemed: Number(r.rewards_redeemed),
              totalVisits: Number(r.total_visits),
              lastVisitAt: r.last_visit_at ? new Date(r.last_visit_at).toISOString() : null,
              expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
              staffNotes: r.staff_notes ?? null,
              isTest: Boolean(r.is_test),
              status: r.status,
            };
          }),
        });
      }

      if (method === 'PATCH' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/customers\/([0-9a-f-]{36})\/notes$/i.exec(pathname))) {
        const [, businessId, membershipId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const body = await readJsonBody(request);
        const notes = body.staffNotes === null || body.staffNotes === '' ? null : cleanText(String(body.staffNotes || ''), 500);
        const res = await pool.query(
          'UPDATE stampies_loyalty.memberships SET staff_notes = $3, updated_at = $4 WHERE merchant_id = $1 AND id = $2 RETURNING id, staff_notes',
          [merchant.id, membershipId, notes, now().toISOString()],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
        return jsonResponse({ membershipId, staffNotes: res.rows[0].staff_notes ?? null });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/customers\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, membershipId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff', 'viewer']);
        const res = await pool.query(
          `SELECT m.*, p.target, p.reward_text, p.time_zone, p.expiry_iso
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           WHERE m.merchant_id = $1 AND m.id = $2`,
          [merchant.id, membershipId],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
        const evs = await pool.query(
          `SELECT e.id, e.event_type, e.delta, e.method, e.previous_balance, e.next_balance, e.audit_reason, e.created_at,
                  l.name AS location_name, u.name AS staff_name
           FROM stampies_loyalty.events AS e
           LEFT JOIN stampies_loyalty.locations AS l ON l.id = e.location_id
           LEFT JOIN stampies_identity.users AS u ON u.id::text = e.actor_subject
           WHERE e.membership_id = $1
           ORDER BY e.created_at DESC
           LIMIT 50`,
          [membershipId],
        );
        const c = res.rows[0];
        const tz = c.time_zone || 'Australia/Sydney';
        const bal = Number(c.balance);
        const tgt = Number(c.target);
        const banked = Number(c.rewards_available || 0);
        const computedState = c.status === 'blocked'
          ? 'expired'
          : banked > 0
            ? 'reward_ready'
            : derivePassState({
                stamps: bal,
                target: tgt,
                expiryIso: c.expiry_iso ?? undefined,
                todayIso: localDayString(now(), tz),
              });
        return jsonResponse({
          customer: {
            id: c.id,
            membershipId: c.id,
            passId: c.pass_id,
            memberCode: c.member_code ?? null,
            customerName: c.customer_name,
            email: c.email,
            birthdayMonth: c.birthday_month,
            birthdayDay: c.birthday_day,
            birthdayToday: isBirthdayTodayInZone(c.birthday_month, c.birthday_day, now(), tz),
            marketingOptIn: Boolean(c.marketing_opt_in),
            balance: bal,
            stamps: bal,
            target: tgt,
            rewardsAvailable: banked,
            state: computedState,
            rewardReady: c.status === 'active' && (banked > 0 || bal >= tgt),
            lifetimeStamps: Number(c.lifetime_stamps),
            rewardsRedeemed: Number(c.rewards_redeemed),
            totalVisits: Number(c.total_visits ?? 0),
            lastVisitAt: c.last_visit_at ? new Date(c.last_visit_at).toISOString() : null,
            expiresAt: c.expires_at ? new Date(c.expires_at).toISOString() : null,
            staffNotes: c.staff_notes ?? null,
            isTest: Boolean(c.is_test),
            status: c.status,
          },
          events: evs.rows.map((e) => ({
            id: e.id,
            kind: e.event_type,
            type: e.event_type,
            method: e.method,
            delta: Number(e.delta ?? (Number(e.next_balance) - Number(e.previous_balance))),
            previousBalance: Number(e.previous_balance),
            nextBalance: Number(e.next_balance),
            locationName: e.location_name || null,
            staffName: e.staff_name || 'Staff',
            reason: e.audit_reason || null,
            auditReason: e.audit_reason || null,
            createdAt: new Date(e.created_at).toISOString(),
          })),
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/campaigns$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'viewer']);
        const res = await pool.query(
          'SELECT * FROM stampies_loyalty.campaigns WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT 50',
          [merchant.id],
        );
        return jsonResponse({
          campaigns: res.rows.map((c) => ({
            id: c.id,
            kind: c.kind,
            message: c.message,
            queued: Number(c.queued_count),
            skippedOptOut: Number(c.skipped_opt_out),
            skippedRateLimit: Number(c.skipped_rate_limit),
            skippedNoChannel: Number(c.skipped_no_channel),
            createdAt: new Date(c.created_at).toISOString(),
          })),
        });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/campaigns\/(winback|send)$/.exec(pathname))) {
        const [, businessId, routeKind] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager']);
        const body = await readJsonBody(request);
        const message = cleanText(body.message, 320);
        if (!message) return errorResponse(400, 'INVALID_CAMPAIGN', 'Campaign message is required.');
        const kind = routeKind === 'winback'
          ? 'winback'
          : (['winback', 'birthday', 'broadcast'].includes(body.kind) ? body.kind : 'broadcast');
        const preferredChannel = ['both', 'wallet', 'email'].includes(body.channel) ? body.channel : 'both';
        const segment = ['all', 'lapsed', 'reward-ready', 'birthdays', 'vip', 'new'].includes(body.segment) ? body.segment : 'all';
        const requestedIds = Array.isArray(body.membershipIds)
          ? body.membershipIds.filter((id) => UUID_RE.test(id))
          : null;

        const result = await withTransaction(async (client) => {
          let segClause = '';
          if (!requestedIds || requestedIds.length === 0) {
            if (segment === 'lapsed') segClause = ' AND (m.last_visit_at IS NULL OR m.last_visit_at < now() - make_interval(days => GREATEST(1, COALESCE(p.winback_days, 30))))';
            if (segment === 'reward-ready') segClause = ' AND (COALESCE(m.rewards_available, 0) > 0 OR m.balance >= p.target)';
            if (segment === 'birthdays') segClause = " AND m.birthday_month = EXTRACT(MONTH FROM (now() AT TIME ZONE COALESCE(p.time_zone, 'Australia/Sydney')))::int";
            if (segment === 'vip') segClause = ' AND m.lifetime_stamps >= p.target';
            if (segment === 'new') segClause = " AND m.created_at >= now() - interval '7 days'";
          }
          const targetsRes = requestedIds && requestedIds.length > 0
            ? await client.query(
                `SELECT m.id, m.pass_id, m.email, m.marketing_opt_in, m.source_version, p.time_zone,
                        EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
                 FROM stampies_loyalty.memberships AS m
                 JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
                 WHERE m.merchant_id = $1 AND m.status = 'active' AND COALESCE(m.is_test, false) = false AND m.id = ANY($2::uuid[])`,
                [merchant.id, requestedIds],
              )
            : await client.query(
                `SELECT m.id, m.pass_id, m.email, m.marketing_opt_in, m.source_version, p.time_zone,
                        EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
                 FROM stampies_loyalty.memberships AS m
                 JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
                 WHERE m.merchant_id = $1 AND m.status = 'active' AND COALESCE(m.is_test, false) = false${segClause}`,
                [merchant.id],
              );

          const campRes = await client.query(
            `INSERT INTO stampies_loyalty.campaigns (merchant_id, kind, message, created_by)
             VALUES ($1, $2, $3, $4) RETURNING id`,
            [merchant.id, kind, message, ctx.user.id],
          );
          const campaignId = campRes.rows[0].id;

          let queued = 0;
          let skippedOptOut = 0;
          let skippedRateLimit = 0;
          let skippedNoChannel = 0;
          const at = now();

          for (const target of targetsRes.rows) {
            if (!target.marketing_opt_in) {
              skippedOptOut += 1;
              continue;
            }
            const day = localDayString(at, target.time_zone || 'Australia/Sydney');
            const alreadyToday = await client.query(
              `SELECT COUNT(*)::int AS total FROM stampies_loyalty.campaign_deliveries
               WHERE membership_id = $1 AND local_day = $2 AND status IN ('queued', 'sent')`,
              [target.id, day],
            );
            if (Number(alreadyToday.rows[0].total) >= 1) {
              skippedRateLimit += 1;
              continue;
            }
            let channel = 'none';
            if (preferredChannel === 'wallet') {
              channel = target.has_wallet ? 'wallet' : 'none';
            } else if (preferredChannel === 'email') {
              channel = target.email ? 'email' : 'none';
            } else {
              channel = target.has_wallet ? 'wallet' : target.email ? 'email' : 'none';
            }
            if (channel === 'none') {
              skippedNoChannel += 1;
              continue;
            }
            await client.query(
              `INSERT INTO stampies_loyalty.campaign_deliveries
               (campaign_id, merchant_id, membership_id, channel, status, local_day, message)
               VALUES ($1, $2, $3, $4, 'queued', $5, $6)`,
              [campaignId, merchant.id, target.id, channel, day, message],
            );
            if (channel === 'wallet') {
              const nextVer = Number(target.source_version || 1) + 1;
              await client.query(
                'UPDATE stampies_loyalty.memberships SET source_version = $2, last_message = $3, updated_at = $4 WHERE id = $1',
                [target.id, nextVer, message.slice(0, 160), at.toISOString()],
              );
              await client.query(
                `INSERT INTO stampies_loyalty.wallet_projection_outbox
                 (merchant_id, membership_id, pass_id, source_version, event_type, change_message)
                 VALUES ($1, $2, $3, $4, 'campaign', $5)`,
                [merchant.id, target.id, target.pass_id, nextVer, message.slice(0, 160)],
              );
            }
            queued += 1;
          }

          await client.query(
            `UPDATE stampies_loyalty.campaigns
             SET queued_count = $2, skipped_opt_out = $3, skipped_rate_limit = $4, skipped_no_channel = $5
             WHERE id = $1`,
            [campaignId, queued, skippedOptOut, skippedRateLimit, skippedNoChannel],
          );
          await writeAuditLog(client, {
            merchantId: merchant.id,
            actorUserId: ctx.user.id,
            actorRole: merchant.role,
            action: `campaign.${kind}.sent`,
            targetType: 'campaign',
            targetId: campaignId,
            details: { kind, segment, channel: preferredChannel, queued, skippedOptOut, skippedRateLimit, skippedNoChannel },
          });
          return { campaignId, kind, queued, skippedOptOut, skippedRateLimit, skippedNoChannel };
        });

        return jsonResponse(result);
      }

      // Billing
      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/billing$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const locCountRes = await pool.query(
          "SELECT COUNT(*)::int AS total FROM stampies_loyalty.locations WHERE merchant_id = $1 AND status = 'active' AND active = true",
          [merchant.id],
        );
        const locationsUsed = Number(locCountRes.rows[0].total);
        const locationQuota = Math.max(1, Number(merchant.location_quota || 1));
        const pricing = calculateSubscriptionPricing({ locations: Math.max(locationQuota, locationsUsed), interval: merchant.billing_interval || 'month' });
        return jsonResponse({
          plan: merchant.plan || 'trial',
          trialEndsAt: merchant.trial_ends_at ? new Date(merchant.trial_ends_at).toISOString() : null,
          locationQuota,
          locationsUsed,
          monthlyAudExGst: pricing.monthlyAudExGst,
          annualAudExGst: pricing.annualAudExGst,
          gstRate: pricing.gstRate,
          monthlyAudIncGst: pricing.monthlyAudIncGst,
          stripeConfigured,
        });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/billing\/checkout$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        if (!stripeConfigured) {
          return errorResponse(503, 'STRIPE_NOT_CONFIGURED', 'Stripe billing is not configured on this server.');
        }
        const body = await readJsonBody(request);
        const interval = body.interval === 'year' ? 'year' : 'month';
        const locations = Math.max(1, Math.min(500, Number(body.locations) || 1));
        const session = await createStripeCheckoutSession({
          secretKey: stripeSecretKey,
          origin: normalizedOrigin,
          businessId,
          merchantId: merchant.id,
          customerEmail: ctx.user.email,
          stripeCustomerId: merchant.stripe_customer_id,
          interval,
          locations,
          fetchImpl,
        });
        return jsonResponse({ checkoutUrl: session.checkoutUrl });
      }

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/billing\/portal$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        if (!stripeConfigured || !merchant.stripe_customer_id) {
          return errorResponse(503, 'STRIPE_NOT_CONFIGURED', 'Stripe billing portal is not available for this merchant.');
        }
        const portal = await createStripePortalSession({
          secretKey: stripeSecretKey,
          origin: normalizedOrigin,
          businessId,
          stripeCustomerId: merchant.stripe_customer_id,
          fetchImpl,
        });
        return jsonResponse({ portalUrl: portal.portalUrl });
      }

      if (method === 'POST' && pathname === '/api/v1/webhooks/stripe') {
        if (!stripeWebhookSecret) {
          return errorResponse(503, 'STRIPE_NOT_CONFIGURED', 'Stripe webhook secret is not configured.');
        }
        const rawBody = await readRawBody(request);
        const sigHeader = request.headers.get('stripe-signature') || '';
        const valid = verifyStripeWebhookSignature({
          rawBody,
          signatureHeader: sigHeader,
          webhookSecret: stripeWebhookSecret,
          nowSeconds: Math.floor(clock() / 1000),
        });
        if (!valid) {
          return errorResponse(400, 'INVALID_STRIPE_SIGNATURE', 'Stripe webhook signature verification failed.');
        }
        const event = JSON.parse(rawBody);
        const obj = event?.data?.object || {};
        if (event.type === 'checkout.session.completed' && UUID_RE.test(obj.client_reference_id || obj.metadata?.merchantId || '')) {
          const merchantId = obj.client_reference_id || obj.metadata.merchantId;
          const locations = Math.max(1, Number(obj.metadata?.locations) || 1);
          const interval = obj.metadata?.interval === 'year' ? 'year' : 'month';
          await pool.query(
            `UPDATE stampies_identity.merchant_profiles
             SET plan = 'active', location_quota = $2, billing_interval = $3,
                 stripe_customer_id = COALESCE($4, stripe_customer_id),
                 stripe_subscription_id = COALESCE($5, stripe_subscription_id),
                 updated_at = $6
             WHERE merchant_id = $1`,
            [merchantId, locations, interval, obj.customer || null, obj.subscription || null, now().toISOString()],
          );
        } else if (event.type === 'customer.subscription.deleted' && obj.id) {
          await pool.query(
            "UPDATE stampies_identity.merchant_profiles SET plan = 'cancelled', updated_at = $2 WHERE stripe_subscription_id = $1",
            [obj.id, now().toISOString()],
          );
        } else if (event.type === 'invoice.payment_failed' && obj.subscription) {
          await pool.query(
            "UPDATE stampies_identity.merchant_profiles SET plan = 'past_due', updated_at = $2 WHERE stripe_subscription_id = $1",
            [obj.subscription, now().toISOString()],
          );
        }
        return jsonResponse({ received: true });
      }

      // --- 7. Platform Super-Admin ---
      if (pathname.startsWith('/api/v1/admin/')) {
        const ctx = await requirePlatformAdmin(request);

        if (method === 'GET' && pathname === '/api/v1/admin/overview') {
          const [mRes, uRes, pRes, eRes, e30Res, oRes, mrrRes] = await Promise.all([
            pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'active')::int AS active FROM stampies_identity.merchants"),
            pool.query("SELECT COUNT(*)::int AS total FROM stampies_identity.users WHERE status = 'active'"),
            pool.query("SELECT COUNT(*)::int AS total FROM stampies_loyalty.memberships WHERE status = 'active'"),
            pool.query("SELECT COUNT(*) FILTER (WHERE event_type = 'stamp')::int AS stamps, COUNT(*) FILTER (WHERE event_type = 'redeem')::int AS redemptions FROM stampies_loyalty.events"),
            pool.query("SELECT COUNT(*) FILTER (WHERE event_type = 'stamp')::int AS stamps30d FROM stampies_loyalty.events WHERE created_at >= now() - interval '30 days'"),
            pool.query("SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending FROM stampies_loyalty.wallet_projection_outbox"),
            pool.query(`SELECT COALESCE(SUM(
              CASE WHEN billing_interval = 'year'
                THEN ROUND((39 + GREATEST(0, COALESCE(location_quota, 1) - 1) * 25) * 0.8)
                ELSE (39 + GREATEST(0, COALESCE(location_quota, 1) - 1) * 25)
              END
            ), 0)::int AS mrr FROM stampies_identity.merchant_profiles WHERE plan = 'active'`),
          ]);
          return jsonResponse({
            merchantsTotal: Number(mRes.rows[0].total),
            totalMerchants: Number(mRes.rows[0].total),
            merchantsActive: Number(mRes.rows[0].active),
            usersActive: Number(uRes.rows[0].total),
            activePasses: Number(pRes.rows[0].total),
            stampsTotal: Number(eRes.rows[0].stamps),
            stamps30d: Number(e30Res.rows[0].stamps30d),
            redemptionsTotal: Number(eRes.rows[0].redemptions),
            mrrAudExGst: Number(mrrRes.rows[0].mrr),
            walletOutboxPending: Number(oRes.rows[0].pending),
          });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/merchants') {
          const q = (searchParams.get('q') || '').trim().toLowerCase();
          const status = searchParams.get('status') || '';
          const params = [];
          const conds = [];
          if (q) {
            params.push(`%${q}%`);
            conds.push(`(lower(m.name) LIKE $${params.length} OR lower(m.business_id) LIKE $${params.length})`);
          }
          if (status === 'trial') {
            conds.push(`mp.plan = 'trial'`);
          } else if (['active', 'suspended', 'closed'].includes(status)) {
            params.push(status);
            conds.push(`m.status = $${params.length}`);
          }
          const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
          const res = await pool.query(
            `SELECT m.id, m.business_id, m.name, m.status, m.created_at,
                    mp.category, mp.plan, mp.trial_ends_at, mp.location_quota, mp.suspended_reason,
                    (SELECT COUNT(*)::int FROM stampies_loyalty.memberships mem WHERE mem.merchant_id = m.id) AS pass_count
             FROM stampies_identity.merchants AS m
             LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
             ${where}
             ORDER BY m.created_at DESC
             LIMIT 200`,
            params,
          );
          return jsonResponse({
            merchants: res.rows.map((r) => ({
              id: r.id,
              businessId: r.business_id,
              name: r.name,
              status: r.status,
              category: r.category,
              plan: r.plan,
              trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null,
              locationQuota: Number(r.location_quota || 1),
              suspendedReason: r.suspended_reason ?? null,
              passCount: Number(r.pass_count),
            })),
          });
        }

        if (method === 'POST' && (match = /^\/api\/v1\/admin\/merchants\/([A-Za-z0-9_-]{1,60})\/(suspend|unsuspend)$/.exec(pathname))) {
          const [, businessId, action] = match;
          const body = await readJsonBody(request);
          const reason = cleanText(body.reason || '', 240);
          if (!reason) return errorResponse(400, 'REASON_REQUIRED', 'Audit reason is required.');
          const nextStatus = action === 'suspend' ? 'suspended' : 'active';
          const res = await pool.query(
            'UPDATE stampies_identity.merchants SET status = $2, updated_at = $3 WHERE business_id = $1 OR id::text = $1 RETURNING id, business_id',
            [businessId, nextStatus, now().toISOString()],
          );
          if (res.rows.length !== 1) return errorResponse(404, 'MERCHANT_NOT_FOUND', 'Merchant not found.');
          await pool.query(
            'UPDATE stampies_identity.merchant_profiles SET suspended_reason = $2, updated_at = $3 WHERE merchant_id = $1',
            [res.rows[0].id, action === 'suspend' ? reason : null, now().toISOString()],
          );
          await writeAuditLog(pool, {
            merchantId: res.rows[0].id,
            actorUserId: ctx.user.id,
            actorRole: 'platform_admin',
            action: `admin.merchant.${action}`,
            targetType: 'merchant',
            targetId: res.rows[0].id,
            details: { reason },
          });
          return jsonResponse({ businessId: res.rows[0].business_id, status: nextStatus });
        }

        if (method === 'POST' && (match = /^\/api\/v1\/admin\/merchants\/([A-Za-z0-9_-]{1,60})\/extend-trial$/.exec(pathname))) {
          const businessId = match[1];
          const body = await readJsonBody(request);
          const days = Number(body.days);
          const reason = cleanText(body.reason || '', 240);
          if (!Number.isInteger(days) || days < 1 || days > 365 || !reason) {
            return errorResponse(400, 'INVALID_EXTENSION', 'days (1-365) and reason are required.');
          }
          const mRes = await pool.query('SELECT id FROM stampies_identity.merchants WHERE business_id = $1 OR id::text = $1', [businessId]);
          if (mRes.rows.length !== 1) return errorResponse(404, 'MERCHANT_NOT_FOUND', 'Merchant not found.');
          const pRes = await pool.query(
            `UPDATE stampies_identity.merchant_profiles
             SET trial_ends_at = GREATEST(trial_ends_at, now()) + ($2 || ' days')::interval, updated_at = $3
             WHERE merchant_id = $1
             RETURNING trial_ends_at`,
            [mRes.rows[0].id, String(days), now().toISOString()],
          );
          await writeAuditLog(pool, {
            merchantId: mRes.rows[0].id,
            actorUserId: ctx.user.id,
            actorRole: 'platform_admin',
            action: 'admin.merchant.extend_trial',
            targetType: 'merchant',
            targetId: mRes.rows[0].id,
            details: { days, reason },
          });
          return jsonResponse({ trialEndsAt: new Date(pRes.rows[0].trial_ends_at).toISOString() });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/wallet-health') {
          const [passes, regs, wakes, outbox] = await Promise.all([
            pool.query('SELECT COUNT(*)::int AS total FROM stampies_wallet.apple_pass'),
            pool.query('SELECT COUNT(*)::int AS total FROM stampies_wallet.apple_registration'),
            pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE failures >= 8)::int AS dead FROM stampies_wallet.apple_wake'),
            pool.query("SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed FROM stampies_loyalty.wallet_projection_outbox"),
          ]);
          return jsonResponse({
            appleEnabled: appleConfigured,
            googleEnabled: googleConfigured,
            apnsEnabled,
            appleCertSerial,
            appleCertExpiresAt,
            applePasses: Number(passes.rows[0].total),
            appleRegistrations: Number(regs.rows[0].total),
            appleWakesQueued: Number(wakes.rows[0].total),
            pendingWakes: Number(wakes.rows[0].total),
            appleWakesDead: Number(wakes.rows[0].dead),
            deadWakes: Number(wakes.rows[0].dead),
            outboxPending: Number(outbox.rows[0].pending),
            outboxFailed: Number(outbox.rows[0].failed),
          });
        }

        if (method === 'POST' && pathname === '/api/v1/admin/wallet/cleanup-dead-wakes') {
          const body = await readJsonBody(request);
          const dryRun = body.dryRun === true;
          const result = await cleanupDeadAppleWakes({ pool, dryRun });
          return jsonResponse(result);
        }

        if (method === 'POST' && pathname === '/api/v1/admin/outbox/retry') {
          const [outboxRes, campRes] = await Promise.all([
            pool.query(
              `UPDATE stampies_loyalty.wallet_projection_outbox
               SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL
               WHERE status = 'failed'
               RETURNING id`,
            ),
            pool.query(
              `UPDATE stampies_loyalty.campaign_deliveries
               SET status = 'queued', error_message = NULL
               WHERE status = 'failed' AND channel = 'email'
               RETURNING id`,
            ),
          ]);
          await writeAuditLog(pool, {
            actorUserId: ctx.user.id,
            actorRole: 'platform_admin',
            action: 'admin.outbox.retry',
            targetType: 'outbox',
            details: { walletRetried: outboxRes.rows.length, emailRetried: campRes.rows.length },
          });
          return jsonResponse({
            walletRetried: outboxRes.rows.length,
            emailRetried: campRes.rows.length,
          });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/fraud') {
          const res = await pool.query(
            `SELECT e.merchant_id, m.business_id, m.name AS business_name, e.membership_id,
                    COUNT(*)::int AS stamps_last_24h, MAX(e.created_at) AS latest_at
             FROM stampies_loyalty.events AS e
             JOIN stampies_identity.merchants AS m ON m.id = e.merchant_id
             WHERE e.event_type = 'stamp' AND e.created_at >= now() - interval '24 hours'
             GROUP BY e.merchant_id, m.business_id, m.name, e.membership_id
             HAVING COUNT(*) >= 5
             ORDER BY stamps_last_24h DESC
             LIMIT 50`,
          );
          const alerts = res.rows.map((r) => ({
            merchantId: r.merchant_id,
            businessId: r.business_id,
            businessName: r.business_name,
            membershipId: r.membership_id,
            stampsLast24h: Number(r.stamps_last_24h),
            reason: `${Number(r.stamps_last_24h)} stamps recorded on one card in 24h`,
            severity: Number(r.stamps_last_24h) >= 10 ? 'high' : 'medium',
            createdAt: new Date(r.latest_at).toISOString(),
          }));
          return jsonResponse({ anomalies: res.rows, alerts });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/dsar') {
          const res = await pool.query(
            `SELECT al.id, al.merchant_id, al.actor_user_id, al.action, al.target_type, al.target_id, al.details, al.created_at,
                    u.email AS actor_email, u.name AS actor_name
             FROM stampies_loyalty.audit_logs AS al
             LEFT JOIN stampies_identity.users AS u ON u.id = al.actor_user_id
             WHERE al.action IN ('account.export', 'account.delete', 'customer.preferences.delete')
             ORDER BY al.created_at DESC
             LIMIT 100`,
          );
          const events = res.rows.map((r) => ({
            id: r.id,
            merchantId: r.merchant_id,
            actorUserId: r.actor_user_id,
            action: r.action,
            kind: r.action,
            subject: r.actor_email || r.actor_name || r.target_id || r.id,
            status: 'completed',
            targetType: r.target_type,
            targetId: r.target_id,
            details: r.details,
            createdAt: new Date(r.created_at).toISOString(),
          }));
          return jsonResponse({ events, requests: events });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/feature-flags') {
          const res = await pool.query('SELECT key, enabled, description, updated_at FROM stampies_identity.feature_flags ORDER BY key ASC');
          return jsonResponse({
            flags: res.rows.map((f) => ({
              key: f.key,
              enabled: Boolean(f.enabled),
              description: f.description,
              updatedAt: new Date(f.updated_at).toISOString(),
            })),
          });
        }

        if (method === 'PATCH' && (match = /^\/api\/v1\/admin\/feature-flags\/([a-z0-9._-]{2,80})$/.exec(pathname))) {
          const key = match[1];
          const body = await readJsonBody(request);
          const reason = cleanText(body.reason || '', 240);
          if (typeof body.enabled !== 'boolean' || !reason) {
            return errorResponse(400, 'INVALID_FLAG', 'enabled (boolean) and reason are required.');
          }
          const res = await pool.query(
            `INSERT INTO stampies_identity.feature_flags (key, enabled, description, updated_by, updated_at)
             VALUES ($1, $2, COALESCE($3, ''), $4, $5)
             ON CONFLICT (key)
             DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
             RETURNING key, enabled, description, updated_at`,
            [key, body.enabled, body.description ?? '', ctx.user.id, now().toISOString()],
          );
          await writeAuditLog(pool, {
            actorUserId: ctx.user.id,
            actorRole: 'platform_admin',
            action: 'admin.feature_flag.updated',
            targetType: 'feature_flag',
            targetId: key,
            details: { enabled: body.enabled, reason },
          });
          return jsonResponse({
            flag: {
              key: res.rows[0].key,
              enabled: Boolean(res.rows[0].enabled),
              description: res.rows[0].description,
              updatedAt: new Date(res.rows[0].updated_at).toISOString(),
            },
          });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/audit-logs') {
          const limit = Math.max(1, Math.min(200, Number(searchParams.get('limit')) || 100));
          const res = await pool.query(
            `SELECT al.id, al.merchant_id, al.actor_user_id, al.actor_role, al.action, al.target_type, al.target_id, al.details, al.created_at,
                    u.email AS actor_email, u.name AS actor_name
             FROM stampies_loyalty.audit_logs AS al
             LEFT JOIN stampies_identity.users AS u ON u.id = al.actor_user_id
             ORDER BY al.created_at DESC
             LIMIT $1`,
            [limit],
          );
          return jsonResponse({
            logs: res.rows.map((r) => ({
              id: r.id,
              merchantId: r.merchant_id,
              actorUserId: r.actor_user_id,
              actorEmail: r.actor_email || r.actor_name || r.actor_user_id || 'System',
              actorName: r.actor_name || r.actor_email || 'System',
              actorRole: r.actor_role,
              action: r.action,
              targetType: r.target_type,
              targetId: r.target_id,
              reason: r.details?.reason ?? null,
              details: r.details,
              createdAt: new Date(r.created_at).toISOString(),
            })),
          });
        }
      }

      // --- 8. Server-Side Rendered Customer Portal (Zero Loading Placeholders) ---
      if (method === 'GET' || method === 'HEAD') {
        const isHead = method === 'HEAD';
        const htmlHeaders = buildSecurityHeaders({
          apiBase: normalizedOrigin,
          contentType: 'text/html; charset=utf-8',
          cacheControl: 'private, no-store',
        });

        const ssrEnrollMatch = pathname.match(/^\/p\/([^/]+)\/?$/);
        if (ssrEnrollMatch) {
          let publicCode = ssrEnrollMatch[1];
          try { publicCode = decodeURIComponent(publicCode); } catch { /* keep raw */ }
          const res = await pool.query(
            `SELECT p.*, m.business_id, m.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
             FROM stampies_loyalty.programs AS p
             JOIN stampies_identity.merchants AS m ON m.id = p.merchant_id
             LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = m.id
             WHERE p.public_code = $1 AND p.status = 'active' AND m.status = 'active'`,
            [publicCode],
          );
          if (res.rows.length !== 1) {
            const notFoundHtml = renderPortalNotFoundPage({
              heading: 'Loyalty program unavailable',
              message: 'This loyalty program is not active or the QR link is no longer valid.',
              apiBase: normalizedOrigin,
            });
            return new Response(isHead ? null : notFoundHtml, { status: 404, headers: htmlHeaders });
          }
          const row = res.rows[0];
          const initialData = {
            program: formatProgram(row, normalizedOrigin, row.business_name, row.business_id),
            business: {
              name: row.business_name,
              category: row.category ?? 'cafe',
              logoUrl: row.logo_url ?? row.merchant_logo_url ?? null,
            },
            wallets: { apple: appleConfigured, google: googleConfigured },
          };
          const html = renderEnrollPage({ publicCode, apiBase: normalizedOrigin, initialData });
          return new Response(isHead ? null : html, { status: 200, headers: htmlHeaders });
        }

        const ssrPrefMatch = pathname.match(/^\/card\/([^/]+)\/preferences\/?$/);
        if (ssrPrefMatch) {
          let passToken = ssrPrefMatch[1];
          try { passToken = decodeURIComponent(passToken); } catch { /* keep raw */ }
          const res = await pool.query(
            `SELECT m.customer_name, m.birthday_month, m.birthday_day, m.email, m.marketing_opt_in,
                    mer.name AS business_name
             FROM stampies_loyalty.memberships AS m
             JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
             WHERE m.preference_token_hash = $1 AND m.status = 'active'`,
            [hashToken(passToken)],
          );
          if (res.rows.length !== 1) {
            const notFoundHtml = renderPortalNotFoundPage({
              heading: 'Loyalty pass not found',
              message: 'This pass link is invalid or the pass has already been deleted.',
              apiBase: normalizedOrigin,
            });
            return new Response(isHead ? null : notFoundHtml, { status: 404, headers: htmlHeaders });
          }
          const r = res.rows[0];
          const initialData = {
            customerName: r.customer_name ?? null,
            birthdayMonth: r.birthday_month ?? null,
            birthdayDay: r.birthday_day ?? null,
            email: r.email ?? null,
            marketingOptIn: Boolean(r.marketing_opt_in),
            businessName: r.business_name,
          };
          const html = renderPreferencesPage({ passToken, apiBase: normalizedOrigin, initialData });
          return new Response(isHead ? null : html, { status: 200, headers: htmlHeaders });
        }

        const ssrCardMatch = pathname.match(/^\/card\/([^/]+)\/?$/);
        if (ssrCardMatch) {
          let passToken = ssrCardMatch[1];
          try { passToken = decodeURIComponent(passToken); } catch { /* keep raw */ }
          const res = await pool.query(
            `SELECT m.*, m.id AS membership_id, m.status AS membership_status,
                    p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
                    p.logo_url AS program_logo_url, p.menu_url, p.feedback_url,
                    p.custom_link_label, p.custom_link_url, p.wifi_ssid, p.wifi_password, p.expiry_iso,
                    mer.business_id, mer.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url,
                    EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
             FROM stampies_loyalty.memberships AS m
             JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
             JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
             LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = mer.id
             WHERE m.preference_token_hash = $1 AND m.status IN ('active', 'blocked')`,
            [hashToken(passToken)],
          );
          if (res.rows.length !== 1) {
            const notFoundHtml = renderPortalNotFoundPage({
              heading: 'Loyalty card not found',
              message: 'This loyalty pass link is invalid or the pass has been deleted.',
              apiBase: normalizedOrigin,
            });
            return new Response(isHead ? null : notFoundHtml, { status: 404, headers: htmlHeaders });
          }
          const row = res.rows[0];
          const grants = row.membership_status === 'active'
            ? await mintWalletGrants(row.membership_id, row.pass_id)
            : {};
          const card = formatCustomerCard(row, now());
          const qrSvg = renderQrSvg(card.passId, `Pass QR code ${card.passId}`);
          const html = renderCardPage({
            passToken,
            apiBase: normalizedOrigin,
            initialData: { card, ...grants },
            qrSvg,
          });
          return new Response(isHead ? null : html, { status: 200, headers: htmlHeaders });
        }

        // --- 9. Web Surfaces HTML Router ---
        const webRes = await webRouter(request);
        if (webRes) return webRes;
      }

      return errorResponse(404, 'NOT_FOUND', 'Route not found.');
    } catch (err) {
      if (err && typeof err.status === 'number' && typeof err.code === 'string') {
        return errorResponse(err.status, err.code, err.message, err.details);
      }
      log(`Unhandled API error on ${method} ${pathname}: ${err?.message || 'unknown'}`);
      return errorResponse(500, 'INTERNAL_ERROR', 'Internal server error.');
    }
  }

  // Node HTTP server wrapper forwarding into handleRequest.
  const server = createServer(async (req, res) => {
    try {
      const targetUrl = new URL(req.url || '/', normalizedOrigin);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (v !== undefined) {
          headers.set(k, v);
        }
      }
      let body;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks = [];
        let total = 0;
        for await (const chunk of req) {
          total += chunk.length;
          if (total > MAX_BODY_BYTES) {
            res.writeHead(413, JSON_HEADERS);
            res.end(JSON.stringify({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large.' } }));
            return;
          }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      const fetchReq = new Request(targetUrl.toString(), {
        method: req.method,
        headers,
        body,
      });
      const fetchRes = await handleRequest(fetchReq);
      const outHeaders = {};
      fetchRes.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(fetchRes.status, outHeaders);
      const resBuf = Buffer.from(await fetchRes.arrayBuffer());
      res.end(resBuf);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, JSON_HEADERS);
      }
      res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } }));
    }
  });

  async function close() {
    await outboxWorker.stop();
    if (walletService && typeof walletService.close === 'function') {
      await walletService.close();
    }
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  return Object.freeze({
    server,
    handleRequest,
    oidcIssuer,
    walletService,
    outboxWorker,
    close,
  });
}
