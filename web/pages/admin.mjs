import { renderPage } from "../layout.mjs";

export function renderAdminPage({ apiBase = "", routePath = "/admin" } = {}) {
  const bodyHtml = `
    <section class="container">
      <div id="admin-root" aria-live="polite">
        <div class="card" style="max-width: 480px; margin: 24px auto;">
          <p class="eyebrow">Stampies Platform Super-Admin</p>
          <h1 class="page-title">Loading admin console...</h1>
          <p class="muted mb-0">Verifying platform administrator session.</p>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: "Platform Super-Admin Console - Stampies",
    description: "Stampies internal operations console for Fintex Australia Pty Ltd.",
    surface: "admin",
    apiBase,
    config: { routePath },
    navLinks: [
      { href: "/", label: "Public Site" },
      { href: "/app", label: "Merchant App" },
      { href: "/admin", label: "Super-Admin", active: true },
    ],
    bodyHtml,
    scripts: ["/assets/admin.js"],
  });
}
