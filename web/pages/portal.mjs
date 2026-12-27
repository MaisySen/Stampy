import { escapeAttr, escapeHtml, renderPage } from "../layout.mjs";

export function renderEnrollPage({ publicCode, apiBase = "" } = {}) {
  const safeCode = escapeHtml(publicCode);
  const bodyHtml = `
    <section class="container container-portal">
      <div id="inapp-banner" class="alert alert-warn hidden" role="status">
        <strong>Using an in-app browser?</strong>
        <p class="small mb-0 mt-1">
          Instagram, Facebook, and TikTok browsers block Apple Wallet pass downloads on iOS.
          Tap the menu or share icon and choose <strong>Open in Safari</strong> to add this card to Apple Wallet.
        </p>
      </div>

      <div id="portal-error" class="alert alert-error hidden" role="alert"></div>

      <div class="card">
        <div class="row-between">
          <span class="eyebrow mb-0">Digital Loyalty Card</span>
          <span class="badge badge-accent" id="enroll-category">Loading...</span>
        </div>

        <div class="pass-card mt-2" id="enroll-card-preview" style="--brand-color: #C9B8FF; --brand-ink: #17171E;">
          <div class="pass-card-header">
            <div>
              <div class="caption" id="enroll-business-name" style="color: inherit; opacity: 0.8;">Loading business...</div>
              <strong id="enroll-reward-text" style="font-size: 1.2rem;">Loyalty Reward</strong>
            </div>
            <span class="badge" id="enroll-target-badge" style="background: rgba(23,23,30,0.14); color: inherit; border: none;">0 / 8</span>
          </div>
          <div class="pass-stamp-grid" id="enroll-stamp-grid" aria-hidden="true"></div>
          <p class="small mb-0" style="opacity: 0.82;">Zero app download. Save to Apple Wallet, Google Wallet, or Web.</p>
        </div>

        <form id="enroll-form" class="mt-3" novalidate>
          <p class="small muted">
            All details below are optional. You can join anonymously and start collecting stamps right away.
          </p>

          <div class="field">
            <label for="enroll-name">First Name (optional)</label>
            <input id="enroll-name" name="customerName" class="input" type="text" maxlength="60" autocomplete="given-name" placeholder="e.g. Alex">
          </div>

          <div class="grid grid-2">
            <div class="field">
              <label for="enroll-bday-day">Birthday Day (optional)</label>
              <select id="enroll-bday-day" name="birthdayDay" class="select">
                <option value="">Day</option>
                ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="enroll-bday-month">Birthday Month (optional)</label>
              <select id="enroll-bday-month" name="birthdayMonth" class="select">
                <option value="">Month</option>
                <option value="1">January</option>
                <option value="2">February</option>
                <option value="3">March</option>
                <option value="4">April</option>
                <option value="5">May</option>
                <option value="6">June</option>
                <option value="7">July</option>
                <option value="8">August</option>
                <option value="9">September</option>
                <option value="10">October</option>
                <option value="11">November</option>
                <option value="12">December</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label for="enroll-email">Email (optional)</label>
            <input id="enroll-email" name="email" class="input" type="email" autocomplete="email" placeholder="alex@example.com">
          </div>

          <label class="checkbox-row" for="enroll-marketing">
            <input id="enroll-marketing" name="marketingOptIn" type="checkbox">
            <span class="small">
              <strong>Optional marketing &amp; birthday offers:</strong>
              Yes, send me birthday rewards and occasional offers from this business. You can unsubscribe in 1 tap anytime (Spam Act 2003).
            </span>
          </label>

          <p class="caption mt-2">
            APP 5 Collection Notice: Information you choose to provide is collected by Stampies (Fintex Australia Pty Ltd, ABN 60 688 406 108) on behalf of this business to issue your loyalty card and, only if ticked above, send offers.
            See our <a href="/privacy">Privacy Policy</a>.
          </p>

          <button type="submit" class="btn btn-primary btn-block mt-2" id="enroll-submit">
            Get My Loyalty Card
          </button>
        </form>

        <div id="enroll-success" class="stack mt-3 hidden" aria-live="polite">
          <div class="alert alert-success mb-0">
            <strong>Your card is ready!</strong> Choose how you would like to keep it handy.
          </div>
          <button type="button" class="btn btn-hero btn-block hidden" id="btn-apple-wallet">
            Add to Apple Wallet
          </button>
          <button type="button" class="btn btn-secondary btn-block hidden" id="btn-google-wallet">
            Add to Google Wallet
          </button>
          <a class="btn btn-primary btn-block" id="btn-web-pass" href="#">
            Open Digital Web Pass
          </a>
        </div>
      </div>

      <p class="caption mt-2" style="text-align: center;">Program code: <span class="tabular">${safeCode}</span></p>
    </section>
  `;

  return renderPage({
    title: `Join Loyalty Program - Stampies`,
    description: "Join this digital loyalty stamp card with zero app download.",
    surface: "portal",
    apiBase,
    config: { portalView: "enroll", publicCode },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/portal.js"],
  });
}

