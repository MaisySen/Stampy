// Unified Stampies Production Platform Server (Milestones M2 + M3).
// Implements docs/API_CONTRACT.md, mounts Apple/Google Wallet + PassKit /v1/*,
// mounts Web Surfaces router, and enforces least-privilege & atomic Postgres invariants.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { derivePassState } from '../../src/lib/pass.ts';
import { createWebRouter } from '../../web/router.mjs';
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
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{8,100}$/;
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
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    status: row.status,
    role: row.role ?? undefined,
    category: row.category ?? 'cafe',
    logoUrl: row.logo_url ?? null,
    plan: row.plan ?? 'trial',
    trialEndsAt: row.trial_ends_at ? new Date(row.trial_ends_at).toISOString() : null,
  };
}

function formatLocation(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address ?? '',
    lat: row.latitude ?? null,
    lng: row.longitude ?? null,
    timeZone: row.time_zone ?? 'Australia/Sydney',
    active: row.active ?? row.status === 'active',
    status: row.status,
  };
}

function formatProgram(row, origin) {
  return {
    id: row.id,
    publicCode: row.public_code,
    rewardText: row.reward_text,
    target: Number(row.target),
    dailyLimit: Number(row.daily_limit),
    cooldownSeconds: Number(row.cooldown_seconds),
    timeZone: row.time_zone,
    status: row.status,
    brandColor: row.brand_color ?? '#1F2937',
    coverStyle: row.cover_style ?? 'classic',
    logoUrl: row.logo_url ?? null,
    menuUrl: row.menu_url ?? null,
    feedbackUrl: row.feedback_url ?? null,
    customLinkLabel: row.custom_link_label ?? null,
    customLinkUrl: row.custom_link_url ?? null,
    geofenceEnabled: Boolean(row.geofence_enabled),
    geofenceMessage: row.geofence_message ?? null,
    birthdayEnabled: Boolean(row.birthday_enabled),
    birthdayReward: row.birthday_reward ?? null,
    winbackEnabled: Boolean(row.winback_enabled),
    winbackDays: Number(row.winback_days ?? 30),
    expiryIso: row.expiry_iso ?? null,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    shareUrl: `${origin}/p/${row.public_code}`,
  };
}

function formatCustomerCard(row, nowDate) {
  const todayIso = localDayString(nowDate, row.time_zone || 'Australia/Sydney');
  const state = derivePassState({
    stamps: Number(row.balance),
    target: Number(row.target),
    redeemed: false,
    expiryIso: row.expiry_iso ?? undefined,
    todayIso,
  });
  return {
    membershipId: row.membership_id ?? row.id,
    passId: row.pass_id,
    businessName: row.business_name,
    businessCategory: row.category ?? 'cafe',
    logoUrl: row.program_logo_url ?? row.merchant_logo_url ?? null,
    rewardText: row.reward_text,
    balance: Number(row.balance),
    target: Number(row.target),
    stampsLeft: Math.max(0, Number(row.target) - Number(row.balance)),
    lifetimeStamps: Number(row.lifetime_stamps ?? 0),
    rewardsRedeemed: Number(row.rewards_redeemed ?? 0),
    state,
    status: row.membership_status ?? row.status,
    brandColor: row.brand_color ?? '#1F2937',
    coverStyle: row.cover_style ?? 'classic',
    customerName: row.customer_name ?? null,
    marketingOptIn: Boolean(row.marketing_opt_in),
    menuUrl: row.menu_url ?? null,
    feedbackUrl: row.feedback_url ?? null,
    customLinkLabel: row.custom_link_label ?? null,
    customLinkUrl: row.custom_link_url ?? null,
    expiryIso: row.expiry_iso ?? null,
  };
}

