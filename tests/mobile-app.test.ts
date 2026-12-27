// @ts-ignore - no @types/node in this repo; tests run on compiled JS.
import test from "node:test";
// @ts-ignore - no @types/node in this repo; tests run on compiled JS.
import assert from "node:assert/strict";
import { generateQrMatrix } from "../src/lib/qr.js";
import { accessiblePassInkColor, contrastRatio } from "../src/lib/contracts.js";
import {
  AuthSessionManager,
  AUTH_SESSION_STORAGE_KEY,
  createMemoryTokenStorage,
} from "../src/lib/auth.js";
import {
  ApiError,
  createApiClient,
  generateIdempotencyKey,
  resolveApiOrigin,
} from "../src/lib/api.js";

test("generateQrMatrix produces a real square QR matrix with finder patterns", () => {
  const m1 = generateQrMatrix("https://stampies.fintex.au/c/pass_12345");
  assert.ok(m1.size >= 21, `expected QR size >= 21, got ${m1.size}`);
  assert.equal(m1.cells.length, m1.size);
  for (const row of m1.cells) {
    assert.equal(row.length, m1.size);
  }
  // Top-left 7x7 finder outer border is dark
  for (let i = 0; i < 7; i += 1) {
    assert.equal(m1.cells[0][i], true);
    assert.equal(m1.cells[i][0], true);
    assert.equal(m1.cells[6][i], true);
    assert.equal(m1.cells[i][6], true);
  }
  const m2 = generateQrMatrix("https://stampies.fintex.au/c/pass_99999");
  assert.notEqual(JSON.stringify(m1.cells), JSON.stringify(m2.cells));
});

test("generateQrMatrix rejects empty input", () => {
  assert.throws(() => generateQrMatrix("   "), /non-empty/);
});

test("WCAG contrastRatio and accessiblePassInkColor meet AA (>= 4.5:1)", () => {
  const swatches = [
    "#154734",
    "#2B1D14",
    "#9E3A24",
    "#1C2E4A",
    "#1F2421",
    "#E6DFD0",
    "#FFFFFF",
    "#0A0A0F",
  ];
  for (const bg of swatches) {
    const ink = accessiblePassInkColor(bg);
    const ratio = contrastRatio(bg, ink);
    assert.ok(ratio >= 4.5, `expected contrast >= 4.5 for ${bg}/${ink}, got ${ratio}`);
  }
  assert.equal(accessiblePassInkColor("#0A0A0F"), "#FFFFFF");
  assert.equal(accessiblePassInkColor("#FFD9A8"), "#17171E");
});

test("AuthSessionManager persists, hydrates, updates, and clears tokens", async () => {
  const storage = createMemoryTokenStorage();
  const manager = new AuthSessionManager(storage);
  const observed: Array<string | null> = [];
  const unsubscribe = manager.subscribe((s) =>
    observed.push(s?.accessToken ?? null),
  );

  await manager.setFromAuthPayload({
    accessToken: "acc_1",
    refreshToken: "ref_1",
    expiresIn: 3600,
    user: {
      id: "u1",
      name: "Alex",
      email: "alex@example.com",
      createdAt: "2026-12-01T00:00:00Z",
    },
  });

  assert.equal(manager.getAccessToken(), "acc_1");
  assert.equal(manager.getRefreshToken(), "ref_1");
  assert.equal(manager.isAccessTokenExpired(), false);

  // Hydrate into a fresh instance sharing the same storage
  const restored = new AuthSessionManager(storage);
  const hydrated = await restored.hydrate();
  assert.equal(hydrated?.accessToken, "acc_1");
  assert.equal(hydrated?.user?.email, "alex@example.com");

  await manager.updateTokens({
    accessToken: "acc_2",
    refreshToken: "ref_2",
    expiresIn: 3600,
  });
  assert.equal(manager.getAccessToken(), "acc_2");

  await manager.clearSession();
  assert.equal(manager.getSession(), null);
  assert.equal(await storage.getItem(AUTH_SESSION_STORAGE_KEY), null);
  unsubscribe();
  assert.deepEqual(observed, ["acc_1", "acc_2", null]);
});

test("AuthSessionManager recovers cleanly from corrupt storage", async () => {
  const storage = createMemoryTokenStorage();
  await storage.setItem(AUTH_SESSION_STORAGE_KEY, "{not-valid-json");
  const manager = new AuthSessionManager(storage);
  const session = await manager.hydrate();
  assert.equal(session, null);
});

