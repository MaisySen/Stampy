import { renderPage } from "../layout.mjs";

export function renderMerchantAppPage({ apiBase = "", routePath = "/app" } = {}) {
  const bodyHtml = `
    <section class="container">
      <div id="app-root" aria-live="polite">
        <div class="card" style="max-width: 480px; margin: 24px auto;">
          <p class="eyebrow">Stampies Merchant Dashboard</p>
          <h1 class="page-title">Loading workspace...</h1>
          <p class="muted mb-0">Connecting to Stampies API.</p>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: "Merchant Dashboard - Stampies",
    description: "Manage your Stampies loyalty programs, printable counter QR kits, analytics, billing, and team.",
    surface: "merchant",
    apiBase,
    config: { routePath },
    navLinks: [
      { href: "/", label: "Public Site" },
      { href: "/support", label: "Support" },
      { href: "/app", label: "Merchant Dashboard", active: true },
    ],
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/app.js"],
  });
}
