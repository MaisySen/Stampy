/**
 * Stampies Web Surfaces Router (Zero-Bundler Node ESM).
 * Serves all 4 surfaces:
 *   1. Public Site (/, /privacy, /terms, /support)
 *   2. Customer Zero-App Portal (/p/:publicCode, /card/:passToken, /card/:passToken/preferences)
 *   3. Merchant Web Dashboard (/app, /app/*)
 *   4. Platform Super-Admin Console (/admin, /admin/*)
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildSecurityHeaders } from "./layout.mjs";
import {
  renderLandingPage,
  renderPrivacyPage,
  renderSupportPage,
  renderTermsPage,
} from "./pages/public.mjs";
import {
  renderCardPage,
  renderEnrollPage,
  renderPreferencesPage,
} from "./pages/portal.mjs";
import { renderMerchantAppPage } from "./pages/merchant.mjs";
import { renderAdminPage } from "./pages/admin.mjs";

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), "assets");

const ASSET_MAP = new Map([
  ["/assets/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
  ["/assets/theme.js", { file: "theme.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/qr.js", { file: "qr.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/landing.js", { file: "landing.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/portal.js", { file: "portal.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/app.js", { file: "app.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/admin.js", { file: "admin.js", type: "application/javascript; charset=utf-8" }],
  ["/assets/fonts/bricolage-grotesque-700.woff2", { file: "fonts/bricolage-grotesque-700.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/bricolage-grotesque-800.woff2", { file: "fonts/bricolage-grotesque-800.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/hanken-grotesk-400.woff2", { file: "fonts/hanken-grotesk-400.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/hanken-grotesk-500.woff2", { file: "fonts/hanken-grotesk-500.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/hanken-grotesk-600.woff2", { file: "fonts/hanken-grotesk-600.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/hanken-grotesk-700.woff2", { file: "fonts/hanken-grotesk-700.woff2", type: "font/woff2", binary: true }],
  ["/assets/fonts/jetbrains-mono-500.woff2", { file: "fonts/jetbrains-mono-500.woff2", type: "font/woff2", binary: true }],
]);

const assetCache = new Map();

function readAsset(fileName, binary = false) {
  if (!assetCache.has(fileName)) {
    const fullPath = join(ASSETS_DIR, fileName);
    assetCache.set(fileName, binary ? readFileSync(fullPath) : readFileSync(fullPath, "utf8"));
  }
  return assetCache.get(fileName);
}

function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function createWebRouter({ origin, apiBase } = {}) {
  const safeOrigin = typeof origin === "string" ? origin.trim() : "";
  const safeApiBase = typeof apiBase === "string" ? apiBase.trim() : safeOrigin;

  function htmlResponse(html, isHead, { cacheControl = "private, no-store" } = {}) {
    const headers = buildSecurityHeaders({
      apiBase: safeApiBase,
      contentType: "text/html; charset=utf-8",
      cacheControl,
    });
    return new Response(isHead ? null : html, { status: 200, headers });
  }

  return async function handleWebRequest(request) {
    if (!request || (request.method !== "GET" && request.method !== "HEAD")) {
      return null;
    }

    const isHead = request.method === "HEAD";
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Static assets (strict allowlist)
    const asset = ASSET_MAP.get(pathname);
    if (asset) {
      const content = readAsset(asset.file, Boolean(asset.binary));
      const headers = buildSecurityHeaders({
        apiBase: safeApiBase,
        contentType: asset.type,
        cacheControl: asset.binary ? "public, max-age=86400" : "public, max-age=300",
      });
      return new Response(isHead ? null : content, { status: 200, headers });
    }

    // Surface 1: Public Site (P01-P04)
    if (pathname === "/") {
      return htmlResponse(renderLandingPage({ apiBase: safeApiBase }), isHead, {
        cacheControl: "public, max-age=60",
      });
    }
    if (pathname === "/privacy") {
      return htmlResponse(renderPrivacyPage({ apiBase: safeApiBase }), isHead, {
        cacheControl: "public, max-age=300",
      });
    }
    if (pathname === "/terms") {
      return htmlResponse(renderTermsPage({ apiBase: safeApiBase }), isHead, {
        cacheControl: "public, max-age=300",
      });
    }
    if (pathname === "/support") {
      return htmlResponse(renderSupportPage({ apiBase: safeApiBase }), isHead, {
        cacheControl: "public, max-age=300",
      });
    }

    // Surface 2: Customer Zero-App Portal (C1, C4-C7)
    const enrollMatch = pathname.match(/^\/p\/([^/]+)\/?$/);
    if (enrollMatch) {
      const publicCode = safeDecodeSegment(enrollMatch[1]);
      return htmlResponse(renderEnrollPage({ publicCode, apiBase: safeApiBase }), isHead);
    }

    const prefMatch = pathname.match(/^\/card\/([^/]+)\/preferences\/?$/);
    if (prefMatch) {
      const passToken = safeDecodeSegment(prefMatch[1]);
      return htmlResponse(renderPreferencesPage({ passToken, apiBase: safeApiBase }), isHead);
    }

    const cardMatch = pathname.match(/^\/card\/([^/]+)\/?$/);
    if (cardMatch) {
      const passToken = safeDecodeSegment(cardMatch[1]);
      return htmlResponse(renderCardPage({ passToken, apiBase: safeApiBase }), isHead);
    }

    // Surface 3: Merchant Web Dashboard (W01-W06)
    if (pathname === "/app" || pathname.startsWith("/app/")) {
      return htmlResponse(
        renderMerchantAppPage({ apiBase: safeApiBase, routePath: pathname }),
        isHead,
      );
    }

    // Surface 4: Platform Super-Admin Console (A01-A06)
    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      return htmlResponse(
        renderAdminPage({ apiBase: safeApiBase, routePath: pathname }),
        isHead,
      );
    }

    return null;
  };
}