test("generateIdempotencyKey produces distinct UUID v4 strings", () => {
  const k1 = generateIdempotencyKey();
  const k2 = generateIdempotencyKey();
  assert.notEqual(k1, k2);
  assert.match(
    k1,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
});

test("resolveApiOrigin respects explicit override and strips trailing slash", () => {
  assert.equal(
    resolveApiOrigin("https://api.stampies.test///"),
    "https://api.stampies.test",
  );
});

test("StampiesApiClient sends Bearer JWT + Idempotency-Key and normalizes errors", async () => {
  const storage = createMemoryTokenStorage();
  const session = new AuthSessionManager(storage);
  await session.setFromAuthPayload({
    accessToken: "tok_abc",
    refreshToken: "ref_abc",
    expiresIn: 3600,
  });

  const recorded: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }> = [];

  const client = createApiClient({
    baseUrl: "https://api.stampies.test",
    sessionManager: session,
    fetchImpl: async (url, init) => {
      recorded.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.endsWith("/api/v1/loyalty/stamps")) {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              transaction: {
                eventId: "ev_1",
                duplicate: false,
                balance: 4,
                target: 9,
                rewardAvailable: false,
                state: "active",
                walletQueued: true,
              },
            }),
        };
      }
      return {
        status: 429,
        ok: false,
        text: async () =>
          JSON.stringify({
            error: {
              code: "COOLDOWN_ACTIVE",
              message: "Wait 45 seconds before stamping again.",
              details: { retryAfterSeconds: 45 },
            },
          }),
      };
    },
  });

  const res = await client.issueStamp(
    {
      businessId: "biz_1",
      passId: "pass_1",
      locationId: "loc_1",
      method: "QR",
    },
    "idem-key-123",
  );
  assert.equal(res.transaction.balance, 4);
  assert.equal(recorded[0].headers.Authorization, "Bearer tok_abc");
  assert.equal(recorded[0].headers["Idempotency-Key"], "idem-key-123");

  await assert.rejects(
    () =>
      client.redeemReward({
        businessId: "biz_1",
        passId: "pass_1",
        locationId: "loc_1",
      }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 429);
      assert.equal(err.code, "COOLDOWN_ACTIVE");
      assert.equal(err.details?.retryAfterSeconds, 45);
      return true;
    },
  );
});

test("StampiesApiClient refreshes tokens on 401 and retries once", async () => {
  const storage = createMemoryTokenStorage();
  const session = new AuthSessionManager(storage);
  await session.setFromAuthPayload({
    accessToken: "expired_tok",
    refreshToken: "valid_ref",
    expiresIn: 3600,
  });

  let meAttempts = 0;
  const client = createApiClient({
    baseUrl: "https://api.stampies.test",
    sessionManager: session,
    fetchImpl: async (url, init) => {
      if (url.endsWith("/api/v1/auth/refresh")) {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              accessToken: "fresh_tok",
              refreshToken: "fresh_ref",
              expiresIn: 3600,
            }),
        };
      }
      if (url.endsWith("/api/v1/me")) {
        meAttempts += 1;
        if (init.headers.Authorization === "Bearer expired_tok") {
          return {
            status: 401,
            ok: false,
            text: async () =>
              JSON.stringify({
                error: { code: "TOKEN_EXPIRED", message: "Expired" },
              }),
          };
        }
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              user: {
                id: "u1",
                name: "Alex",
                email: "alex@example.com",
                createdAt: "2026-12-01T00:00:00Z",
              },
              merchants: [],
              isPlatformAdmin: false,
            }),
        };
      }
      return { status: 404, ok: false, text: async () => "" };
    },
  });

  const me = await client.getMe();
  assert.equal(me.user.email, "alex@example.com");
  assert.equal(meAttempts, 2);
  assert.equal(session.getAccessToken(), "fresh_tok");
});

test("StampiesApiClient preserves COOLDOWN retryAfterSeconds and customer detail event delta/reason", async () => {
  const storage = createMemoryTokenStorage();
  const session = new AuthSessionManager(storage);
  await session.setFromAuthPayload({
    accessToken: "tok_live",
    refreshToken: "ref_live",
    expiresIn: 3600,
  });

  const client = createApiClient({
    baseUrl: "https://api.stampies.test",
    sessionManager: session,
    fetchImpl: async (url) => {
      if (url.includes("/customers/mem_1")) {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              customer: {
                membershipId: "mem_1",
                passId: "stp_1",
                customerName: "Sam",
                stamps: 2,
                target: 8,
                state: "active",
                totalVisits: 2,
                lastVisitAt: "2026-12-28T00:00:00Z",
                birthdayMonth: null,
                birthdayDay: null,
                marketingOptIn: false,
                walletConnected: false,
              },
              events: [
                {
                  id: "ev_1",
                  kind: "stamp",
                  method: "Staff",
                  delta: 1,
                  staffName: "Owner",
                  reason: "Missed scan",
                  createdAt: "2026-12-28T00:00:00Z",
                },
              ],
            }),
        };
      }
      return {
        status: 429,
        ok: false,
        text: async () =>
          JSON.stringify({
            error: {
              code: "COOLDOWN",
              message: "Stamp cooldown is active.",
              details: { retryAfterSeconds: 58 },
            },
          }),
      };
    },
  });

  const detail = await client.getCustomerDetail("biz_1", "mem_1");
  assert.equal(detail.events[0].delta, 1);
  assert.equal(detail.events[0].reason, "Missed scan");

  await assert.rejects(
    () =>
      client.issueStamp({
        businessId: "biz_1",
        passId: "stp_1",
        locationId: "loc_1",
      }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "COOLDOWN");
      assert.equal(err.details?.retryAfterSeconds, 58);
      return true;
    },
  );
});
