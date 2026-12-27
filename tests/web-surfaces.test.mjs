import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { createWebRouter } from "../web/router.mjs";
import { escapeHtml } from "../web/layout.mjs";
import { renderCardPage, renderEnrollPage, renderPortalNotFoundPage } from "../web/pages/portal.mjs";

const router = createWebRouter({
  origin: "https://stampies.au",
  apiBase: "https://api.stampies.au",
});

function assertStrictSecurityHeaders(res) {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  const csp = res.headers.get("content-security-policy") || "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.stampies\.au/);
  assert.match(csp, /frame-ancestors 'none'/);
}

test("Public site GET / renders Counterpress landing page with transparent pricing and CTAs", async () => {
  const res = await router(new Request("https://stampies.au/"));
  assert.ok(res);
  assert.equal(res.status, 200);
  assertStrictSecurityHeaders(res);
  const html = await res.text();
  assert.match(html, /A\$39/);
  assert.match(html, /A\$25/);
  assert.match(html, /1-month free trial/i);
  assert.match(html, /Annual \(-20%\)/);
  assert.match(html, /href="\/app\?mode=signup"/);
  assert.match(html, /href="\/app"/);
  assert.match(html, /TestFlight/i);
  assert.match(html, /data-theme-toggle/);
});

test("Public legal & support routes name Fintex Australia Pty Ltd, ABN, APP 3/5/7, geofencing, and Spam Act 2003", async () => {
  for (const path of ["/privacy", "/terms", "/support"]) {
    const res = await router(new Request(`https://stampies.au${path}`));
    assert.ok(res, `Expected response for ${path}`);
    assert.equal(res.status, 200);
    assertStrictSecurityHeaders(res);
    const html = await res.text();
    assert.match(html, /Fintex Australia Pty Ltd/);
    assert.match(html, /60 688 406 108/);
    assert.match(html, /contact@fintex\.au/);
  }

  const privacyHtml = await (await router(new Request("https://stampies.au/privacy"))).text();
  assert.match(privacyHtml, /APP 3/);
  assert.match(privacyHtml, /APP 5/);
  assert.match(privacyHtml, /APP 7/);
  assert.match(privacyHtml, /Spam Act 2003/);
  assert.match(privacyHtml, /geofencing/i);
  assert.match(privacyHtml, /entirely on the customer's device/i);
});

test("Customer portal GET /p/:publicCode renders separate UNTICKED marketing checkbox, APP 5 notice, and in-app Safari guidance", async () => {
  const res = await router(new Request("https://stampies.au/p/byron-coffee"));
  assert.ok(res);
  assert.equal(res.status, 200);
  assertStrictSecurityHeaders(res);
  const html = await res.text();

  const checkboxMatch = html.match(/<input[^>]*id="enroll-marketing"[^>]*>/);
  assert.ok(checkboxMatch, "Expected enroll-marketing checkbox");
  assert.doesNotMatch(checkboxMatch[0], /\bchecked\b/i, "Marketing consent checkbox must start unticked");

  assert.match(html, /APP 5 Collection Notice/);
  assert.match(html, /Open in Safari/);
  assert.match(html, /Add to Apple Wallet/);
  assert.match(html, /Add to Google Wallet/);
  assert.match(html, /Open Digital Web Pass/);
});

test("Customer portal GET /card/:passToken and /card/:passToken/preferences render live pass and zero-login Spam Act controls", async () => {
  const cardRes = await router(new Request("https://stampies.au/card/tok_abc123"));
  assert.ok(cardRes);
  assert.equal(cardRes.status, 200);
  assertStrictSecurityHeaders(cardRes);
  const cardHtml = await cardRes.text();
  assert.match(cardHtml, /id="card-qr"/);
  assert.match(cardHtml, /Copy Wi-Fi Password/);
  assert.match(cardHtml, /Add to Apple Wallet/);
  assert.match(cardHtml, /Refresh Balance/);
  assert.match(cardHtml, /href="\/card\/tok_abc123\/preferences"/);

  const prefRes = await router(new Request("https://stampies.au/card/tok_abc123/preferences"));
  assert.ok(prefRes);
  assert.equal(prefRes.status, 200);
  assertStrictSecurityHeaders(prefRes);
  const prefHtml = await prefRes.text();
  assert.match(prefHtml, /1-Tap Unsubscribe/);
  assert.match(prefHtml, /Spam Act 2003/);
  assert.match(prefHtml, /Permanently Delete My Pass/);
});

test("Merchant Web Dashboard (/app, /app/*) and Super-Admin Console (/admin, /admin/*) render SPA shells with strict CSP", async () => {
  for (const path of ["/app", "/app/studio", "/app/billing"]) {
    const res = await router(new Request(`https://stampies.au${path}`));
    assert.ok(res);
    assert.equal(res.status, 200);
    assertStrictSecurityHeaders(res);
    const html = await res.text();
    assert.match(html, /id="app-root"/);
    assert.match(html, /src="\/assets\/app\.js"/);
  }

  for (const path of ["/admin", "/admin/wallet-health"]) {
    const res = await router(new Request(`https://stampies.au${path}`));
    assert.ok(res);
    assert.equal(res.status, 200);
    assertStrictSecurityHeaders(res);
    const html = await res.text();
    assert.match(html, /id="admin-root"/);
    assert.match(html, /src="\/assets\/admin\.js"/);
  }
});

test("XSS payloads in route params and apiBase are safely HTML-escaped", async () => {
  const xssRouter = createWebRouter({
    origin: "https://stampies.au",
    apiBase: 'https://api.stampies.au/"><script>alert(1)</script>',
  });
  const payload = encodeURIComponent('<script>alert("xss")</script>');
  const res = await xssRouter(new Request(`https://stampies.au/p/${payload}`));
  assert.ok(res);
  const html = await res.text();
  assert.doesNotMatch(html, /<script>alert\(/);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">`), "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;");
});

test("Counterpress styles.css defines Light default, Dark parity tokens, self-hosted fonts, tabular-nums, 48px touch targets, and print stylesheet", async () => {
  const res = await router(new Request("https://stampies.au/assets/styles.css"));
  assert.ok(res);
  assert.equal(res.status, 200);
  assertStrictSecurityHeaders(res);
  assert.match(res.headers.get("content-type") || "", /text\/css/);
  const css = await res.text();

  for (const token of [
    "#F5F2EB",
    "#FFFFFF",
    "#141413",
    "#154734",
    "#C24124",
    "#111110",
    "#191917",
    "#4EC492",
    "Bricolage Grotesque",
    "Hanken Grotesk",
    "tabular-nums",
    "--touch-min: 48px",
    "@media print",
  ]) {
    assert.ok(css.includes(token), `Expected CSS token ${token}`);
  }

  const fontRes = await router(new Request("https://stampies.au/assets/fonts/bricolage-grotesque-700.woff2"));
  assert.ok(fontRes);
  assert.equal(fontRes.status, 200);
  assert.match(fontRes.headers.get("content-type") || "", /font\/woff2/);
  const fontBuf = Buffer.from(await fontRes.arrayBuffer());
  assert.equal(fontBuf.subarray(0, 4).toString("ascii"), "wOF2");
});

test("All static JS assets serve cleanly and path traversal returns null", async () => {
  for (const assetPath of [
    "/assets/theme.js",
    "/assets/qr.js",
    "/assets/landing.js",
    "/assets/portal.js",
    "/assets/app.js",
    "/assets/admin.js",
  ]) {
    const res = await router(new Request(`https://stampies.au${assetPath}`));
    assert.ok(res, `Expected asset ${assetPath}`);
    assert.equal(res.status, 200);
    assertStrictSecurityHeaders(res);
    assert.match(res.headers.get("content-type") || "", /javascript/);
  }

  const adminJs = await (await router(new Request("https://stampies.au/assets/admin.js"))).text();
  assert.match(adminJs, /appleCertSerial/);
  assert.match(adminJs, /apnsEnabled/);
  assert.match(adminJs, /cleanup-dead-wakes/);

  const ssrEnroll = renderEnrollPage({
    publicCode: "abc12345",
    apiBase: "https://stampies.au",
    initialData: {
      business: { name: "Byron Espresso Bar", category: "Cafe" },
      program: { rewardText: "Free Oat Flat White", target: 8, brandColor: "#154734" },
    },
  });
  assert.match(ssrEnroll, /Byron Espresso Bar/);
  assert.match(ssrEnroll, /Free Oat Flat White/);
  assert.doesNotMatch(ssrEnroll, /Loading business\.\.\./);

  const ssrCard = renderCardPage({
    passToken: "tok_abcdef1234567890",
    apiBase: "https://stampies.au",
    initialData: {
      card: {
        businessName: "Byron Espresso Bar",
        customerName: "Sam",
        rewardText: "Free Oat Flat White",
        balance: 3,
        target: 8,
        passId: "stp_0123456789abcdef0123456789abcdef",
        brandColor: "#154734",
        wifiSsid: "ByronGuest",
        wifiPassword: "roast",
        menuUrl: "https://byron.example.com/menu",
      },
      appleGrant: { token: "a".repeat(48) },
    },
    qrSvg: '<svg viewBox="0 0 29 29"></svg>',
  });
  assert.match(ssrCard, /Byron Espresso Bar/);
  assert.match(ssrCard, /3 \/ 8/);
  assert.match(ssrCard, /\/api\/v1\/public\/wallet\/apple\//);
  assert.match(ssrCard, /ByronGuest/);
  assert.doesNotMatch(ssrCard, /Loading QR\.\.\./);

  const notFound = renderPortalNotFoundPage({ apiBase: "https://stampies.au" });
  assert.match(notFound, /Loyalty card unavailable/);

  const traversal = await router(new Request("https://stampies.au/assets/../router.mjs"));
  assert.equal(traversal, null);
});

test("Pure JS QR encoder generates valid square matrices and crisp vector SVG", () => {
  const qrCodeSrc = readFileSync(new URL("../web/assets/qr.js", import.meta.url), "utf8");
  const sandbox = { TextEncoder };
  const script = new Script(qrCodeSrc);
  script.runInNewContext(sandbox);

  assert.ok(sandbox.StampiesQR);
  const shortRes = sandbox.StampiesQR.encodeMatrix("pass_opaque_12345");
  assert.equal(shortRes.size, 25); // Version 2 for 17 bytes at ECC Level M
  assert.equal(shortRes.matrix.length, shortRes.size);

  const longUrl = "https://stampies.au/p/byron-bay-specialty-coffee-roasters-2026";
  const svg = sandbox.StampiesQR.renderSvg(longUrl, { label: "Enroll QR" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /<path d="M/);
});

test("HEAD requests succeed with empty body; non-GET/HEAD and unmatched paths return null", async () => {
  const headRes = await router(new Request("https://stampies.au/", { method: "HEAD" }));
  assert.ok(headRes);
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");
  assertStrictSecurityHeaders(headRes);

  const postRes = await router(new Request("https://stampies.au/", { method: "POST" }));
  assert.equal(postRes, null);

  const deleteRes = await router(new Request("https://stampies.au/app", { method: "DELETE" }));
  assert.equal(deleteRes, null);

  const apiRes = await router(new Request("https://stampies.au/api/v1/me"));
  assert.equal(apiRes, null);

  const notFound = await router(new Request("https://stampies.au/does-not-exist"));
  assert.equal(notFound, null);
});