export async function createPlatformServer({
  pool,
  origin,
  oidc = {},
  wallet = {},
  stripe = {},
  now = () => new Date(),
  clock = () => now().getTime(),
  fetchImpl = globalThis.fetch,
  onPasswordReset = null,
  log = () => {},
} = {}) {
  if (typeof pool?.query !== 'function' || typeof pool?.connect !== 'function') {
    throw new Error('Platform server requires a PostgreSQL pool.');
  }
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
      `SELECT m.id AS membership_id, m.merchant_id, m.pass_id, m.balance, m.source_version,
              m.status AS membership_status,
              p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
              p.menu_url, p.feedback_url, p.custom_link_label, p.custom_link_url,
              p.geofence_enabled, p.geofence_message, p.expiry_iso,
              mer.name AS business_name
       FROM stampies_loyalty.memberships AS m
       JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
       JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
       WHERE m.pass_id = $1 AND m.status = 'active' AND mer.status = 'active'`,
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
    const firstLoc = locations[0];
    const safeTarget = Math.min(12, Math.max(4, Number(row.target)));
    const safeStamps = Math.min(safeTarget, Math.max(0, Number(row.balance)));
    const record = {
      passId: row.pass_id,
      timeZone: row.time_zone || 'Australia/Sydney',
      stamps: safeStamps,
      redeemed: false,
      program: {
        businessName: String(row.business_name).slice(0, 60),
        reward: String(row.reward_text).slice(0, 160),
        target: safeTarget,
        brandColor: HEX_COLOR_RE.test(row.brand_color || '') ? row.brand_color : '#1F2937',
        cover: String(row.cover_style || 'classic').slice(0, 64),
        barcodeValue: row.pass_id,
        ...(firstLoc ? { latitude: firstLoc.latitude, longitude: firstLoc.longitude } : {}),
        ...(row.expiry_iso ? { expiryIso: row.expiry_iso } : {}),
      },
      ...(row.geofence_enabled && locations.length > 0 ? { locations } : {}),
      backLinks: {
        menuUrl: row.menu_url || undefined,
        feedbackUrl: row.feedback_url || undefined,
        customLinkLabel: row.custom_link_label || undefined,
        customLinkUrl: row.custom_link_url || undefined,
        preferencesUrl: `${normalizedOrigin}/p/${row.pass_id}`,
      },
      changeMessage: safeStamps >= safeTarget ? 'Reward ready! %@' : 'Stamps updated: %@',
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
  const stripeSecretKey = stripe.secretKey || '';
  const stripeWebhookSecret = stripe.webhookSecret || '';
  const stripeConfigured = Boolean(stripeSecretKey);

  const outboxWorker = createWalletOutboxWorker({ pool, walletService, log });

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
            const tokens = await issueSessionTokens(client, userRow, false);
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
        const tokens = await withTransaction((client) =>
          issueSessionTokens(client, userRow, Boolean(userRow.is_platform_admin)),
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
      if (method === 'GET' && (match = /^\/api\/v1\/public\/programs\/([A-Za-z0-9_-]{8,64})$/.exec(pathname))) {
        const publicCode = match[1];
        const res = await pool.query(
          `SELECT p.*, m.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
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
          program: formatProgram(row, normalizedOrigin),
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
        const customerName = body.customerName ? cleanText(body.customerName, 120) : null;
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
          const passId = 'stp_' + randomUUID().replaceAll('-', '');
          const passToken = randomBytes(32).toString('base64url');
          const tokenHash = hashToken(passToken);
          const memRes = await client.query(
            `INSERT INTO stampies_loyalty.memberships
             (merchant_id, program_id, pass_id, customer_name, birthday_month, birthday_day, email, marketing_opt_in, preference_token_hash, source_version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)
             RETURNING *`,
            [prog.merchant_id, prog.id, passId, customerName, birthdayMonth, birthdayDay, email, marketingOptIn, tokenHash],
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
        }, now());
        return jsonResponse({
          passId: enrolled.passId,
          passToken: enrolled.passToken,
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
                  p.custom_link_label, p.custom_link_url, p.expiry_iso,
                  mer.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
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
          const trialEnds = new Date(clock() + 14 * 24 * 60 * 60 * 1000).toISOString();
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
            program: formatProgram(pRes.rows[0], normalizedOrigin),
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
            programs: progs.rows.map((p) => formatProgram(p, normalizedOrigin)),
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
          const timeZone = body.timeZone || 'Australia/Sydney';
          if (!name || !isValidTimeZone(timeZone)) {
            return errorResponse(400, 'INVALID_LOCATION', 'Valid location name and timezone are required.');
          }
          const code = `${slugify(name)}-${randomBytes(2).toString('hex')}`;
          const res = await pool.query(
            `INSERT INTO stampies_loyalty.locations (merchant_id, code, name, address, latitude, longitude, time_zone, active, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true, 'active') RETURNING *`,
            [merchant.id, code, name, address, Number.isFinite(body.lat) ? body.lat : null, Number.isFinite(body.lng) ? body.lng : null, timeZone],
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
               latitude = COALESCE($5, latitude),
               longitude = COALESCE($6, longitude),
               time_zone = COALESCE($7, time_zone),
               active = COALESCE($8, active),
               status = CASE WHEN $8 IS FALSE THEN 'suspended' WHEN $8 IS TRUE THEN 'active' ELSE status END,
               updated_at = $9
           WHERE merchant_id = $1 AND id = $2
           RETURNING *`,
          [
            merchant.id,
            locationId,
            body.name ? cleanText(body.name, 160) : null,
            body.address !== undefined ? String(body.address).slice(0, 240) : null,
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
            `SELECT u.id, u.name, u.email, mm.role, mm.status, (sp.user_id IS NOT NULL) AS has_pin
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
            name: m.name,
            email: m.email,
            role: m.role,
            status: m.status,
            hasPin: Boolean(m.has_pin),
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
        return jsonResponse({
          invite: {
            id: res.rows[0].id,
            email: res.rows[0].email,
            name: res.rows[0].name,
            role: res.rows[0].role,
            expiresAt: new Date(res.rows[0].expires_at).toISOString(),
          },
          inviteToken: rawToken,
          inviteUrl: `${normalizedOrigin}/app/invite/${rawToken}`,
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
        const targetUserId = UUID_RE.test(body.userId || '') ? body.userId : ctx.user.id;
        const result = await withTransaction(async (client) => {
          const pinRes = await client.query(
            `SELECT sp.user_id, sp.pin_hash, sp.failed_attempts, sp.locked_until, u.name, mm.role
             FROM stampies_identity.staff_pins AS sp
             JOIN stampies_identity.users AS u ON u.id = sp.user_id
             JOIN stampies_identity.merchant_memberships AS mm
               ON mm.merchant_id = sp.merchant_id AND mm.issuer = $3 AND mm.subject = sp.user_id::text
             WHERE sp.merchant_id = $1 AND sp.user_id = $2 AND mm.status = 'active'
             FOR UPDATE`,
            [merchant.id, targetUserId, oidcIssuer.issuer],
          );
          const row = pinRes.rows[0];
          if (!row) {
            return { status: 404, code: 'PIN_NOT_SET', message: 'No PIN configured for this staff member.' };
          }
          const nowMs = clock();
          if (row.locked_until && new Date(row.locked_until).getTime() > nowMs) {
            return { status: 429, code: 'PIN_LOCKED', message: 'PIN is temporarily locked due to failed attempts.' };
          }
          if (verifyPin(pin, row.pin_hash)) {
            await client.query(
              'UPDATE stampies_identity.staff_pins SET failed_attempts = 0, locked_until = NULL, updated_at = $3 WHERE merchant_id = $1 AND user_id = $2',
              [merchant.id, targetUserId, now().toISOString()],
            );
            return {
              status: 200,
              body: { verified: true, member: { id: row.user_id, name: row.name, role: row.role } },
            };
          }
          const nextAttempts = Number(row.failed_attempts) + 1;
          const lockUntil = nextAttempts >= PIN_MAX_ATTEMPTS
            ? new Date(nowMs + PIN_LOCKOUT_SECONDS * 1000).toISOString()
            : null;
          await client.query(
            'UPDATE stampies_identity.staff_pins SET failed_attempts = $3, locked_until = $4, updated_at = $5 WHERE merchant_id = $1 AND user_id = $2',
            [merchant.id, targetUserId, nextAttempts, lockUntil, now().toISOString()],
          );
          if (lockUntil) {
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
          return jsonResponse({ programs: progs.rows.map((p) => formatProgram(p, normalizedOrigin)) });
        }
        if (method === 'POST') {
          const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
          const body = await readJsonBody(request);
          const rewardText = cleanText(body.rewardText, 200);
          const target = Number(body.target);
          const dailyLimit = body.dailyLimit !== undefined ? Number(body.dailyLimit) : 1;
          const cooldownSeconds = body.cooldownSeconds !== undefined ? Number(body.cooldownSeconds) : 60;
          const timeZone = body.timeZone || 'Australia/Sydney';
          const brandColor = body.brandColor && HEX_COLOR_RE.test(body.brandColor) ? body.brandColor : '#1F2937';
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
          return jsonResponse({ program: formatProgram(res.rows[0], normalizedOrigin) }, 201);
        }
      }

      if (method === 'PATCH' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/programs\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, programId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin']);
        const body = await readJsonBody(request);
        const res = await pool.query(
          `UPDATE stampies_loyalty.programs
           SET reward_text = COALESCE($3, reward_text),
               target = COALESCE($4, target),
               daily_limit = COALESCE($5, daily_limit),
               cooldown_seconds = COALESCE($6, cooldown_seconds),
               brand_color = COALESCE($7, brand_color),
               cover_style = COALESCE($8, cover_style),
               logo_url = COALESCE($9, logo_url),
               menu_url = COALESCE($10, menu_url),
               feedback_url = COALESCE($11, feedback_url),
               custom_link_label = COALESCE($12, custom_link_label),
               custom_link_url = COALESCE($13, custom_link_url),
               geofence_enabled = COALESCE($14, geofence_enabled),
               geofence_message = COALESCE($15, geofence_message),
               birthday_enabled = COALESCE($16, birthday_enabled),
               birthday_reward = COALESCE($17, birthday_reward),
               winback_enabled = COALESCE($18, winback_enabled),
               winback_days = COALESCE($19, winback_days),
               expiry_iso = COALESCE($20, expiry_iso),
               updated_at = $21
           WHERE merchant_id = $1 AND id = $2
           RETURNING *`,
          [
            merchant.id,
            programId,
            body.rewardText ? cleanText(body.rewardText, 200) : null,
            Number.isInteger(body.target) && body.target >= 1 && body.target <= 100 ? body.target : null,
            Number.isInteger(body.dailyLimit) && body.dailyLimit >= 1 && body.dailyLimit <= 20 ? body.dailyLimit : null,
            Number.isInteger(body.cooldownSeconds) && body.cooldownSeconds >= 0 && body.cooldownSeconds <= 86400 ? body.cooldownSeconds : null,
            body.brandColor && HEX_COLOR_RE.test(body.brandColor) ? body.brandColor : null,
            body.coverStyle ? cleanText(body.coverStyle, 64) : null,
            body.logoUrl ?? null,
            body.menuUrl ?? null,
            body.feedbackUrl ?? null,
            body.customLinkLabel ?? null,
            body.customLinkUrl ?? null,
            typeof body.geofenceEnabled === 'boolean' ? body.geofenceEnabled : null,
            body.geofenceMessage ?? null,
            typeof body.birthdayEnabled === 'boolean' ? body.birthdayEnabled : null,
            body.birthdayReward ?? null,
            typeof body.winbackEnabled === 'boolean' ? body.winbackEnabled : null,
            Number.isInteger(body.winbackDays) ? body.winbackDays : null,
            body.expiryIso ?? null,
            now().toISOString(),
          ],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        return jsonResponse({ program: formatProgram(res.rows[0], normalizedOrigin) });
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
        const program = formatProgram(res.rows[0], normalizedOrigin);
        return jsonResponse({ program, shareUrl: program.shareUrl });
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
          'SELECT public_code FROM stampies_loyalty.programs WHERE id = $1 AND merchant_id = $2',
          [programId, merchant.id],
        );
        if (progRes.rows.length !== 1) return errorResponse(404, 'PROGRAM_NOT_FOUND', 'Program not found.');
        const code = randomBytes(18).toString('base64url');
        const expiresAt = new Date(clock() + COUNTER_QR_TTL_MS).toISOString();
        await pool.query(
          `INSERT INTO stampies_loyalty.dynamic_counter_codes (code, merchant_id, location_id, program_id, kind, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [code, merchant.id, locationId, programId, kind, expiresAt],
        );
        return jsonResponse({
          code,
          url: `${normalizedOrigin}/p/${progRes.rows[0].public_code}?qr=${code}`,
          expiresAt,
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/audit-logs$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager']);
        const limit = Math.max(1, Math.min(200, Number(searchParams.get('limit')) || 50));
        const res = await pool.query(
          `SELECT id, actor_user_id, actor_role, action, target_type, target_id, details, created_at
           FROM stampies_loyalty.audit_logs
           WHERE merchant_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [merchant.id, limit],
        );
        return jsonResponse({
          logs: res.rows.map((r) => ({
            id: r.id,
            actorUserId: r.actor_user_id,
            actorRole: r.actor_role,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            details: r.details,
            createdAt: new Date(r.created_at).toISOString(),
          })),
        });
      }

      // --- 5. Loyalty Counter Transactions ---
      if (method === 'GET' && (match = /^\/api\/v1\/loyalty\/passes\/([A-Za-z0-9_-]{8,80})$/.exec(pathname))) {
        const passLookup = match[1];
        const businessId = searchParams.get('businessId') || '';
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'staff']);
        const byUuid = UUID_RE.test(passLookup);
        const res = await pool.query(
          `SELECT m.*, m.id AS membership_id, m.status AS membership_status,
                  p.reward_text, p.target, p.time_zone, p.brand_color, p.cover_style,
                  p.logo_url AS program_logo_url, p.menu_url, p.feedback_url,
                  p.custom_link_label, p.custom_link_url, p.expiry_iso,
                  mer.name AS business_name, mp.category, mp.logo_url AS merchant_logo_url
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           JOIN stampies_identity.merchants AS mer ON mer.id = m.merchant_id
           LEFT JOIN stampies_identity.merchant_profiles AS mp ON mp.merchant_id = mer.id
           WHERE m.merchant_id = $1 AND ${byUuid ? 'm.id = $2' : 'm.pass_id = $2'}`,
          [merchant.id, passLookup],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'PASS_NOT_FOUND', 'Pass not found.');
        return jsonResponse({ pass: formatCustomerCard(res.rows[0], now()) });
      }

      if (method === 'POST' && (pathname === '/api/v1/loyalty/stamps' || pathname === '/api/v1/loyalty/redemptions')) {
        const isStamp = pathname.endsWith('/stamps');
        const ctx = await requireAuth(request);
        const idempotencyKey = request.headers.get('idempotency-key') || '';
        if (!IDEMPOTENCY_RE.test(idempotencyKey)) {
          return errorResponse(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key header (8-100 URL-safe chars) is required.');
        }
        const body = await readJsonBody(request);
        const { businessId, membershipId, passId, locationId, auditReason } = body;
        const stampMethod = body.method && ['QR', 'Staff', 'NFC'].includes(body.method) ? body.method : 'QR';
        const stampCount = isStamp ? (body.count !== undefined ? Number(body.count) : 1) : 1;
        const redeemKind = !isStamp && body.kind === 'birthday' ? 'birthday' : 'reward';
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
            : 'SELECT * FROM stampies_loyalty.memberships WHERE merchant_id = $1 AND pass_id = $2 FOR UPDATE';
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
            'SELECT id, event_type, request_digest, next_balance FROM stampies_loyalty.events WHERE membership_id = $1 AND request_key = $2',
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
            const state = derivePassState({ stamps: bal, target: Number(program.target), expiryIso: program.expiry_iso ?? undefined, todayIso: day });
            return {
              eventId: ev.id,
              duplicate: true,
              balance: bal,
              target: Number(program.target),
              rewardAvailable: bal >= Number(program.target),
              state,
              walletQueued: false,
            };
          }

          const previous = Number(card.balance);
          const target = Number(program.target);
          let next;
          if (isStamp) {
            if (previous >= target) {
              throw Object.assign(new Error('Reward is ready and must be redeemed before stamping again.'), { status: 409, code: 'REWARD_READY' });
            }
            const dailyRes = await client.query(
              "SELECT COUNT(*)::int AS total FROM stampies_loyalty.events WHERE membership_id = $1 AND event_type = 'stamp' AND local_day = $2",
              [card.id, day],
            );
            if (Number(dailyRes.rows[0].total) >= Number(program.daily_limit)) {
              throw Object.assign(new Error('Daily stamp limit reached for this card.'), { status: 429, code: 'DAILY_LIMIT' });
            }
            const recentRes = await client.query(
              "SELECT created_at FROM stampies_loyalty.events WHERE membership_id = $1 AND event_type = 'stamp' ORDER BY created_at DESC LIMIT 1",
              [card.id],
            );
            if (recentRes.rows.length === 1) {
              const elapsedMs = at.getTime() - new Date(recentRes.rows[0].created_at).getTime();
              if (elapsedMs < Number(program.cooldown_seconds) * 1000) {
                throw Object.assign(new Error('Stamp cooldown is active.'), { status: 429, code: 'COOLDOWN' });
              }
            }
            next = Math.min(target, previous + stampCount);
          } else {
            if (redeemKind === 'birthday') {
              if (!program.birthday_enabled) {
                throw Object.assign(new Error('Birthday rewards are not enabled for this program.'), { status: 409, code: 'BIRTHDAY_DISABLED' });
              }
              const year = at.getUTCFullYear();
              if (card.birthday_redeemed_year === year) {
                throw Object.assign(new Error('Birthday reward already redeemed this year.'), { status: 409, code: 'BIRTHDAY_ALREADY_REDEEMED' });
              }
              next = previous;
            } else {
              if (previous < target) {
                throw Object.assign(new Error('Card has not reached the reward target yet.'), { status: 409, code: 'REWARD_NOT_READY' });
              }
              next = 0;
            }
          }

          const evRes = await client.query(
            `INSERT INTO stampies_loyalty.events
             (merchant_id, membership_id, location_id, event_type, request_key, request_digest,
              previous_balance, next_balance, local_day, actor_issuer, actor_subject, method, audit_reason, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING id`,
            [
              merchant.id, card.id, locationId, kind, idempotencyKey, reqDigest,
              previous, next, day, oidcIssuer.issuer, ctx.user.id, stampMethod,
              auditReason ? String(auditReason).slice(0, 200) : null, at.toISOString(),
            ],
          );

          const nextVersion = Number(card.source_version || 1) + 1;
          await client.query(
            `UPDATE stampies_loyalty.memberships
             SET balance = $2,
                 lifetime_stamps = lifetime_stamps + $3,
                 rewards_redeemed = rewards_redeemed + $4,
                 source_version = $5,
                 last_visit_at = $6,
                 total_visits = total_visits + $7,
                 birthday_redeemed_year = COALESCE($8, birthday_redeemed_year),
                 updated_at = $6
             WHERE id = $1`,
            [
              card.id,
              next,
              isStamp ? (next - previous) : 0,
              !isStamp ? 1 : 0,
              nextVersion,
              at.toISOString(),
              isStamp ? 1 : 0,
              (!isStamp && redeemKind === 'birthday') ? at.getUTCFullYear() : null,
            ],
          );

          const changeMsg = isStamp
            ? (next >= target ? 'Reward ready! %@' : 'Stamps updated: %@')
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
            details: { previous, next, method: stampMethod, kind: redeemKind },
          });

          const state = derivePassState({ stamps: next, target, expiryIso: program.expiry_iso ?? undefined, todayIso: day });
          return {
            eventId: evRes.rows[0].id,
            duplicate: false,
            balance: next,
            target,
            rewardAvailable: next >= target,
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

        const [summaryRes, activeRes, splitRes, seriesRes, recentRes] = await Promise.all([
          pool.query(
            `SELECT
               COALESCE(SUM(CASE WHEN e.event_type = 'stamp' THEN GREATEST(1, e.next_balance - e.previous_balance) ELSE 0 END), 0)::int AS stamps_given,
               COUNT(*) FILTER (WHERE e.event_type = 'redeem')::int AS redemption_count,
               COUNT(DISTINCT e.membership_id)::int AS unique_visitors
             FROM stampies_loyalty.events AS e
             ${eventFilter}`,
            eventParams,
          ),
          pool.query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'active')::int AS active_passes,
               COUNT(*) FILTER (WHERE total_visits >= 2)::int AS repeat_visitors,
               COUNT(*) FILTER (WHERE total_visits >= 1)::int AS total_visitors
             FROM stampies_loyalty.memberships
             WHERE merchant_id = $1`,
            [merchant.id],
          ),
          pool.query(
            `SELECT e.method, COUNT(*)::int AS total
             FROM stampies_loyalty.events AS e
             ${eventFilter} AND e.event_type = 'stamp'
             GROUP BY e.method`,
            eventParams,
          ),
          pool.query(
            `SELECT to_char(e.local_day, 'YYYY-MM-DD') AS date,
                    COALESCE(SUM(GREATEST(1, e.next_balance - e.previous_balance)), 0)::int AS stamps
             FROM stampies_loyalty.events AS e
             ${eventFilter} AND e.event_type = 'stamp'
             GROUP BY e.local_day
             ORDER BY e.local_day ASC`,
            eventParams,
          ),
          pool.query(
            `SELECT e.id, e.event_type, e.method, e.previous_balance, e.next_balance, e.created_at,
                    m.pass_id, m.customer_name, l.name AS location_name
             FROM stampies_loyalty.events AS e
             JOIN stampies_loyalty.memberships AS m ON m.id = e.membership_id
             JOIN stampies_loyalty.locations AS l ON l.id = e.location_id
             ${eventFilter}
             ORDER BY e.created_at DESC
             LIMIT 20`,
            eventParams,
          ),
        ]);

        const s = summaryRes.rows[0];
        const a = activeRes.rows[0];
        const split = { QR: 0, Staff: 0, NFC: 0 };
        for (const r of splitRes.rows) {
          if (r.method in split) split[r.method] = Number(r.total);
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
          series: seriesRes.rows.map((r) => ({ label: r.date.slice(5), date: r.date, stamps: Number(r.stamps) })),
          recent: recentRes.rows.map((r) => ({
            id: r.id,
            type: r.event_type,
            method: r.method,
            previousBalance: Number(r.previous_balance),
            nextBalance: Number(r.next_balance),
            passId: r.pass_id,
            customerName: r.customer_name,
            locationName: r.location_name,
            createdAt: new Date(r.created_at).toISOString(),
          })),
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/customers$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'viewer']);
        const q = (searchParams.get('q') || '').trim().toLowerCase();
        const filter = searchParams.get('filter') || 'all';
        const params = [merchant.id];
        let where = 'WHERE m.merchant_id = $1';
        if (q) {
          params.push(`%${q}%`);
          where += ` AND (lower(COALESCE(m.customer_name, '')) LIKE $${params.length} OR lower(m.pass_id) LIKE $${params.length} OR lower(COALESCE(m.email, '')) LIKE $${params.length})`;
        }
        if (filter === 'reward-ready') where += ' AND m.balance >= p.target';
        if (filter === 'lapsed') where += ` AND (m.last_visit_at IS NULL OR m.last_visit_at < now() - interval '30 days')`;
        if (filter === 'birthdays') where += ` AND m.birthday_month = ${now().getUTCMonth() + 1}`;
        if (filter === 'opted-in') where += ' AND m.marketing_opt_in = true';

        const res = await pool.query(
          `SELECT m.id, m.pass_id, m.customer_name, m.email, m.birthday_month, m.birthday_day,
                  m.marketing_opt_in, m.balance, m.lifetime_stamps, m.rewards_redeemed,
                  m.total_visits, m.last_visit_at, m.status, m.created_at, p.target, p.reward_text
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           ${where}
           ORDER BY m.updated_at DESC
           LIMIT 200`,
          params,
        );
        return jsonResponse({
          customers: res.rows.map((r) => ({
            id: r.id,
            passId: r.pass_id,
            customerName: r.customer_name,
            email: r.email,
            birthdayMonth: r.birthday_month,
            birthdayDay: r.birthday_day,
            marketingOptIn: Boolean(r.marketing_opt_in),
            balance: Number(r.balance),
            target: Number(r.target),
            rewardReady: Number(r.balance) >= Number(r.target),
            lifetimeStamps: Number(r.lifetime_stamps),
            rewardsRedeemed: Number(r.rewards_redeemed),
            totalVisits: Number(r.total_visits),
            lastVisitAt: r.last_visit_at ? new Date(r.last_visit_at).toISOString() : null,
            status: r.status,
          })),
        });
      }

      if (method === 'GET' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/customers\/([0-9a-f-]{36})$/i.exec(pathname))) {
        const [, businessId, membershipId] = match;
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager', 'viewer']);
        const res = await pool.query(
          `SELECT m.*, p.target, p.reward_text
           FROM stampies_loyalty.memberships AS m
           JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
           WHERE m.merchant_id = $1 AND m.id = $2`,
          [merchant.id, membershipId],
        );
        if (res.rows.length !== 1) return errorResponse(404, 'CUSTOMER_NOT_FOUND', 'Customer not found.');
        const evs = await pool.query(
          'SELECT id, event_type, method, previous_balance, next_balance, created_at FROM stampies_loyalty.events WHERE membership_id = $1 ORDER BY created_at DESC LIMIT 50',
          [membershipId],
        );
        const c = res.rows[0];
        return jsonResponse({
          customer: {
            id: c.id,
            passId: c.pass_id,
            customerName: c.customer_name,
            email: c.email,
            birthdayMonth: c.birthday_month,
            birthdayDay: c.birthday_day,
            marketingOptIn: Boolean(c.marketing_opt_in),
            balance: Number(c.balance),
            target: Number(c.target),
            lifetimeStamps: Number(c.lifetime_stamps),
            rewardsRedeemed: Number(c.rewards_redeemed),
            status: c.status,
          },
          events: evs.rows.map((e) => ({
            id: e.id,
            type: e.event_type,
            method: e.method,
            previousBalance: Number(e.previous_balance),
            nextBalance: Number(e.next_balance),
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

      if (method === 'POST' && (match = /^\/api\/v1\/merchants\/([A-Za-z0-9_-]{1,60})\/campaigns\/winback$/.exec(pathname))) {
        const businessId = match[1];
        const ctx = await requireAuth(request);
        const merchant = await requireMerchantRole(pool, ctx.user.id, businessId, ['owner', 'admin', 'manager']);
        const body = await readJsonBody(request);
        const message = cleanText(body.message, 320);
        if (!message) return errorResponse(400, 'INVALID_CAMPAIGN', 'Campaign message is required.');
        const requestedIds = Array.isArray(body.membershipIds)
          ? body.membershipIds.filter((id) => UUID_RE.test(id))
          : null;

        const result = await withTransaction(async (client) => {
          const targetsRes = requestedIds && requestedIds.length > 0
            ? await client.query(
                `SELECT m.id, m.pass_id, m.email, m.marketing_opt_in, m.source_version, p.time_zone,
                        EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
                 FROM stampies_loyalty.memberships AS m
                 JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
                 WHERE m.merchant_id = $1 AND m.status = 'active' AND m.id = ANY($2::uuid[])`,
                [merchant.id, requestedIds],
              )
            : await client.query(
                `SELECT m.id, m.pass_id, m.email, m.marketing_opt_in, m.source_version, p.time_zone,
                        EXISTS(SELECT 1 FROM stampies_wallet.apple_registration ar WHERE ar.serial = m.pass_id) AS has_wallet
                 FROM stampies_loyalty.memberships AS m
                 JOIN stampies_loyalty.programs AS p ON p.id = m.program_id
                 WHERE m.merchant_id = $1 AND m.status = 'active'`,
                [merchant.id],
              );

          const campRes = await client.query(
            `INSERT INTO stampies_loyalty.campaigns (merchant_id, kind, message, created_by)
             VALUES ($1, 'winback', $2, $3) RETURNING id`,
            [merchant.id, message, ctx.user.id],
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
              `SELECT 1 FROM stampies_loyalty.campaign_deliveries
               WHERE membership_id = $1 AND local_day = $2 AND status IN ('queued', 'sent')
               LIMIT 1`,
              [target.id, day],
            );
            if (alreadyToday.rows.length > 0) {
              skippedRateLimit += 1;
              continue;
            }
            const channel = target.has_wallet ? 'wallet' : target.email ? 'email' : 'none';
            if (channel === 'none') {
              skippedNoChannel += 1;
              continue;
            }
            await client.query(
              `INSERT INTO stampies_loyalty.campaign_deliveries
               (campaign_id, merchant_id, membership_id, channel, status, local_day)
               VALUES ($1, $2, $3, $4, 'queued', $5)`,
              [campaignId, merchant.id, target.id, channel, day],
            );
            if (channel === 'wallet') {
              const nextVer = Number(target.source_version || 1) + 1;
              await client.query(
                'UPDATE stampies_loyalty.memberships SET source_version = $2, updated_at = $3 WHERE id = $1',
                [target.id, nextVer, at.toISOString()],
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
            action: 'campaign.winback.sent',
            targetType: 'campaign',
            targetId: campaignId,
            details: { queued, skippedOptOut, skippedRateLimit, skippedNoChannel },
          });
          return { campaignId, queued, skippedOptOut, skippedRateLimit, skippedNoChannel };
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
          const [mRes, uRes, pRes, eRes, oRes] = await Promise.all([
            pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'active')::int AS active FROM stampies_identity.merchants"),
            pool.query("SELECT COUNT(*)::int AS total FROM stampies_identity.users WHERE status = 'active'"),
            pool.query("SELECT COUNT(*)::int AS total FROM stampies_loyalty.memberships WHERE status = 'active'"),
            pool.query("SELECT COUNT(*) FILTER (WHERE event_type = 'stamp')::int AS stamps, COUNT(*) FILTER (WHERE event_type = 'redeem')::int AS redemptions FROM stampies_loyalty.events"),
            pool.query("SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending FROM stampies_loyalty.wallet_projection_outbox"),
          ]);
          return jsonResponse({
            merchantsTotal: Number(mRes.rows[0].total),
            merchantsActive: Number(mRes.rows[0].active),
            usersActive: Number(uRes.rows[0].total),
            activePasses: Number(pRes.rows[0].total),
            stampsTotal: Number(eRes.rows[0].stamps),
            redemptionsTotal: Number(eRes.rows[0].redemptions),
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
          if (['active', 'suspended', 'closed'].includes(status)) {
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
            'UPDATE stampies_identity.merchants SET status = $2, updated_at = $3 WHERE business_id = $1 RETURNING id',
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
          return jsonResponse({ businessId, status: nextStatus });
        }

        if (method === 'POST' && (match = /^\/api\/v1\/admin\/merchants\/([A-Za-z0-9_-]{1,60})\/extend-trial$/.exec(pathname))) {
          const businessId = match[1];
          const body = await readJsonBody(request);
          const days = Number(body.days);
          const reason = cleanText(body.reason || '', 240);
          if (!Number.isInteger(days) || days < 1 || days > 365 || !reason) {
            return errorResponse(400, 'INVALID_EXTENSION', 'days (1-365) and reason are required.');
          }
          const mRes = await pool.query('SELECT id FROM stampies_identity.merchants WHERE business_id = $1', [businessId]);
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
            applePasses: Number(passes.rows[0].total),
            appleRegistrations: Number(regs.rows[0].total),
            appleWakesQueued: Number(wakes.rows[0].total),
            appleWakesDead: Number(wakes.rows[0].dead),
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

        if (method === 'GET' && pathname === '/api/v1/admin/fraud') {
          const res = await pool.query(
            `SELECT e.merchant_id, m.business_id, e.membership_id, COUNT(*)::int AS stamps_last_24h
             FROM stampies_loyalty.events AS e
             JOIN stampies_identity.merchants AS m ON m.id = e.merchant_id
             WHERE e.event_type = 'stamp' AND e.created_at >= now() - interval '24 hours'
             GROUP BY e.merchant_id, m.business_id, e.membership_id
             HAVING COUNT(*) >= 5
             ORDER BY stamps_last_24h DESC
             LIMIT 50`,
          );
          return jsonResponse({ anomalies: res.rows });
        }

        if (method === 'GET' && pathname === '/api/v1/admin/dsar') {
          const res = await pool.query(
            `SELECT id, merchant_id, actor_user_id, action, target_type, target_id, details, created_at
             FROM stampies_loyalty.audit_logs
             WHERE action IN ('account.export', 'account.delete', 'customer.preferences.delete')
             ORDER BY created_at DESC
             LIMIT 100`,
          );
          return jsonResponse({
            events: res.rows.map((r) => ({
              id: r.id,
              merchantId: r.merchant_id,
              actorUserId: r.actor_user_id,
              action: r.action,
              targetType: r.target_type,
              targetId: r.target_id,
              details: r.details,
              createdAt: new Date(r.created_at).toISOString(),
            })),
          });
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
            `SELECT id, merchant_id, actor_user_id, actor_role, action, target_type, target_id, details, created_at
             FROM stampies_loyalty.audit_logs
             ORDER BY created_at DESC
             LIMIT $1`,
            [limit],
          );
          return jsonResponse({
            logs: res.rows.map((r) => ({
              id: r.id,
              merchantId: r.merchant_id,
              actorUserId: r.actor_user_id,
              actorRole: r.actor_role,
              action: r.action,
              targetType: r.target_type,
              targetId: r.target_id,
              details: r.details,
              createdAt: new Date(r.created_at).toISOString(),
            })),
          });
        }
      }

      // --- 8. Web Surfaces HTML Router ---
      if (method === 'GET' || method === 'HEAD') {
        const webRes = await webRouter(request);
        if (webRes) return webRes;
      }

      return errorResponse(404, 'NOT_FOUND', 'Route not found.');
    } catch (err) {
      if (err && typeof err.status === 'number' && typeof err.code === 'string') {
        return errorResponse(err.status, err.code, err.message);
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
