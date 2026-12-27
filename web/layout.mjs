/**
 * Shared HTML escaping, security headers, and Counterpress layout shell
 * for all 4 Stampies web surfaces.
 */

const BRAND_MARK_SVG = `<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="4" stroke="currentColor" stroke-width="1.8"/><circle cx="7.5" cy="7.5" r="1.5" fill="currentColor"/><circle cx="12.5" cy="7.5" r="1.5" fill="currentColor"/><circle cx="7.5" cy="12.5" r="1.5" fill="currentColor"/><path d="M11.1 12.5l1.1 1.1 2.2-2.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

export function sanitizeHexColor(value, fallback = "#154734") {
  const str = String(value ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(str)) {
    return str;
  }
  return fallback;
}

export function extractOrigin(urlString) {
  if (!urlString || typeof urlString !== "string") return "";
  try {
    const parsed = new URL(urlString);
    return parsed.origin;
  } catch {
    return "";
  }
}

export function buildSecurityHeaders({ apiBase = "", contentType = "text/html; charset=utf-8", cacheControl = "private, no-store" } = {}) {
  const apiOrigin = extractOrigin(apiBase);
  const connectSrc = apiOrigin ? `'self' ${apiOrigin}` : "'self'";
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");

  return {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
    "Content-Security-Policy": csp,
  };
}

export function renderPage({
  title,
  description = "Stampies - Digital loyalty stamp cards for Australian businesses.",
  surface = "public",
  apiBase = "",
  config = {},
  navLinks = [],
  bodyHtml = "",
  scripts = [],
  hideChrome = false,
  footerNote = "Fintex Australia Pty Ltd (ABN 60 688 406 108) - NSW, Australia",
}) {
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeAttr(description);
  const configJson = escapeAttr(JSON.stringify({ apiBase, surface, ...config }));

  const navItemsHtml = navLinks
    .map((item) => {
      const cls = item.primary ? "btn btn-primary btn-sm" : item.active ? "nav-link is-active" : "nav-link";
      return `<a class="${cls}" href="${escapeAttr(item.href)}">${escapeHtml(item.label)}</a>`;
    })
    .join("");

  const themeToggleHtml = `<button type="button" class="btn-icon theme-toggle" data-theme-toggle aria-label="Switch color theme" aria-pressed="false" title="Toggle Light or Dark mode"><span class="theme-toggle-label" data-theme-label>Dark</span></button>`;

  const headerHtml = hideChrome
    ? `<header class="topbar topbar-minimal no-print">
        <div class="container topbar-inner">
          <a class="brand" href="/" aria-label="Stampies home">
            <span class="brand-mark" aria-hidden="true">${BRAND_MARK_SVG}</span>
            <span class="brand-name">Stampies</span>
          </a>
          <div class="topbar-actions">
            ${themeToggleHtml}
          </div>
        </div>
      </header>`
    : `<header class="topbar no-print">
        <div class="container topbar-inner">
          <a class="brand" href="/" aria-label="Stampies home">
            <span class="brand-mark" aria-hidden="true">${BRAND_MARK_SVG}</span>
            <span class="brand-name">Stampies</span>
          </a>
          <nav class="nav-links" aria-label="Primary navigation">
            ${navItemsHtml}
          </nav>
          <div class="topbar-actions">
            ${themeToggleHtml}
          </div>
        </div>
      </header>`;

  const footerHtml = hideChrome
    ? ""
    : `<footer class="site-footer no-print">
        <div class="container footer-inner">
          <div class="footer-brand">
            <span class="brand-mark brand-mark-sm" aria-hidden="true">${BRAND_MARK_SVG}</span>
            <span>${escapeHtml(footerNote)}</span>
          </div>
          <div class="footer-links">
            <a href="/privacy">Privacy</a>
            <a href="/terms">Terms</a>
            <a href="/support">Support</a>
            <a href="/app">Merchant Dashboard</a>
          </div>
        </div>
      </footer>`;

  const scriptTags = ["/assets/theme.js", ...scripts]
    .map((src) => `<script src="${escapeAttr(src)}" defer></script>`)
    .join("\n  ");

  return `<!doctype html>
<html lang="en-AU" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="description" content="${safeDesc}">
  <meta name="theme-color" content="#F5F2EB">
  <meta name="stampies-config" content="${configJson}">
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="/assets/styles.css">
  ${scriptTags}
</head>
<body class="surface-${escapeAttr(surface)}">
  <a class="skip-link" href="#main-content">Skip to main content</a>
  ${headerHtml}
  <main id="main-content" class="main-shell">
    ${bodyHtml}
  </main>
  ${footerHtml}
</body>
</html>`;
}
