import { renderPage } from "../layout.mjs";

const PUBLIC_NAV = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/support", label: "Support" },
  { href: "/app", label: "Sign in" },
  { href: "/app?mode=signup", label: "Start free trial", primary: true },
];

export function renderLandingPage({ apiBase = "" } = {}) {
  const bodyHtml = `
    <section class="container">
      <div class="hero-grid">
        <div>
          <h1 class="hero-title">Digital stamp cards that live in Apple Wallet.</h1>
          <p class="lead">
            Customers scan your counter QR once and save your card to Apple Wallet, Google Wallet, or Safari in three seconds. No app download, no plastic cards, built for Australian cafes, bakeries, barbers, and salons.
          </p>
          <div class="row">
            <a class="btn btn-primary" href="/app?mode=signup">Start 1-month free trial</a>
            <a class="btn btn-secondary" href="/app">Sign in</a>
          </div>
          <p class="hero-note">No card required to start. A$39 ex GST per location after trial. Cancel anytime.</p>
        </div>

        <div class="pass-stage">
          <div class="pass-card" id="demo-pass-card" style="--brand-color: #154734; --brand-ink: #FFFFFF;">
            <div class="pass-card-header">
              <div>
                <div class="pass-merchant-name">Byron Roasters</div>
                <span class="pass-field-label">Specialty Coffee</span>
              </div>
              <div class="pass-header-metric">
                <span class="pass-field-label">Stamps</span>
                <span class="pass-field-value tabular" id="demo-status">5 / 8</span>
              </div>
            </div>

            <div class="pass-stamp-strip">
              <div class="pass-stamp-grid" id="demo-stamp-grid" aria-label="Sample stamp card progress"></div>
            </div>

            <div class="pass-fields-row">
              <div>
                <span class="pass-field-label">Reward</span>
                <span class="pass-field-value">Free Regular Coffee</span>
              </div>
              <div style="text-align: right;">
                <span class="pass-field-label">Status</span>
                <span class="pass-field-value" id="demo-badge">3 to go</span>
              </div>
            </div>

            <div class="pass-barcode-foot">
              <div class="qr-frame">
                <div class="pass-qr-box" id="demo-qr"></div>
                <span class="pass-serial">STMP-BYR-0482</span>
              </div>
            </div>
          </div>

          <div class="pass-controls">
            <div class="row" style="gap: 6px;">
              <button type="button" class="btn btn-secondary btn-sm" id="demo-add-stamp">+1 Stamp</button>
              <button type="button" class="btn btn-ghost btn-sm" id="demo-reset">Reset</button>
            </div>
            <div class="swatch-row" role="group" aria-label="Pass card colour">
              <button type="button" class="swatch-btn is-active" data-demo-color="#154734" aria-label="Forest green" title="Forest"><span class="swatch-dot" style="background: #154734;"></span></button>
              <button type="button" class="swatch-btn" data-demo-color="#2B1D14" aria-label="Espresso brown" title="Espresso"><span class="swatch-dot" style="background: #2B1D14;"></span></button>
              <button type="button" class="swatch-btn" data-demo-color="#9E3A24" aria-label="Terracotta red" title="Terracotta"><span class="swatch-dot" style="background: #9E3A24;"></span></button>
              <button type="button" class="swatch-btn" data-demo-color="#1C2E4A" aria-label="Ink navy" title="Navy"><span class="swatch-dot" style="background: #1C2E4A;"></span></button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section id="how-it-works" class="container editorial-band">
      <div class="editorial-split">
        <div>
          <h2 class="band-title">Built for the 8am rush, not for spreadsheets.</h2>
          <p class="muted" style="max-width: 40ch;">
            Every part of Stampies is designed around a busy local counter: fast scanning, real Wallet lock-screen updates, and clean Australian privacy defaults.
          </p>
        </div>

        <div class="ledger-list">
          <article class="ledger-row">
            <h3>Zero app download for customers</h3>
            <p>
              Print an A4 poster, A5 counter stand, or table-tent QR kit directly from your dashboard. Guests point their phone camera and save your card to Apple Wallet, Google Wallet, or a live web pass in seconds.
            </p>
          </article>
          <article class="ledger-row">
            <h3>Two-second counter stamping</h3>
            <p>
              Scan from the native Stampies iOS app or any browser counter screen. Built-in offline queueing and idempotency keys mean double taps during rush hour never double-stamp a card.
            </p>
          </article>
          <article class="ledger-row">
            <h3>Australian privacy &amp; Spam Act native</h3>
            <p>
              Anonymous enrollment works out of the box. Marketing consent uses a separate unticked checkbox, Apple PassKit geofencing stays strictly on-device with zero GPS tracking, and every pass has 1-tap unsubscribe.
            </p>
          </article>
        </div>
      </div>
    </section>

    <section id="pricing" class="container editorial-band">
      <div class="pricing-split">
        <div>
          <h2 class="band-title">Simple per-location pricing.</h2>
          <p class="muted" style="max-width: 44ch;">
            Every new business starts with a 1-month free trial. Unlimited customers, unlimited stamps, and automatic Apple Wallet pass updates included.
          </p>

          <div class="mt-3">
            <div class="segmented" role="group" aria-label="Billing interval">
              <button type="button" class="segmented-btn is-active" data-billing-cycle="month" aria-pressed="true">Monthly</button>
              <button type="button" class="segmented-btn" data-billing-cycle="year" aria-pressed="false">Annual (-20%)</button>
            </div>
          </div>

          <div class="field mt-3" style="max-width: 340px;">
            <label for="calc-locations">Store locations: <strong class="tabular" id="calc-loc-label">1</strong></label>
            <input id="calc-locations" class="input" type="range" min="1" max="15" value="1">
          </div>

          <p class="small muted mt-2">
            Need counter iPhones or iPads set up? Read our <a href="/support#ios-app">iOS Merchant App &amp; TestFlight guide</a>.
          </p>
        </div>

        <div class="invoice-card">
          <div class="invoice-rates">
            <div>
              <span class="caption">First location</span>
              <div class="metric-xl tabular mt-1" id="price-first">A$39</div>
              <span class="caption">ex GST / month</span>
            </div>
            <div>
              <span class="caption">Each extra location</span>
              <div class="metric-xl tabular mt-1" id="price-extra">A$25</div>
              <span class="caption">ex GST / month</span>
            </div>
          </div>

          <div class="invoice-lines tabular">
            <div class="row-between">
              <span class="muted">Subtotal (ex GST)</span>
              <strong id="calc-subtotal">A$39.00</strong>
            </div>
            <div class="row-between">
              <span class="muted">Australian GST (10%)</span>
              <strong id="calc-gst">A$3.90</strong>
            </div>
          </div>

          <div class="invoice-total tabular">
            <span class="muted">Total inc GST / <span id="calc-period">month</span></span>
            <strong class="metric-lg" id="calc-total">A$42.90</strong>
          </div>

          <a class="btn btn-primary btn-block" href="/app?mode=signup">Start 1-month free trial</a>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: "Stampies - Digital Loyalty Stamp Cards for Australian Businesses",
    description: "Apple Wallet, Google Wallet & Web loyalty stamp cards for cafes, bakeries, barbers, and repeat-visit Australian businesses. A$39 ex GST/location/mo with 1-month free trial.",
    surface: "public",
    apiBase,
    navLinks: PUBLIC_NAV,
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/landing.js"],
  });
}

export function renderPrivacyPage({ apiBase = "" } = {}) {
  const bodyHtml = `
    <article class="container container-narrow">
      <div class="card prose">
        <h1 class="page-title">Privacy Policy</h1>
        <p class="small">
          Operated by <strong>Fintex Australia Pty Ltd</strong> (ABN 60 688 406 108), New South Wales, Australia.
          Privacy contact: <a href="mailto:contact@fintex.au">contact@fintex.au</a>.
        </p>

        <h2>1. Australian Privacy Principles (APP 3, APP 5 &amp; APP 7)</h2>
        <p>
          Stampies complies with the Privacy Act 1988 (Cth) and the Australian Privacy Principles (APPs).
          We collect only the minimum personal information necessary to issue and maintain a digital loyalty stamp card (APP 3).
          At enrollment, customers are given a clear APP 5 collection notice and may enroll anonymously without providing a name, email, or birthday.
        </p>

        <h2>2. Direct Marketing &amp; Spam Act 2003 Compliance (APP 7)</h2>
        <p>
          Marketing and birthday reward communications are strictly opt-in via a separate, unticked checkbox.
          Every digital pass includes a zero-login Preferences page where customers can toggle marketing consent off in one tap, update their birthday, or permanently delete their pass and personal data.
        </p>

        <h2>3. On-Device Geofencing &amp; Location Privacy</h2>
        <p>
          When a merchant configures a store address, those static store coordinates are embedded inside the Apple Wallet pass file so iOS PassKit can display the card on the customer lock screen when nearby.
          This geofencing check happens <strong>entirely on the customer's device</strong>. Stampies never collects, receives, or stores customer GPS coordinates or background location history.
        </p>

        <h2>4. Merchant Accounts &amp; Data Deletion</h2>
        <p>
          Merchant account holders may export their account data or permanently delete their account and associated data directly in the Stampies Merchant Dashboard or iOS app (Settings -> Account Deletion), or by emailing <a href="mailto:contact@fintex.au">contact@fintex.au</a>.
        </p>

        <h2>5. Security &amp; Retention</h2>
        <p>
          Pass identifiers are opaque random tokens. Customer passes and loyalty ledger events are protected in transit with TLS and accessed via scoped, short-lived cryptographic tokens.
        </p>
      </div>
    </article>
  `;

  return renderPage({
    title: "Privacy Policy - Stampies",
    description: "Stampies Privacy Policy by Fintex Australia Pty Ltd (ABN 60 688 406 108). APP 3/5/7, Spam Act 2003, and on-device geofencing.",
    surface: "public",
    apiBase,
    navLinks: PUBLIC_NAV,
    bodyHtml,
  });
}

export function renderTermsPage({ apiBase = "" } = {}) {
  const bodyHtml = `
    <article class="container container-narrow">
      <div class="card prose">
        <h1 class="page-title">Terms of Service</h1>
        <p class="small">
          These Terms govern your use of Stampies, provided by <strong>Fintex Australia Pty Ltd</strong> (ABN 60 688 406 108), NSW, Australia.
          Contact: <a href="mailto:contact@fintex.au">contact@fintex.au</a>.
        </p>

        <h2>1. Service Scope</h2>
        <p>
          Stampies provides digital loyalty stamp card creation, Apple Wallet and Google Wallet pass distribution, web pass hosting, counter stamping tools, and analytics for participating merchants.
          Merchants are solely responsible for honouring the rewards published on their loyalty programs.
        </p>

        <h2>2. Pricing, Trials &amp; GST</h2>
        <p>
          New merchant workspaces receive a 1-month free trial. Paid subscriptions are billed on the web via Stripe at A$39 ex GST per month for the first location and A$25 ex GST per month for each additional location (20% discount for annual billing), plus 10% Australian GST.
          You may cancel at any time via the Billing Portal; access continues until the end of the paid period.
        </p>

        <h2>3. Acceptable Use &amp; Spam Act 2003</h2>
        <p>
          Merchants must not send unsolicited commercial electronic messages to customers who have not explicitly opted in, and must honour all opt-out and data deletion requests promptly.
          Abuse, automated stamp fraud, or unauthorized access attempts may result in immediate account suspension.
        </p>

        <h2>4. Governing Law</h2>
        <p>
          These Terms are governed by the laws of New South Wales, Australia, subject to non-excludable guarantees under the Australian Consumer Law (ACL).
        </p>
      </div>
    </article>
  `;

  return renderPage({
    title: "Terms of Service - Stampies",
    description: "Stampies Terms of Service by Fintex Australia Pty Ltd (ABN 60 688 406 108).",
    surface: "public",
    apiBase,
    navLinks: PUBLIC_NAV,
    bodyHtml,
  });
}

export function renderSupportPage({ apiBase = "" } = {}) {
  const bodyHtml = `
    <section class="container container-narrow">
      <div class="card prose">
        <h1 class="page-title">Stampies Support</h1>
        <p class="small">
          Operated by <strong>Fintex Australia Pty Ltd</strong> (ABN 60 688 406 108), NSW, Australia.
        </p>

        <div class="grid grid-2 mt-2">
          <div class="card-inner">
            <h2 class="section-title" style="margin-top: 0;">Merchant Support</h2>
            <p class="small muted">Onboarding, Apple Wallet pass updates, counter QR kits, billing, and team setup.</p>
            <a class="btn btn-primary btn-sm" href="mailto:contact@fintex.au">Email contact@fintex.au</a>
          </div>
          <div class="card-inner">
            <h2 class="section-title" style="margin-top: 0;">Customer Pass Help</h2>
            <p class="small muted">Manage marketing preferences, update your birthday, or delete your pass directly from your digital pass card link.</p>
            <a class="btn btn-secondary btn-sm" href="/privacy">Privacy &amp; Data Rights</a>
          </div>
        </div>

        <h2 id="ios-app">iOS Merchant App (App Store &amp; TestFlight)</h2>
        <p>
          Download the Stampies Merchant iOS app to scan customer passes with your counter iPhone or iPad camera, switch staff via 4-digit PIN, and manage programs on the go.
          Need a TestFlight invite for your store team? Email <a href="mailto:contact@fintex.au">contact@fintex.au</a> with your merchant email address.
        </p>

        <h2>Apple Wallet Not Opening in Instagram or TikTok?</h2>
        <p>
          In-app browsers (Instagram, Facebook, TikTok) block direct Apple Wallet downloads on iOS. Tap the share or menu button and choose <strong>Open in Safari</strong>, then tap <strong>Add to Apple Wallet</strong>.
        </p>

        <h2>Data Access &amp; Deletion Requests (DSAR)</h2>
        <p>
          Customers can delete their pass and personal data instantly via their pass Preferences page.
          Merchants can export or permanently delete their account in <a href="/app">Merchant Dashboard -> Settings</a> or contact <a href="mailto:contact@fintex.au">contact@fintex.au</a>.
        </p>
      </div>
    </section>
  `;

  return renderPage({
    title: "Support - Stampies",
    description: "Get help with Stampies digital loyalty cards, Apple Wallet, TestFlight, and privacy requests.",
    surface: "public",
    apiBase,
    navLinks: PUBLIC_NAV,
    bodyHtml,
  });
}