export function renderCardPage({ passToken, apiBase = "" } = {}) {
  const safePrefHref = `/card/${encodeURIComponent(passToken)}/preferences`;
  const bodyHtml = `
    <section class="container container-portal">
      <div id="inapp-banner" class="alert alert-warn hidden" role="status">
        <strong>Using an in-app browser?</strong>
        <p class="small mb-0 mt-1">
          To add your card to Apple Wallet on iOS, tap the menu or share icon and choose <strong>Open in Safari</strong>.
        </p>
      </div>

      <div id="portal-error" class="alert alert-error hidden" role="alert"></div>

      <div class="card">
        <div class="pass-card" id="live-pass-card" style="--brand-color: #C9B8FF; --brand-ink: #17171E;">
          <div class="pass-card-header">
            <div>
              <div class="caption" id="card-business-name" style="color: inherit; opacity: 0.8;">Loading...</div>
              <strong id="card-reward-text" style="font-size: 1.2rem;">Loyalty Card</strong>
            </div>
            <span class="badge" id="card-state-badge" style="background: rgba(23,23,30,0.14); color: inherit; border: none;">Active</span>
          </div>

          <div class="row-between">
            <div class="metric-lg tabular" id="card-balance">0 / 8</div>
            <span class="small" id="card-customer-name"></span>
          </div>

          <div class="pass-stamp-grid" id="card-stamp-grid" aria-label="Stamp progress"></div>

          <div style="display: flex; justify-content: center; margin-top: 14px;">
            <div class="qr-frame">
              <div id="card-qr"></div>
              <span class="caption tabular" id="card-pass-id" style="color: #525260;">Loading QR...</span>
            </div>
          </div>
        </div>

        <div id="card-state-banner" class="alert mt-2 hidden" role="status"></div>

        <div class="stack mt-3">
          <div class="grid grid-2">
            <button type="button" class="btn btn-primary" id="card-refresh">Refresh Balance</button>
            <button type="button" class="btn btn-hero hidden" id="card-apple-wallet">Re-add to Apple Wallet</button>
            <button type="button" class="btn btn-secondary hidden" id="card-google-wallet">Add to Google Wallet</button>
          </div>

          <div id="card-wifi-box" class="card-inner hidden">
            <div class="row-between">
              <div>
                <div class="caption">In-Store Wi-Fi</div>
                <strong id="card-wifi-ssid"></strong>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="card-copy-wifi">Copy Wi-Fi Password</button>
            </div>
          </div>

          <div id="card-links-box" class="row hidden"></div>

          <a class="btn btn-ghost btn-block" href="${escapeAttr(safePrefHref)}">
            Manage Preferences &amp; Privacy
          </a>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: "Your Digital Loyalty Card - Stampies",
    description: "Live Stampies digital loyalty card.",
    surface: "portal",
    apiBase,
    config: { portalView: "card", passToken },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/portal.js"],
  });
}

export function renderPreferencesPage({ passToken, apiBase = "" } = {}) {
  const safeCardHref = `/card/${encodeURIComponent(passToken)}`;
  const bodyHtml = `
    <section class="container container-portal">
      <div id="portal-error" class="alert alert-error hidden" role="alert"></div>
      <div id="portal-status" class="alert alert-success hidden" role="status"></div>

      <div class="card">
        <div class="row-between">
          <div>
            <p class="eyebrow mb-0">Zero-Login Privacy Controls</p>
            <h1 class="page-title mb-0" style="font-size: 1.5rem;">Card Preferences</h1>
          </div>
          <a class="btn btn-ghost btn-sm" href="${escapeAttr(safeCardHref)}">Back to Card</a>
        </div>
        <p class="small muted mt-1" id="pref-business-label">Loading business details...</p>

        <div class="card-inner mt-2">
          <div class="row-between">
            <div>
              <strong>Spam Act 2003 Quick Unsubscribe</strong>
              <p class="caption mb-0">Stop all marketing and birthday messages in one tap.</p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="pref-quick-unsub">
              1-Tap Unsubscribe
            </button>
          </div>
        </div>

        <form id="pref-form" class="mt-3" novalidate>
          <div class="field">
            <label for="pref-name">First Name</label>
            <input id="pref-name" class="input" type="text" maxlength="60">
          </div>

          <div class="grid grid-2">
            <div class="field">
              <label for="pref-bday-day">Birthday Day</label>
              <select id="pref-bday-day" class="select">
                <option value="">Not set</option>
                ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="pref-bday-month">Birthday Month</label>
              <select id="pref-bday-month" class="select">
                <option value="">Not set</option>
                <option value="1">January</option>
                <option value="2">February</option>
                <option value="3">March</option>
                <option value="4">April</option>
                <option value="5">May</option>
                <option value="6">June</option>
                <option value="7">July</option>
                <option value="8">August</option>
                <option value="9">September</option>
                <option value="10">October</option>
                <option value="11">November</option>
                <option value="12">December</option>
              </select>
            </div>
          </div>

          <label class="checkbox-row" for="pref-marketing">
            <input id="pref-marketing" type="checkbox">
            <span class="small">
              <strong>Receive birthday &amp; marketing offers</strong>
              (Uncheck to opt out of all promotional messages.)
            </span>
          </label>

          <button type="submit" class="btn btn-primary btn-block mt-3" id="pref-save">
            Save Preferences
          </button>
        </form>

        <div class="card-inner mt-3" style="border-color: color-mix(in srgb, var(--red) 40%, transparent);">
          <strong style="color: var(--red);">Delete Pass &amp; Personal Data</strong>
          <p class="caption mt-1">
            Permanently deletes this loyalty pass, stamp balance, and any personal details stored for it. This cannot be undone.
          </p>
          <button type="button" class="btn btn-danger btn-block mt-1" id="pref-delete">
            Permanently Delete My Pass &amp; Data
          </button>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: "Manage Card Preferences - Stampies",
    description: "Manage marketing consent, birthday, or delete your Stampies digital loyalty card.",
    surface: "portal",
    apiBase,
    config: { portalView: "preferences", passToken },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/portal.js"],
  });
}
