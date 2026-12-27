import { renderPage } from "../layout.mjs";

const PUBLIC_NAV = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/support", label: "Support" },
  { href: "/app", label: "Sign In" },
  { href: "/app?mode=signup", label: "Start Free Trial", primary: true },
];

export function renderLandingPage({ apiBase = "" } = {}) {
  const bodyHtml = `
    <section class="container">
      <div class="hero-grid">
        <div>
          <p class="eyebrow">Built for Australian local businesses</p>
          <h1 class="hero-title">Digital loyalty stamp cards in Apple Wallet, Google Wallet &amp; Web.</h1>
          <p class="lead">
            Cafes, bakeries, barbers, salons, pet groomers, and every repeat-visit counter.
            Customers scan once, add your branded card in 3 seconds with zero app download, and earn stamps at the counter.
          </p>
          <div class="row">
            <a class="btn btn-primary" href="/app?mode=signup">Start Free Trial</a>
            <a class="btn btn-secondary" href="/app">Sign In</a>
          </div>
          <p class="caption mt-2">1-month free trial. No credit card required to start. Cancel anytime.</p>
        </div>

        <div class="card">
          <div class="row-between">
            <span class="badge badge-accent">Interactive Sample Pass</span>
            <span class="caption tabular" id="demo-status">5 / 8 stamps</span>
          </div>
          <div class="pass-card mt-2" id="demo-pass-card" style="--brand-color: #C9B8FF; --brand-ink: #17171E;">
            <div class="pass-card-header">
              <div>
                <div class="caption" style="color: inherit; opacity: 0.78;">BYRON ROASTERS</div>
                <strong style="font-size: 1.15rem;">Free Regular Coffee</strong>
              </div>
              <span class="badge" id="demo-badge" style="background: rgba(23,23,30,0.14); color: inherit; border: none;">Active</span>
            </div>
            <div class="pass-stamp-grid" id="demo-stamp-grid" aria-label="Sample stamp card progress"></div>
            <div class="row-between">
              <span class="small">Scan at counter to stamp</span>
              <div class="qr-frame" style="padding: 8px;">
                <div id="demo-qr" style="width: 72px; height: 72px;"></div>
              </div>
            </div>
          </div>
          <div class="row mt-2">
            <button type="button" class="btn btn-primary btn-sm" id="demo-add-stamp">+1 Stamp</button>
            <button type="button" class="btn btn-secondary btn-sm" id="demo-reset">Reset</button>
            <button type="button" class="btn btn-ghost btn-sm" data-demo-color="#C9B8FF">Lavender</button>
            <button type="button" class="btn btn-ghost btn-sm" data-demo-color="#1D3557">Espresso</button>
            <button type="button" class="btn btn-ghost btn-sm" data-demo-color="#2D6A4F">Matcha</button>
          </div>
        </div>
      </div>
    </section>

    <section id="how-it-works" class="container mt-4">
      <div class="grid grid-3">
        <article class="card">
          <p class="eyebrow">01 - Zero customer friction</p>
          <h2 class="section-title">No customer app required</h2>
          <p class="muted mb-0">
            Print your counter QR kit from the dashboard. Guests scan with their phone camera and save directly to Apple Wallet, Google Wallet, or a live Web Pass.
          </p>
        </article>
        <article class="card">
          <p class="eyebrow">02 - Built for rush hour</p>
          <h2 class="section-title">2-second counter stamping</h2>
          <p class="muted mb-0">
            Stamp from the Stampies iOS merchant app or any browser counter screen. Offline-resilient with automatic idempotency so double taps never double-stamp.
          </p>
        </article>
        <article class="card">
          <p class="eyebrow">03 - Australian privacy first</p>
          <h2 class="section-title">APP &amp; Spam Act compliant</h2>
          <p class="muted mb-0">
            Optional customer details, separate unticked marketing consent, on-device Wallet lock-screen reminders, and 1-tap zero-login unsubscribe on every pass.
          </p>
        </article>
      </div>
    </section>

    <section id="pricing" class="container mt-4">
      <div class="card card-hero">
        <div class="row-between">
          <div>
            <p class="eyebrow">Transparent Australian Pricing</p>
            <h2 class="page-title mb-0">Simple per-location pricing. No per-stamp fees.</h2>
          </div>
          <div class="row">
            <button type="button" class="btn btn-hero btn-sm" data-billing-cycle="month" aria-pressed="true">Monthly</button>
            <button type="button" class="btn btn-secondary btn-sm" data-billing-cycle="year" aria-pressed="false">Annual (-20%)</button>
          </div>
        </div>
        <div class="grid grid-3 mt-3">
          <div class="card" style="color: var(--text);">
            <p class="eyebrow">First Location</p>
            <div class="metric-xl tabular" id="price-first">A$39</div>
            <p class="muted small">ex GST / month (1-month free trial)</p>
            <ul class="small muted">
              <li>Unlimited customers &amp; stamps</li>
              <li>Apple Wallet, Google Wallet &amp; Web Pass</li>
              <li>Printable A4, A5 &amp; Table-Tent counter kits</li>
              <li>Live analytics &amp; CSV export</li>
            </ul>
          </div>
          <div class="card" style="color: var(--text);">
            <p class="eyebrow">Extra Locations</p>
            <div class="metric-xl tabular" id="price-extra">A$25</div>
            <p class="muted small">ex GST / additional location / month</p>
            <div class="field mt-2">
              <label for="calc-locations">Estimate locations: <strong class="tabular" id="calc-loc-label">1</strong></label>
              <input id="calc-locations" class="input" type="range" min="1" max="15" value="1">
            </div>
            <p class="small mb-0">
              Subtotal: <strong class="tabular" id="calc-subtotal">A$39.00</strong> ex GST<br>
              10% AU GST: <strong class="tabular" id="calc-gst">A$3.90</strong><br>
              Total: <strong class="tabular" id="calc-total">A$42.90</strong> / <span id="calc-period">month</span>
            </p>
          </div>
          <div class="card" style="color: var(--text);">
            <p class="eyebrow">iOS Counter App</p>
            <h3 class="section-title">App Store &amp; TestFlight</h3>
            <p class="muted small">
              Install the native Stampies Merchant app on counter iPhones and iPads for instant QR scanning, staff PIN switch, and live Pass Studio.
            </p>
            <div class="stack mt-2">
              <a class="btn btn-primary btn-block" href="/app?mode=signup">Start 1-Month Free Trial</a>
              <a class="btn btn-secondary btn-block" href="/support#ios-app">TestFlight &amp; App Store Guide</a>
            </div>
          </div>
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
        <p class="eyebrow">Legal - Australia</p>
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
        <p class="eyebrow">Legal - Australia</p>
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
        <p class="eyebrow">Support &amp; Help</p>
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
