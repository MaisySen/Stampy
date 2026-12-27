#!/usr/bin/env node
/**
 * Stampies Live API End-to-End Verification Script.
 *
 * Works against local loopback (http://127.0.0.1:10000) or live HTTPS deployments.
 * Exercises the full production API contract in docs/API_CONTRACT.md and cleans up
 * all synthetic accounts in finally.
 *
 * Usage:
 *   node scripts/e2e-live.mjs --base-url https://stampies-api.onrender.com
 *   node scripts/e2e-live.mjs --base-url http://127.0.0.1:10000
 */
import { randomBytes, randomUUID } from "node:crypto";
import { parseZipEntries } from "./verify-apple-pkpass.mjs";

function parseArgs(argv) {
  let baseUrl = process.env.E2E_BASE_URL || "http://127.0.0.1:10000";
  let timeoutMs = 15000;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base-url") {
      baseUrl = argv[++i] ?? "";
    } else if (arg === "--timeout-ms") {
      timeoutMs = Number(argv[++i] ?? 15000);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/e2e-live.mjs --base-url <url> [--timeout-ms <ms>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!/^https?:\/\/.+/.test(baseUrl)) {
    throw new Error(`Invalid --base-url: "${baseUrl}"`);
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000,
  };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function main() {
  const { baseUrl, timeoutMs } = parseArgs(process.argv.slice(2));
  const runId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const results = [];

  async function request(path, options = {}) {
    const {
      method = "GET",
      token = null,
      headers = {},
      body = undefined,
      expectBinary = false,
    } = options;
    const url = `${baseUrl}${path}`;
    const reqHeaders = { ...headers };
    if (token) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }
    let payload = undefined;
    if (body !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers: reqHeaders,
        body: payload,
        signal: controller.signal,
      });
      const contentType = res.headers.get("content-type") ?? "";
      let data = null;
      if (expectBinary) {
        data = Buffer.from(await res.arrayBuffer());
      } else if (contentType.includes("application/json")) {
        data = await res.json();
      } else {
        data = await res.text();
      }
      return { status: res.status, headers: res.headers, contentType, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async function step(name, fn) {
    const start = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - start;
      results.push({ name, ok: true, ms, detail: detail ?? "" });
      console.log(`  [PASS] ${name} (${ms}ms)${detail ? ` - ${detail}` : ""}`);
    } catch (err) {
      const ms = Date.now() - start;
      results.push({ name, ok: false, ms, detail: err?.message ?? String(err) });
      console.error(`  [FAIL] ${name} (${ms}ms) - ${err?.message ?? err}`);
      throw err;
    }
  }

  const ownerEmail = `e2e-owner-${runId}@stampies.test`;
  const ownerPassword = `St!${randomBytes(12).toString("base64url")}9a`;
  const staffEmail = `e2e-staff-${runId}@stampies.test`;
  const staffPassword = `St!${randomBytes(12).toString("base64url")}7b`;

  let ownerAccessToken = null;
  let staffAccessToken = null;
  let readyState = { appleWallet: false, googleWallet: false };
  let businessId = null;
  let locationId = null;
  let programId = null;
  let publicCode = null;
  let customer1 = null;
  let customer2 = null;

  console.log(`Running Stampies live E2E against ${baseUrl} (run=${runId})`);

  try {
    // 1. Health, Readiness & OIDC Discovery
    await step("GET /health", async () => {
      const res = await request("/health");
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.data?.ok === true, "expected ok: true");
      assert(res.data?.service === "stampies-api", `unexpected service: ${res.data?.service}`);
      return `version=${res.data?.version ?? "unknown"}`;
    });

    await step("GET /ready", async () => {
      const res = await request("/ready");
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.data?.ok === true && res.data?.db === "ok", "expected ok: true and db: ok");
      assert(typeof res.data?.appleWallet === "boolean", "expected boolean appleWallet");
      assert(typeof res.data?.googleWallet === "boolean", "expected boolean googleWallet");
      readyState = {
        appleWallet: res.data.appleWallet,
        googleWallet: res.data.googleWallet,
      };
      return `appleWallet=${readyState.appleWallet}, googleWallet=${readyState.googleWallet}`;
    });

    await step("GET /.well-known/openid-configuration & jwks.json", async () => {
      const oidc = await request("/.well-known/openid-configuration");
      assert(oidc.status === 200, `oidc expected 200, got ${oidc.status}`);
      assert(typeof oidc.data?.issuer === "string" && oidc.data.issuer.length > 0, "missing issuer");
      assert(
        Array.isArray(oidc.data?.id_token_signing_alg_values_supported) &&
          oidc.data.id_token_signing_alg_values_supported.includes("RS256"),
        "RS256 not listed in OIDC discovery",
      );

      const jwks = await request("/.well-known/jwks.json");
      assert(jwks.status === 200, `jwks expected 200, got ${jwks.status}`);
      assert(Array.isArray(jwks.data?.keys) && jwks.data.keys.length >= 1, "expected >= 1 JWK");
      return `keys=${jwks.data.keys.length}`;
    });

    // 2. Owner Signup, Login & /me
    await step("POST /api/v1/auth/signup", async () => {
      const res = await request("/api/v1/auth/signup", {
        method: "POST",
        body: {
          name: "Stampies E2E Owner",
          email: ownerEmail,
          password: ownerPassword,
          acceptedTerms: true,
        },
      });
      assert(res.status === 201, `expected 201, got ${res.status}`);
      assert(typeof res.data?.accessToken === "string", "missing accessToken");
      assert(typeof res.data?.refreshToken === "string", "missing refreshToken");
      ownerAccessToken = res.data.accessToken;
      return `userId=${res.data?.user?.id ?? "ok"}`;
    });

    await step("POST /api/v1/auth/login & GET /api/v1/me", async () => {
      const login = await request("/api/v1/auth/login", {
        method: "POST",
        body: { email: ownerEmail, password: ownerPassword },
      });
      assert(login.status === 200, `login expected 200, got ${login.status}`);
      assert(typeof login.data?.accessToken === "string", "missing accessToken on login");
      ownerAccessToken = login.data.accessToken;

      const me = await request("/api/v1/me", { token: ownerAccessToken });
      assert(me.status === 200, `me expected 200, got ${me.status}`);
      assert(me.data?.user?.email === ownerEmail, "me email mismatch");
      return "owner session verified";
    });

    // 3. Onboard Merchant + Location + Program & Publish
    await step("POST /api/v1/merchants (onboard)", async () => {
      const res = await request("/api/v1/merchants", {
        method: "POST",
        token: ownerAccessToken,
        body: {
          name: `Stampies E2E Coffee ${runId.slice(-4)}`,
          category: "Cafe",
          location: {
            name: "Surry Hills",
            address: "100 Crown St, Surry Hills NSW 2010",
            lat: -33.8842,
            lng: 151.2128,
            timeZone: "Australia/Sydney",
          },
          program: {
            rewardText: "Free flat white",
            target: 4,
            dailyLimit: 4,
            cooldownSeconds: 60,
            brandColor: "#2F2640",
            coverStyle: "espresso",
          },
        },
      });
      assert(res.status === 201, `expected 201, got ${res.status}`);
      businessId = res.data?.merchant?.businessId ?? res.data?.merchant?.id;
      locationId = res.data?.location?.id;
      programId = res.data?.program?.id;
      assert(businessId && locationId && programId, "missing merchant/location/program IDs");
      return `businessId=${businessId}`;
    });

    await step("POST /api/v1/merchants/:id/programs/:id/publish", async () => {
      const res = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/programs/${encodeURIComponent(programId)}/publish`,
        {
          method: "POST",
          token: ownerAccessToken,
          body: {},
        },
      );
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(typeof res.data?.shareUrl === "string", "missing shareUrl");
      publicCode =
        res.data?.program?.publicCode ??
        res.data?.program?.code ??
        res.data.shareUrl.replace(/\/+$/, "").split("/").pop();
      assert(typeof publicCode === "string" && publicCode.length > 0, "missing publicCode");
      return `publicCode=${publicCode}`;
    });

    // 4. Public Program (SSR + JSON) & Anonymous Enrollment (Opted-In + Opted-Out)
    await step("GET /p/:publicCode (SSR) & /api/v1/public/programs/:publicCode", async () => {
      const ssrRes = await request(`/p/${encodeURIComponent(publicCode)}`);
      assert(ssrRes.status === 200, `SSR enroll expected 200, got ${ssrRes.status}`);
      assert(String(ssrRes.data).includes(`Stampies E2E Coffee ${runId.slice(-4)}`), "SSR enroll missing real business name");
      assert(!String(ssrRes.data).includes("Loading business..."), "SSR enroll still contains Loading business placeholder");

      const badRes = await request(`/p/nonexistent-code-${runId}`);
      assert(badRes.status === 404, `unknown publicCode expected 404, got ${badRes.status}`);

      const res = await request(`/api/v1/public/programs/${encodeURIComponent(publicCode)}`);
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.data?.program && res.data?.business?.name, "missing public program/business");
      return `SSR + JSON verified (business=${res.data.business.name})`;
    });

    await step("POST /api/v1/public/programs/:code/enroll (opted-in + opted-out)", async () => {
      const r1 = await request(`/api/v1/public/programs/${encodeURIComponent(publicCode)}/enroll`, {
        method: "POST",
        body: {
          customerName: "Alice E2E",
          birthdayMonth: 6,
          birthdayDay: 15,
          email: `alice-${runId}@stampies.test`,
          marketingOptIn: true,
        },
      });
      assert(r1.status === 201, `enroll #1 expected 201, got ${r1.status}`);
      assert(r1.data?.passId && r1.data?.passToken && r1.data?.card, "enroll #1 missing pass data");
      customer1 = r1.data;

      const r2 = await request(`/api/v1/public/programs/${encodeURIComponent(publicCode)}/enroll`, {
        method: "POST",
        body: {
          customerName: "Bob E2E",
          email: `bob-${runId}@stampies.test`,
          marketingOptIn: false,
        },
      });
      assert(r2.status === 201, `enroll #2 expected 201, got ${r2.status}`);
      assert(r2.data?.passId && r2.data?.passToken && r2.data?.card, "enroll #2 missing pass data");
      customer2 = r2.data;
      return `enrolled 2 passes`;
    });

    await step("GET /card/:passToken (SSR) & /api/v1/public/cards/:passToken", async () => {
      const htmlRes = await request(`/card/${encodeURIComponent(customer1.passToken)}`);
      assert(htmlRes.status === 200, `card HTML expected 200, got ${htmlRes.status}`);
      assert(
        htmlRes.contentType.includes("text/html"),
        `expected text/html, got ${htmlRes.contentType}`,
      );
      assert(String(htmlRes.data).includes("Alice E2E"), "SSR card missing customer name");
      assert(String(htmlRes.data).includes("<svg"), "SSR card missing server-rendered QR SVG");
      assert(!String(htmlRes.data).includes("Loading QR..."), "SSR card still contains Loading QR placeholder");

      const jsonRes = await request(`/api/v1/public/cards/${encodeURIComponent(customer1.passToken)}`);
      assert(jsonRes.status === 200, `public card JSON expected 200, got ${jsonRes.status}`);
      assert(jsonRes.data?.card, "missing card object");
      if (jsonRes.data?.appleGrant?.token) {
        customer1.appleGrant = jsonRes.data.appleGrant;
      }
      return "SSR HTML + SVG QR + JSON card verified";
    });

    await step("GET /api/v1/public/wallet/apple/:grantToken (iOS Safari handoff)", async () => {
      if (!readyState.appleWallet) {
        return "skipped (appleWallet=false on server)";
      }
      const grantToken = customer1.appleGrant?.token;
      assert(typeof grantToken === "string" && grantToken.length > 0, "missing appleGrant token");
      const getRes = await request(`/api/v1/public/wallet/apple/${encodeURIComponent(grantToken)}`, {
        method: "GET",
        expectBinary: true,
      });
      assert(getRes.status === 200, `GET apple pass expected 200, got ${getRes.status}`);
      assert(
        getRes.contentType.includes("application/vnd.apple.pkpass"),
        `expected pkpass content-type, got ${getRes.contentType}`,
      );
      const getBytes = Buffer.from(getRes.data);
      assert(getBytes.length > 2000 && getBytes[0] === 0x50 && getBytes[1] === 0x4b, "invalid pkpass zip on GET");
      // Mint a fresh grant via public cards for the POST /wallet/apple test below.
      const refreshed = await request(`/api/v1/public/cards/${encodeURIComponent(customer1.passToken)}`);
      customer1.appleGrant = refreshed.data?.appleGrant;
      return `valid GET pkpass (${getBytes.length} bytes)`;
    });

    await step("POST /wallet/apple", async () => {
      if (!readyState.appleWallet) {
        return "skipped (appleWallet=false on server)";
      }
      const grantToken = customer1.appleGrant?.token;
      assert(typeof grantToken === "string" && grantToken.length > 0, "missing appleGrant token");
      const res = await request("/wallet/apple", {
        method: "POST",
        token: grantToken,
        expectBinary: true,
      });
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(
        res.contentType.includes("application/vnd.apple.pkpass"),
        `unexpected content-type: ${res.contentType}`,
      );
      const entries = parseZipEntries(res.data);
      assert(
        entries.has("pass.json") && entries.has("manifest.json") && entries.has("signature"),
        "pkpass archive missing pass.json/manifest.json/signature",
      );
      return `valid pkpass (${res.data.length} bytes, ${entries.size} entries)`;
    });

    // 5. Authenticated Pass Lookup, Stamping, Idempotency Replay, Cooldown & Redemption
    await step("GET /api/v1/loyalty/passes/:passId", async () => {
      const res = await request(
        `/api/v1/loyalty/passes/${encodeURIComponent(customer1.passId)}?businessId=${encodeURIComponent(businessId)}`,
        { token: ownerAccessToken },
      );
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.data?.pass, "missing pass view");
      return "authenticated pass lookup ok";
    });

    await step("POST /api/v1/loyalty/stamps + duplicate replay + cooldown + redemption", async () => {
      // Customer 1: award 4 stamps to reach target=4 in one visit
      const idemC1 = `e2e-c1-${randomUUID()}`;
      const s1 = await request("/api/v1/loyalty/stamps", {
        method: "POST",
        token: ownerAccessToken,
        headers: { "Idempotency-Key": idemC1 },
        body: {
          businessId,
          passId: customer1.passId,
          locationId,
          method: "QR",
          count: 4,
        },
      });
      assert(s1.status === 200, `stamp c1 expected 200, got ${s1.status}`);
      assert(s1.data?.transaction?.duplicate === false, "first stamp must not be duplicate");
      const balAfterFirst = s1.data?.transaction?.balance;
      assert(typeof balAfterFirst === "number" && balAfterFirst >= 1, "expected balance >= 1");

      // Replay with identical Idempotency-Key
      const replay = await request("/api/v1/loyalty/stamps", {
        method: "POST",
        token: ownerAccessToken,
        headers: { "Idempotency-Key": idemC1 },
        body: {
          businessId,
          passId: customer1.passId,
          locationId,
          method: "QR",
          count: 4,
        },
      });
      assert(replay.status === 200, `replay expected 200, got ${replay.status}`);
      assert(replay.data?.transaction?.duplicate === true, "replay must return duplicate: true");
      assert(
        replay.data?.transaction?.balance === balAfterFirst,
        "replay must not increment balance",
      );

      // Customer 2: 1 stamp then immediate 2nd stamp should hit cooldown (409 or 429)
      const s2a = await request("/api/v1/loyalty/stamps", {
        method: "POST",
        token: ownerAccessToken,
        headers: { "Idempotency-Key": `e2e-c2a-${randomUUID()}` },
        body: {
          businessId,
          passId: customer2.passId,
          locationId,
          method: "Staff",
          count: 1,
        },
      });
      assert(s2a.status === 200, `stamp c2a expected 200, got ${s2a.status}`);

      const s2b = await request("/api/v1/loyalty/stamps", {
        method: "POST",
        token: ownerAccessToken,
        headers: { "Idempotency-Key": `e2e-c2b-${randomUUID()}` },
        body: {
          businessId,
          passId: customer2.passId,
          locationId,
          method: "Staff",
          count: 1,
        },
      });
      assert(
        s2b.status === 409 || s2b.status === 429,
        `expected cooldown/limit 409 or 429, got ${s2b.status}`,
      );

      // If server capped count < 4 on customer1, disable cooldown momentarily and finish stamping
      let rewardReady = Boolean(s1.data?.transaction?.rewardAvailable);
      let currentBal = balAfterFirst;
      if (!rewardReady) {
        await request(
          `/api/v1/merchants/${encodeURIComponent(businessId)}/programs/${encodeURIComponent(programId)}`,
          {
            method: "PATCH",
            token: ownerAccessToken,
            body: { cooldownSeconds: 0, dailyLimit: 10 },
          },
        );
        while (!rewardReady && currentBal < 4) {
          const next = await request("/api/v1/loyalty/stamps", {
            method: "POST",
            token: ownerAccessToken,
            headers: { "Idempotency-Key": `e2e-c1-extra-${randomUUID()}` },
            body: {
              businessId,
              passId: customer1.passId,
              locationId,
              method: "QR",
              count: 1,
            },
          });
          assert(next.status === 200, `extra stamp expected 200, got ${next.status}`);
          currentBal = next.data?.transaction?.balance ?? currentBal + 1;
          rewardReady = Boolean(next.data?.transaction?.rewardAvailable);
        }
      }
      assert(rewardReady, "customer1 did not reach rewardAvailable");

      // Redeem reward
      const redeem = await request("/api/v1/loyalty/redemptions", {
        method: "POST",
        token: ownerAccessToken,
        headers: { "Idempotency-Key": `e2e-redeem-${randomUUID()}` },
        body: {
          businessId,
          passId: customer1.passId,
          locationId,
          kind: "reward",
        },
      });
      assert(redeem.status === 200, `redemption expected 200, got ${redeem.status}`);
      assert(
        redeem.data?.transaction?.balance === 0 &&
          (redeem.data?.transaction?.state === "redeemed" || redeem.data?.transaction?.state === "active"),
        `expected balance=0 and state=redeemed|active, got balance=${redeem.data?.transaction?.balance} state=${redeem.data?.transaction?.state}`,
      );
      return `stamps + replay + cooldown(${s2b.status}) + redemption verified`;
    });

    // 6. Analytics, Customers, Winback Campaign & 1-Tap Unsubscribe
    await step("GET /api/v1/merchants/:id/analytics", async () => {
      const res = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/analytics?range=30d`,
        { token: ownerAccessToken },
      );
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.data?.stampsGiven >= 5, `expected stampsGiven >= 5, got ${res.data?.stampsGiven}`);
      assert(res.data?.uniqueVisitors >= 2, `expected uniqueVisitors >= 2, got ${res.data?.uniqueVisitors}`);
      assert(res.data?.redemptionCount >= 1, `expected redemptionCount >= 1, got ${res.data?.redemptionCount}`);
      assert(Array.isArray(res.data?.series), "expected series array");
      assert(Array.isArray(res.data?.recent) && res.data.recent.length >= 1, "expected recent events");
      return `stampsGiven=${res.data.stampsGiven}, redemptions=${res.data.redemptionCount}, visitors=${res.data.uniqueVisitors}`;
    });

    await step("GET /api/v1/merchants/:id/customers", async () => {
      const res = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/customers`,
        { token: ownerAccessToken },
      );
      assert(res.status === 200, `expected 200, got ${res.status}`);
      const list = Array.isArray(res.data) ? res.data : res.data?.customers;
      assert(Array.isArray(list) && list.length >= 2, `expected >= 2 customers`);
      return `customers=${list.length}`;
    });

    await step("POST /api/v1/merchants/:id/campaigns/winback", async () => {
      const res = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/campaigns/winback`,
        {
          method: "POST",
          token: ownerAccessToken,
          body: {
            message: "We miss you! Show this card for a bonus stamp.",
          },
        },
      );
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(typeof res.data?.campaignId === "string", "missing campaignId");
      assert(res.data?.queued >= 1, `expected queued >= 1, got ${res.data?.queued}`);
      assert(
        res.data?.skippedOptOut >= 1,
        `expected skippedOptOut >= 1, got ${res.data?.skippedOptOut}`,
      );
      return `queued=${res.data.queued}, skippedOptOut=${res.data.skippedOptOut}`;
    });

    await step("PATCH /api/v1/public/cards/:passToken/preferences (1-tap unsubscribe)", async () => {
      const patch = await request(
        `/api/v1/public/cards/${encodeURIComponent(customer1.passToken)}/preferences`,
        {
          method: "PATCH",
          body: { marketingOptIn: false },
        },
      );
      assert(patch.status === 200, `expected 200, got ${patch.status}`);
      assert(patch.data?.updated === true, "expected updated: true");
      assert(patch.data?.marketingOptIn === false, "expected marketingOptIn: false");

      const check = await request(
        `/api/v1/public/cards/${encodeURIComponent(customer1.passToken)}/preferences`,
      );
      assert(check.status === 200, `expected 200, got ${check.status}`);
      assert(check.data?.marketingOptIn === false, "persisted marketingOptIn should be false");
      return "unsubscribed";
    });

    // 7. Staff Invite + Accept + Revoke -> Immediate 403
    await step("Staff invite -> accept -> revoke -> immediate 403", async () => {
      const inviteRes = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/team/invites`,
        {
          method: "POST",
          token: ownerAccessToken,
          body: {
            email: staffEmail,
            role: "staff",
          },
        },
      );
      assert(
        inviteRes.status === 200 || inviteRes.status === 201,
        `invite expected 200/201, got ${inviteRes.status}`,
      );
      const inviteToken =
        inviteRes.data?.token ??
        inviteRes.data?.invite?.token ??
        (typeof inviteRes.data?.inviteUrl === "string"
          ? inviteRes.data.inviteUrl.replace(/\/+$/, "").split("/").pop()
          : null);
      assert(typeof inviteToken === "string" && inviteToken.length > 0, "missing invite token");

      const acceptRes = await request(`/api/v1/invites/${encodeURIComponent(inviteToken)}/accept`, {
        method: "POST",
        body: {
          name: "Staff E2E",
          email: staffEmail,
          password: staffPassword,
          pin: "4829",
        },
      });
      assert(acceptRes.status === 200, `accept expected 200, got ${acceptRes.status}`);
      assert(typeof acceptRes.data?.accessToken === "string", "missing staff accessToken");
      staffAccessToken = acceptRes.data.accessToken;

      const beforeRevoke = await request(`/api/v1/merchants/${encodeURIComponent(businessId)}`, {
        token: staffAccessToken,
      });
      assert(beforeRevoke.status === 200, `staff access expected 200, got ${beforeRevoke.status}`);

      const teamRes = await request(`/api/v1/merchants/${encodeURIComponent(businessId)}/team`, {
        token: ownerAccessToken,
      });
      assert(teamRes.status === 200, `team list expected 200, got ${teamRes.status}`);
      const members = Array.isArray(teamRes.data)
        ? teamRes.data
        : (teamRes.data?.members ?? teamRes.data?.team ?? []);
      const staffMember = members.find((m) => m.email === staffEmail);
      assert(staffMember?.id, "staff member not found in team list");

      const revokeRes = await request(
        `/api/v1/merchants/${encodeURIComponent(businessId)}/team/${encodeURIComponent(staffMember.id)}`,
        {
          method: "DELETE",
          token: ownerAccessToken,
        },
      );
      assert(
        revokeRes.status === 200 || revokeRes.status === 204,
        `revoke expected 200/204, got ${revokeRes.status}`,
      );

      const afterRevoke = await request(`/api/v1/merchants/${encodeURIComponent(businessId)}`, {
        token: staffAccessToken,
      });
      assert(afterRevoke.status === 403, `revoked staff expected 403, got ${afterRevoke.status}`);
      return "revoked staff immediately received 403";
    });

    // 8. Billing Summary
    await step("GET /api/v1/merchants/:id/billing", async () => {
      const res = await request(`/api/v1/merchants/${encodeURIComponent(businessId)}/billing`, {
        token: ownerAccessToken,
      });
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(typeof res.data?.plan === "string", "missing billing plan");
      assert(typeof res.data?.locationQuota === "number", "missing locationQuota");
      assert(typeof res.data?.locationsUsed === "number" && res.data.locationsUsed >= 1, "invalid locationsUsed");
      assert(typeof res.data?.stripeConfigured === "boolean", "missing stripeConfigured");
      return `plan=${res.data.plan}, locations=${res.data.locationsUsed}/${res.data.locationQuota}`;
    });
  } finally {
    // 9. Cleanup synthetic accounts (Apple Guideline 5.1.1(v) DELETE /api/v1/account)
    if (staffAccessToken) {
      try {
        const res = await request("/api/v1/account", {
          method: "DELETE",
          token: staffAccessToken,
          body: {
            password: staffPassword,
            confirmText: "DELETE",
            deleteOwnedBusinesses: false,
          },
        });
        if (res.status === 200 && res.data?.deleted === true) {
          console.log("  [CLEANUP] Synthetic staff account deleted");
        } else {
          console.warn(`  [WARN] Staff account cleanup returned HTTP ${res.status}`);
        }
      } catch (err) {
        console.warn(`  [WARN] Staff account cleanup failed: ${err?.message ?? err}`);
      }
    }

    if (ownerAccessToken) {
      try {
        const res = await request("/api/v1/account", {
          method: "DELETE",
          token: ownerAccessToken,
          body: {
            password: ownerPassword,
            confirmText: "DELETE",
            deleteOwnedBusinesses: true,
          },
        });
        if (res.status === 200 && res.data?.deleted === true) {
          console.log("  [CLEANUP] Synthetic owner account and business deleted");
        } else {
          console.warn(`  [WARN] Owner account cleanup returned HTTP ${res.status}`);
        }
      } catch (err) {
        console.warn(`  [WARN] Owner account cleanup failed: ${err?.message ?? err}`);
      }
    }
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\nPASS: ${passed}/${results.length} E2E steps succeeded against ${baseUrl}`);
}

main().catch((err) => {
  console.error(`\nFAIL: Live E2E failed - ${err?.message ?? err}`);
  process.exit(1);
});
