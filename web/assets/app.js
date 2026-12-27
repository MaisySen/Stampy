/* Stampies Merchant Web Dashboard SPA (W01-W06) */
(function () {
  const UI = window.StampiesUI;
  const AUTH_KEY = "stampies.merchant.session";

  const state = {
    session: null,
    user: null,
    merchants: [],
    isPlatformAdmin: false,
    activeBusinessId: null,
    detail: null,
    tab: "overview",
    authMode: new URLSearchParams(window.location.search).get("mode") === "signup" ? "signup" : "login",
    wizardStep: 1,
    wizard: {
      name: "",
      category: "Cafe",
      abn: "",
      locName: "Main Counter",
      locAddress: "",
      timeZone: "Australia/Sydney",
      rewardText: "Free Regular Coffee",
      target: 8,
      dailyLimit: 3,
      cooldownSeconds: 60,
      brandColor: "#154734",
      coverStyle: "classic",
    },
    analyticsRange: "30d",
    analytics: null,
    studioPreview: "apple",
    kitLayout: "kit-a4",
    kitQr: null,
    stamperPass: null,
    cameraStream: null,
    customers: [],
    customerFilter: "all",
    customerQuery: "",
    billing: null,
    billingInterval: "month",
    billingLocations: 1,
    team: [],
    auditLogs: [],
    notice: null,
    error: null,
  };

  function loadStoredSession() {
    try {
      const raw = window.localStorage.getItem(AUTH_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try {
      if (session) {
        window.localStorage.setItem(AUTH_KEY, JSON.stringify(session));
      } else {
        window.localStorage.removeItem(AUTH_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: {} }, options || {});
    if (state.session && state.session.accessToken) {
      opts.headers.Authorization = `Bearer ${state.session.accessToken}`;
    }
    const res = await fetch(UI.apiUrl(path), opts);
    if (res.status === 401 && state.session && state.session.refreshToken && !opts._retried) {
      const refreshed = await fetch(UI.apiUrl("/api/v1/auth/refresh"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: state.session.refreshToken }),
      });
      if (refreshed.ok) {
        const nextTokens = await refreshed.json();
        saveSession(Object.assign({}, state.session, nextTokens));
        opts._retried = true;
        return api(path, opts);
      }
      saveSession(null);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function setFeedback(notice, error) {
    state.notice = notice || null;
    state.error = error || null;
  }

  function stopCamera() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((t) => t.stop());
      state.cameraStream = null;
    }
  }

  async function hydrateWorkspace() {
    const me = await api("/api/v1/me");
    state.user = me.user;
    state.merchants = Array.isArray(me.merchants) ? me.merchants : [];
    state.isPlatformAdmin = Boolean(me.isPlatformAdmin);
    if (state.merchants.length > 0) {
      const exists = state.merchants.some((m) => (m.businessId || m.id) === state.activeBusinessId);
      state.activeBusinessId = exists ? state.activeBusinessId : (state.merchants[0].businessId || state.merchants[0].id);
      await loadMerchantDetail();
    } else {
      state.activeBusinessId = null;
      state.detail = null;
    }
  }

  async function loadMerchantDetail() {
    if (!state.activeBusinessId) return;
    state.detail = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}`);
    if (state.tab === "overview") await loadAnalytics();
    if (state.tab === "customers") await loadCustomers();
    if (state.tab === "billing") await loadBilling();
    if (state.tab === "settings") await loadSettings();
  }

  async function loadAnalytics() {
    if (!state.activeBusinessId) return;
    state.analytics = await api(
      `/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/analytics?range=${encodeURIComponent(state.analyticsRange)}`,
    );
  }

  async function loadCustomers() {
    if (!state.activeBusinessId) return;
    const qs = new URLSearchParams({
      filter: state.customerFilter,
      q: state.customerQuery,
    });
    const res = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/customers?${qs}`);
    state.customers = Array.isArray(res) ? res : (res && res.customers) || [];
  }

  async function loadBilling() {
    if (!state.activeBusinessId) return;
    state.billing = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/billing`);
    state.billingLocations = Math.max(1, Number(state.billing?.locationQuota || state.billing?.locationsUsed || 1));
  }

  async function loadSettings() {
    if (!state.activeBusinessId) return;
    const [teamRes, auditRes] = await Promise.all([
      api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/team`).catch(() => ({ team: [] })),
      api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/audit-logs?limit=50`).catch(() => ({ logs: [] })),
    ]);
    state.team = Array.isArray(teamRes) ? teamRes : teamRes.team || teamRes.members || [];
    state.auditLogs = Array.isArray(auditRes) ? auditRes : auditRes.logs || auditRes.auditLogs || [];
  }

  function renderBannerHtml() {
    let html = "";
    if (state.error) {
      html += `<div class="alert alert-error" role="alert">${UI.escapeHtml(state.error)}</div>`;
    }
    if (state.notice) {
      html += `<div class="alert alert-success" role="status">${UI.escapeHtml(state.notice)}</div>`;
    }
    return html;
  }

  function renderAuthView() {
    const mode = state.authMode;
    return `
      <div class="card" style="max-width: 460px; margin: 16px auto;">
        <h1 class="page-title">${mode === "signup" ? "Start your 1-month free trial" : mode === "forgot" ? "Reset password" : "Sign in to your workspace"}</h1>
        ${renderBannerHtml()}

        ${mode === "login" ? `
          <form id="auth-login-form" class="mt-2">
            <div class="field">
              <label for="login-email">Work email</label>
              <input id="login-email" class="input" type="email" required autocomplete="email">
            </div>
            <div class="field">
              <label for="login-password">Password</label>
              <input id="login-password" class="input" type="password" required autocomplete="current-password">
            </div>
            <button type="submit" class="btn btn-primary btn-block">Sign In</button>
          </form>
          <div class="row-between mt-2">
            <button type="button" class="btn btn-ghost btn-sm" data-auth-mode="signup">Create Account</button>
            <button type="button" class="btn btn-ghost btn-sm" data-auth-mode="forgot">Forgot Password?</button>
          </div>
        ` : ""}

        ${mode === "signup" ? `
          <form id="auth-signup-form" class="mt-2">
            <div class="field">
              <label for="signup-name">Your full name</label>
              <input id="signup-name" class="input" type="text" required autocomplete="name">
            </div>
            <div class="field">
              <label for="signup-email">Work email</label>
              <input id="signup-email" class="input" type="email" required autocomplete="email">
            </div>
            <div class="field">
              <label for="signup-password">Password (min 8 characters)</label>
              <input id="signup-password" class="input" type="password" minlength="8" required autocomplete="new-password">
            </div>
            <label class="checkbox-row" for="signup-terms">
              <input id="signup-terms" type="checkbox" required>
              <span class="small">I agree to the Stampies <a href="/terms">Terms of Service</a> and <a href="/privacy">Privacy Policy</a>.</span>
            </label>
            <button type="submit" class="btn btn-primary btn-block mt-2">Create Merchant Account</button>
          </form>
          <div class="mt-2">
            <button type="button" class="btn btn-ghost btn-sm" data-auth-mode="login">Already have an account? Sign In</button>
          </div>
        ` : ""}

        ${mode === "forgot" ? `
          <form id="auth-forgot-form" class="mt-2">
            <div class="field">
              <label for="forgot-email">Account email</label>
              <input id="forgot-email" class="input" type="email" required autocomplete="email">
            </div>
            <button type="submit" class="btn btn-primary btn-block">Send Reset Link</button>
          </form>
          <div class="mt-2">
            <button type="button" class="btn btn-ghost btn-sm" data-auth-mode="login">Back to Sign In</button>
          </div>
        ` : ""}
      </div>
    `;
  }

  function renderOnboardingWizard() {
    const w = state.wizard;
    const step = state.wizardStep;
    return `
      <div class="card" style="max-width: 620px; margin: 16px auto;">
        <div class="row-between">
          <h1 class="page-title mb-0">Set up your loyalty program</h1>
          <span class="badge badge-accent tabular">Step ${step} / 4</span>
        </div>
        ${renderBannerHtml()}

        <form id="wizard-form" class="mt-2">
          ${step === 1 ? `
            <div class="field">
              <label for="wiz-name">Business name</label>
              <input id="wiz-name" class="input" type="text" required value="${UI.escapeHtml(w.name)}" placeholder="e.g. Byron Roasters">
            </div>
            <div class="field">
              <label for="wiz-category">Business category</label>
              <select id="wiz-category" class="select">
                ${["Cafe", "Bakery", "Barber", "Salon", "Restaurant", "Pet Groomer", "Car Wash", "Retail", "Other"]
                  .map((c) => `<option value="${c}" ${w.category === c ? "selected" : ""}>${c}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="field">
              <label for="wiz-abn">ABN (optional)</label>
              <input id="wiz-abn" class="input" type="text" value="${UI.escapeHtml(w.abn)}" placeholder="60 688 406 108">
            </div>
          ` : ""}

          ${step === 2 ? `
            <div class="field">
              <label for="wiz-loc-name">Primary location name</label>
              <input id="wiz-loc-name" class="input" type="text" required value="${UI.escapeHtml(w.locName)}">
            </div>
            <div class="field">
              <label for="wiz-loc-addr">Store street address</label>
              <input id="wiz-loc-addr" class="input" type="text" required value="${UI.escapeHtml(w.locAddress)}" placeholder="123 George St, Sydney NSW 2000">
            </div>
            <div class="field">
              <label for="wiz-tz">Time zone</label>
              <select id="wiz-tz" class="select">
                ${["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth", "Australia/Hobart", "Australia/Darwin"]
                  .map((tz) => `<option value="${tz}" ${w.timeZone === tz ? "selected" : ""}>${tz}</option>`)
                  .join("")}
              </select>
            </div>
          ` : ""}

          ${step === 3 ? `
            <div class="field">
              <label for="wiz-reward">Reward description</label>
              <input id="wiz-reward" class="input" type="text" required value="${UI.escapeHtml(w.rewardText)}">
            </div>
            <div class="grid grid-3">
              <div class="field">
                <label for="wiz-target">Stamps target</label>
                <input id="wiz-target" class="input tabular" type="number" min="2" max="20" required value="${w.target}">
              </div>
              <div class="field">
                <label for="wiz-daily">Daily limit</label>
                <input id="wiz-daily" class="input tabular" type="number" min="1" max="20" value="${w.dailyLimit}">
              </div>
              <div class="field">
                <label for="wiz-cooldown">Cooldown (sec)</label>
                <input id="wiz-cooldown" class="input tabular" type="number" min="0" max="3600" value="${w.cooldownSeconds}">
              </div>
            </div>
          ` : ""}

          ${step === 4 ? `
            <div class="grid grid-2">
              <div class="field">
                <label for="wiz-color">Card brand color</label>
                <input id="wiz-color" class="input" type="color" value="${UI.escapeHtml(w.brandColor)}">
              </div>
              <div class="field">
                <label for="wiz-cover">Cover style</label>
                <select id="wiz-cover" class="select">
                  ${["classic", "minimal", "bold", "editorial"]
                    .map((s) => `<option value="${s}" ${w.coverStyle === s ? "selected" : ""}>${s}</option>`)
                    .join("")}
                </select>
              </div>
            </div>
            <div class="card-inner mt-2">
              <strong>Ready to launch:</strong>
              <p class="small muted mb-0 mt-1">
                ${UI.escapeHtml(w.name || "Your Business")} - ${UI.escapeHtml(w.rewardText)} (${w.target} stamps) at ${UI.escapeHtml(w.locName)}.
              </p>
            </div>
          ` : ""}

          <div class="row-between mt-3">
            ${step > 1 ? `<button type="button" class="btn btn-secondary" id="wiz-prev">Back</button>` : `<span></span>`}
            <button type="submit" class="btn btn-primary">${step < 4 ? "Continue" : "Launch Workspace"}</button>
          </div>
        </form>
      </div>
    `;
  }

  function renderOverviewTab() {
    const a = state.analytics || {
      stampsGiven: 0,
      activePasses: 0,
      uniqueVisitors: 0,
      repeatRate: 0,
      redemptionCount: 0,
      redemptionRate: 0,
      split: { QR: 0, Staff: 0, NFC: 0 },
      series: [],
      recent: [],
    };
    const series = Array.isArray(a.series) ? a.series : [];
    const maxVal = Math.max(1, ...series.map((pt) => Number(pt.stamps) || 0));

    return `
      <div class="stack">
        <div class="row-between">
          <div>
            <h2 class="page-title mb-0">${UI.escapeHtml(state.detail?.merchant?.name || "Workspace")}</h2>
          </div>
          <div class="row">
            <div class="segmented" role="group" aria-label="Analytics range">
              ${["7d", "30d", "90d", "all"]
                .map((r) => `<button type="button" class="segmented-btn ${state.analyticsRange === r ? "is-active" : ""}" data-range="${r}">${r.toUpperCase()}</button>`)
                .join("")}
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv">Export CSV</button>
          </div>
        </div>

        <div class="metric-strip">
          <div class="metric-cell">
            <span class="caption">Stamps Given</span>
            <div class="metric-lg tabular mt-1">${Number(a.stampsGiven || 0)}</div>
          </div>
          <div class="metric-cell">
            <span class="caption">Active Passes</span>
            <div class="metric-lg tabular mt-1">${Number(a.activePasses || 0)}</div>
          </div>
          <div class="metric-cell">
            <span class="caption">Repeat Rate</span>
            <div class="metric-lg tabular mt-1">${Math.round(Number(a.repeatRate || 0) * 100)}%</div>
          </div>
          <div class="metric-cell">
            <span class="caption">Redemptions</span>
            <div class="metric-lg tabular mt-1">${Number(a.redemptionCount || 0)}</div>
          </div>
        </div>

        <div class="card">
          <div class="row-between">
            <h3 class="section-title mb-0">Stamp Activity</h3>
            <span class="caption tabular">QR: ${a.split?.QR || 0} - Staff: ${a.split?.Staff || 0} - NFC: ${a.split?.NFC || 0}</span>
          </div>
          <div class="chart-bars" aria-label="Stamps over time">
            ${series.length === 0
              ? `<p class="muted small">No stamp activity yet in this range.</p>`
              : series
                  .map((pt) => {
                    const pct = Math.max(8, Math.round(((Number(pt.stamps) || 0) / maxVal) * 124));
                    return `<div class="chart-col"><span class="caption tabular">${Number(pt.stamps) || 0}</span><div class="chart-bar" style="height: ${pct}px;"></div><span class="caption">${UI.escapeHtml(pt.label || pt.date || "")}</span></div>`;
                  })
                  .join("")}
          </div>
        </div>

        <div class="card">
          <h3 class="section-title">Recent Counter Events</h3>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Event</th><th>Method</th><th>Member</th><th>Time</th></tr>
              </thead>
              <tbody>
                ${(a.recent || []).length === 0
                  ? `<tr><td colspan="4" class="muted">No recent events.</td></tr>`
                  : (a.recent || [])
                      .map((ev) => `<tr><td>${UI.escapeHtml(ev.kind || ev.type || "stamp")}</td><td>${UI.escapeHtml(ev.method || "QR")}</td><td>${UI.escapeHtml(ev.customerName || ev.passId || "Guest")}</td><td class="tabular">${UI.escapeHtml(UI.formatAuDate(ev.createdAt))}</td></tr>`)
                      .join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderStudioTab() {
    const program = (state.detail?.programs || [])[0] || {
      id: "",
      rewardText: "Free Regular Coffee",
      target: 8,
      brandColor: "#154734",
      coverStyle: "classic",
      publicCode: "",
    };
    const bg = /^#[0-9a-fA-F]{6}$/.test(program.brandColor || "") ? program.brandColor : "#154734";
    const contrast = UI.pickInkForHex(bg);
    const ratioLabel = `${contrast.ratio.toFixed(2)}:1 ${contrast.ratio >= 7 ? "WCAG AAA" : contrast.ratio >= 4.5 ? "WCAG AA" : "Low Contrast"}`;
    const badgeCls = contrast.ratio >= 4.5 ? "badge-green" : "badge-amber";
    const iconHtml = UI.stampIconSvg ? UI.stampIconSvg() : "&#10003;";
    const presets = ["#154734", "#2B1D14", "#9E3A24", "#1C2E4A", "#1F2421", "#3B5E4D"];

    return `
      <div class="stack">
        <div class="row-between">
          <h2 class="page-title mb-0">Pass Studio</h2>
          <span class="badge ${badgeCls} tabular" id="studio-contrast-badge">${UI.escapeHtml(ratioLabel)}</span>
        </div>

        <div class="grid grid-2">
          <form id="studio-form" class="card">
            <div class="field">
              <label for="studio-reward">Reward text</label>
              <input id="studio-reward" class="input" type="text" value="${UI.escapeHtml(program.rewardText || "")}" required>
            </div>
            <div class="grid grid-2">
              <div class="field">
                <label for="studio-target">Stamp target</label>
                <input id="studio-target" class="input tabular" type="number" min="2" max="20" value="${Number(program.target || 8)}">
              </div>
              <div class="field">
                <label for="studio-color">Brand colour</label>
                <input id="studio-color" class="input" type="color" value="${UI.escapeHtml(bg)}">
              </div>
            </div>
            <div class="field">
              <label>Curated palette</label>
              <div class="swatch-row">
                ${presets
                  .map((hex) => `<button type="button" class="swatch-btn ${bg.toLowerCase() === hex.toLowerCase() ? "is-active" : ""}" data-studio-swatch="${hex}" aria-label="Select colour ${hex}"><span class="swatch-dot" style="background: ${hex};"></span></button>`)
                  .join("")}
              </div>
            </div>
            <div class="field">
              <label for="studio-cover">Cover style</label>
              <select id="studio-cover" class="select">
                ${["classic", "minimal", "bold", "editorial", "forest"]
                  .map((s) => `<option value="${s}" ${(program.coverStyle || "classic") === s ? "selected" : ""}>${s}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="row mt-2">
              <button type="submit" class="btn btn-secondary">Save Draft</button>
              <button type="button" class="btn btn-primary" id="studio-publish">Publish Program</button>
            </div>
            ${program.publicCode ? `
              <p class="small muted mt-2 mb-0">
                Public enrollment link: <a href="/p/${encodeURIComponent(program.publicCode)}" target="_blank">/p/${UI.escapeHtml(program.publicCode)}</a>
              </p>
            ` : ""}
          </form>

          <div class="card">
            <div class="row-between">
              <span class="small muted">Live Wallet Preview</span>
              <div class="segmented" role="group" aria-label="Wallet format">
                ${["apple", "google", "web"]
                  .map((p) => `<button type="button" class="segmented-btn ${state.studioPreview === p ? "is-active" : ""}" data-studio-preview="${p}">${p.charAt(0).toUpperCase() + p.slice(1)}</button>`)
                  .join("")}
              </div>
            </div>
            <div class="pass-stage mt-3">
              <div class="pass-card" id="studio-live-card" style="--brand-color: ${UI.escapeHtml(bg)}; --brand-ink: ${UI.escapeHtml(contrast.ink)};">
                <div class="pass-card-header">
                  <div>
                    <div class="pass-merchant-name">${UI.escapeHtml(state.detail?.merchant?.name || "Your Business")}</div>
                    <span class="pass-field-label">${state.studioPreview.toUpperCase()} WALLET</span>
                  </div>
                  <div class="pass-header-metric">
                    <span class="pass-field-label">Stamps</span>
                    <span class="pass-field-value tabular">3 / ${Number(program.target || 8)}</span>
                  </div>
                </div>
                <div class="pass-stamp-strip">
                  <div class="pass-stamp-grid">
                    ${Array.from({ length: Math.min(12, Number(program.target || 8)) }, (_, i) => `<div class="pass-stamp-dot ${i < 3 ? "is-filled" : ""}"><span>${i < 3 ? iconHtml : i + 1}</span></div>`).join("")}
                  </div>
                </div>
                <div class="pass-fields-row mb-0">
                  <div>
                    <span class="pass-field-label">Reward</span>
                    <span class="pass-field-value" id="studio-preview-reward">${UI.escapeHtml(program.rewardText || "Free Reward")}</span>
                  </div>
                  <div style="text-align: right;">
                    <span class="pass-field-label">Contrast</span>
                    <span class="pass-field-value">Auto ink</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderCounterKitTab() {
    const locations = state.detail?.locations || [];
    const programs = state.detail?.programs || [];
    const program = programs[0] || {};
    const fallbackUrl = program.publicCode ? `${window.location.origin}/p/${program.publicCode}` : `${window.location.origin}/p/demo`;
    const qrUrl = (state.kitQr && state.kitQr.url) || fallbackUrl;

    return `
      <div class="stack">
        <div class="row-between no-print">
          <h2 class="page-title mb-0">Counter QR Signage</h2>
          <div class="row">
            <button type="button" class="btn btn-secondary btn-sm" id="kit-generate">Generate Fresh Counter QR</button>
            <button type="button" class="btn btn-primary btn-sm" id="kit-print">Print Counter Kit</button>
          </div>
        </div>

        <div class="row no-print">
          <div class="segmented" role="group" aria-label="Print size">
            <button type="button" class="segmented-btn ${state.kitLayout === "kit-a4" ? "is-active" : ""}" data-kit-layout="kit-a4">A4 Poster</button>
            <button type="button" class="segmented-btn ${state.kitLayout === "kit-a5" ? "is-active" : ""}" data-kit-layout="kit-a5">A5 Stand</button>
            <button type="button" class="segmented-btn ${state.kitLayout === "kit-tent" ? "is-active" : ""}" data-kit-layout="kit-tent">Table-Tent</button>
          </div>
          <select id="kit-location" class="select" style="width: auto; min-width: 180px;">
            ${locations.map((l) => `<option value="${UI.escapeHtml(l.id)}">${UI.escapeHtml(l.name)}</option>`).join("")}
          </select>
        </div>

        <div class="kit-preview ${UI.escapeHtml(state.kitLayout)}" id="kit-print-area">
          <p class="small" style="color: #154734; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin: 0 0 6px;">${UI.escapeHtml(state.detail?.merchant?.name || "Stampies Partner")}</p>
          <h3 class="page-title" style="color: #141413;">Scan to Collect Stamps</h3>
          <p style="color: #57534E; margin-top: 0;">${UI.escapeHtml(program.rewardText || "Collect stamps for a free reward")} - Zero app download.</p>
          <div id="kit-qr-svg" style="display: flex; justify-content: center; margin: 20px 0;"></div>
          <p class="small mono" style="color: #57534E; word-break: break-all;">${UI.escapeHtml(qrUrl)}</p>
          <p class="caption" style="color: #756F68;">Apple Wallet - Google Wallet - Instant Web Pass - Powered by Stampies</p>
        </div>
      </div>
    `;
  }

  function renderStamperTab() {
    const locations = state.detail?.locations || [];
    const p = state.stamperPass;
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Web Counter Stamper</h2>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <h3 class="section-title">Find Customer Pass</h3>
            <div class="field">
              <label for="stamper-location">Counter location</label>
              <select id="stamper-location" class="select">
                ${locations.map((l) => `<option value="${UI.escapeHtml(l.id)}">${UI.escapeHtml(l.name)}</option>`).join("")}
              </select>
            </div>
            <form id="stamper-lookup-form" class="row">
              <input id="stamper-pass-input" class="input" style="flex: 1;" type="text" placeholder="Scan or enter Pass ID" required>
              <button type="submit" class="btn btn-primary">Look Up</button>
            </form>
            <div class="row mt-2">
              <button type="button" class="btn btn-secondary btn-sm" id="stamper-camera-start">Start Camera Scanner</button>
              <button type="button" class="btn btn-ghost btn-sm" id="stamper-camera-stop">Stop Camera</button>
            </div>
            <video id="stamper-video" class="camera-preview mt-2 hidden" playsinline muted></video>
          </div>

          <div class="card">
            <h3 class="section-title">Active Customer Card</h3>
            ${!p ? `<p class="muted">Scan a customer QR code or enter a Pass ID to issue a stamp or redeem a reward.</p>` : `
              <div class="card-inner">
                <div class="row-between">
                  <strong>${UI.escapeHtml(p.customerName || "Anonymous Member")}</strong>
                  <span class="badge ${p.rewardAvailable ? "badge-green" : "badge-accent"}">${UI.escapeHtml(p.state || "active")}</span>
                </div>
                <div class="metric-lg tabular mt-2">${Number(p.balance || 0)} / ${Number(p.target || 8)}</div>
                <p class="caption tabular mt-1 mb-0">Pass ID: ${UI.escapeHtml(p.passId || p.id || "")}</p>
              </div>
              <div class="grid grid-2 mt-2">
                <button type="button" class="btn btn-primary" id="btn-issue-stamp">+1 Stamp</button>
                <button type="button" class="btn btn-success" id="btn-redeem-reward" ${p.rewardAvailable || Number(p.balance || 0) >= Number(p.target || 8) ? "" : "disabled"}>Redeem Reward</button>
              </div>
            `}
          </div>
        </div>
      </div>
    `;
  }

  function renderCustomersTab() {
    return `
      <div class="stack">
        <div class="row-between">
          <h2 class="page-title mb-0">Customers</h2>
          <form id="customer-search-form" class="row">
            <input id="customer-query" class="input" style="width: 210px;" type="search" value="${UI.escapeHtml(state.customerQuery)}" placeholder="Search name or pass">
            <select id="customer-filter" class="select" style="width: auto;">
              ${["all", "reward-ready", "lapsed", "birthdays", "opted-in"]
                .map((f) => `<option value="${f}" ${state.customerFilter === f ? "selected" : ""}>${f}</option>`)
                .join("")}
            </select>
            <button type="submit" class="btn btn-secondary btn-sm">Filter</button>
          </form>
        </div>

        <div class="card">
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Member</th><th>Balance</th><th>State</th><th>Marketing Opt-In</th></tr>
              </thead>
              <tbody>
                ${state.customers.length === 0
                  ? `<tr><td colspan="4" class="muted">No customers match this filter.</td></tr>`
                  : state.customers
                      .map((c) => `<tr><td>${UI.escapeHtml(c.customerName || "Anonymous")}</td><td class="tabular">${Number(c.balance || 0)} / ${Number(c.target || 8)}</td><td>${UI.escapeHtml(c.state || "active")}</td><td>${c.marketingOptIn ? "Opted In" : "No"}</td></tr>`)
                      .join("")}
              </tbody>
            </table>
          </div>
        </div>

        <form id="winback-form" class="card">
          <h3 class="section-title">Send Win-Back Campaign (Opted-In Only)</h3>
          <p class="caption">Spam Act 2003: Only customers who explicitly ticked marketing consent will be queued.</p>
          <div class="field">
            <label for="winback-message">Offer message</label>
            <textarea id="winback-message" class="textarea" required placeholder="We miss you! Show your card this week for double stamps."></textarea>
          </div>
          <button type="submit" class="btn btn-primary">Send to Opted-In Customers</button>
        </form>
      </div>
    `;
  }

  function renderBillingTab() {
    const b = state.billing || { plan: "trial", trialEndsAt: null, locationQuota: 1, locationsUsed: 1, monthlyAudExGst: 39, stripeConfigured: false };
    const locs = Math.max(1, state.billingLocations);
    const discount = state.billingInterval === "year" ? 0.8 : 1;
    const monthlyEx = (39 + Math.max(0, locs - 1) * 25) * discount;
    const billedEx = state.billingInterval === "year" ? monthlyEx * 12 : monthlyEx;
    const gst = billedEx * 0.1;
    const totalInc = billedEx + gst;

    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Subscription &amp; AU GST</h2>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <span class="caption">Current Plan</span>
            <div class="row-between mt-1">
              <strong style="font-size: 1.4rem; text-transform: uppercase;">${UI.escapeHtml(b.plan || "trial")}</strong>
              <span class="badge badge-accent tabular">${Number(b.locationsUsed || 1)} / ${Number(b.locationQuota || 1)} locations</span>
            </div>
            ${b.trialEndsAt ? `<p class="small muted mt-2">Free trial ends: <span class="tabular">${UI.escapeHtml(UI.formatAuDate(b.trialEndsAt))}</span></p>` : ""}
            <div class="mt-3">
              <button type="button" class="btn btn-secondary btn-block" id="btn-stripe-portal">Manage Billing in Stripe Portal</button>
            </div>
          </div>

          <div class="card">
            <h3 class="section-title">Plan Calculator</h3>
            <p class="caption">A$39 ex GST first location + A$25 ex GST per extra location. Annual saves 20%.</p>
            <div class="row mt-2">
              <button type="button" class="btn ${state.billingInterval === "month" ? "btn-primary" : "btn-secondary"} btn-sm" data-bill-int="month">Monthly</button>
              <button type="button" class="btn ${state.billingInterval === "year" ? "btn-primary" : "btn-secondary"} btn-sm" data-bill-int="year">Annual (-20%)</button>
            </div>
            <div class="field mt-2">
              <label for="bill-locs">Locations: <strong class="tabular">${locs}</strong></label>
              <input id="bill-locs" class="input" type="number" min="1" max="50" value="${locs}">
            </div>
            <div class="card-inner small tabular">
              <div class="row-between"><span>Subtotal (ex GST)</span><strong>A$${billedEx.toFixed(2)}</strong></div>
              <div class="row-between mt-1"><span>Australian GST (10%)</span><strong>A$${gst.toFixed(2)}</strong></div>
              <div class="row-between mt-1"><span>Total (inc GST) / ${state.billingInterval}</span><strong>A$${totalInc.toFixed(2)}</strong></div>
            </div>
            <button type="button" class="btn btn-primary btn-block mt-2" id="btn-stripe-checkout">
              Continue to Stripe Checkout
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderSettingsTab() {
    const locations = state.detail?.locations || [];
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Locations, Team &amp; Account</h2>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <h3 class="section-title">Locations (${locations.length})</h3>
            <ul class="small muted">
              ${locations.map((l) => `<li><strong>${UI.escapeHtml(l.name)}</strong> - ${UI.escapeHtml(l.address || "")}</li>`).join("")}
            </ul>
            <form id="add-location-form" class="mt-2">
              <div class="field">
                <label for="new-loc-name">New location name</label>
                <input id="new-loc-name" class="input" type="text" required placeholder="Surry Hills">
              </div>
              <div class="field">
                <label for="new-loc-addr">Address</label>
                <input id="new-loc-addr" class="input" type="text" required placeholder="45 Crown St, Surry Hills NSW">
              </div>
              <button type="submit" class="btn btn-secondary btn-sm">Add Location</button>
            </form>
          </div>

          <div class="card">
            <h3 class="section-title">Team &amp; Staff Invites</h3>
            <ul class="small muted">
              ${state.team.length === 0
                ? `<li>Owner account active. Invite baristas or managers below.</li>`
                : state.team.map((m) => `<li><strong>${UI.escapeHtml(m.name || m.email)}</strong> (${UI.escapeHtml(m.role || "staff")})</li>`).join("")}
            </ul>
            <form id="invite-staff-form" class="mt-2">
              <div class="field">
                <label for="invite-email">Staff email</label>
                <input id="invite-email" class="input" type="email" required placeholder="staff@cafe.com.au">
              </div>
              <div class="field">
                <label for="invite-role">Role</label>
                <select id="invite-role" class="select">
                  <option value="staff">Staff</option>
                  <option value="manager">Manager</option>
                </select>
              </div>
              <button type="submit" class="btn btn-secondary btn-sm">Send Staff Invite</button>
            </form>
          </div>
        </div>

        <div class="card">
          <h3 class="section-title">Recent Audit Logs</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Action</th><th>Actor</th><th>Time</th></tr></thead>
              <tbody>
                ${state.auditLogs.length === 0
                  ? `<tr><td colspan="3" class="muted">No audit events recorded yet.</td></tr>`
                  : state.auditLogs.slice(0, 15).map((l) => `<tr><td>${UI.escapeHtml(l.action || l.event || "")}</td><td>${UI.escapeHtml(l.actorEmail || l.actorId || "System")}</td><td class="tabular">${UI.escapeHtml(UI.formatAuDate(l.createdAt))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card">
            <h3 class="section-title">Webhooks &amp; Data Export</h3>
            <p class="small muted">Stripe webhook endpoint: <code>/api/v1/webhooks/stripe</code> (signature verified).</p>
            <button type="button" class="btn btn-secondary" id="btn-account-export">Export Account Data (JSON)</button>
          </div>

          <form id="delete-account-form" class="card" style="border-color: color-mix(in srgb, var(--red) 40%, transparent);">
            <h3 class="section-title" style="color: var(--red);">Delete Account (Permanent)</h3>
            <p class="caption">Apple Guideline 5.1.1(v): Permanently deletes your merchant login and optionally owned businesses.</p>
            <div class="field">
              <label for="del-password">Current password</label>
              <input id="del-password" class="input" type="password" required>
            </div>
            <div class="field">
              <label for="del-confirm">Type DELETE to confirm</label>
              <input id="del-confirm" class="input" type="text" required placeholder="DELETE">
            </div>
            <button type="submit" class="btn btn-danger btn-block">Permanently Delete Account</button>
          </form>
        </div>
      </div>
    `;
  }

  function renderWorkspace() {
    const tabs = [
      { id: "overview", label: "Overview & Analytics" },
      { id: "studio", label: "Pass Studio" },
      { id: "kit", label: "Counter QR Kit" },
      { id: "stamper", label: "Web Stamper" },
      { id: "customers", label: "Customers" },
      { id: "billing", label: "Billing & GST" },
      { id: "settings", label: "Team & Settings" },
    ];

    let panelHtml = "";
    if (state.tab === "overview") panelHtml = renderOverviewTab();
    else if (state.tab === "studio") panelHtml = renderStudioTab();
    else if (state.tab === "kit") panelHtml = renderCounterKitTab();
    else if (state.tab === "stamper") panelHtml = renderStamperTab();
    else if (state.tab === "customers") panelHtml = renderCustomersTab();
    else if (state.tab === "billing") panelHtml = renderBillingTab();
    else if (state.tab === "settings") panelHtml = renderSettingsTab();

    return `
      <div class="app-layout">
        <aside class="sidebar no-print" aria-label="Merchant workspace navigation">
          <div class="field mb-0" style="padding: 4px 6px 10px;">
            <label for="merchant-switcher" class="caption">Business</label>
            <select id="merchant-switcher" class="select">
              ${state.merchants.map((m) => { const bid = m.businessId || m.id; return `<option value="${UI.escapeHtml(bid)}" ${bid === state.activeBusinessId ? "selected" : ""}>${UI.escapeHtml(m.name)}</option>`; }).join("")}
            </select>
          </div>
          ${tabs.map((t) => `<button type="button" class="sidebar-btn ${state.tab === t.id ? "is-active" : ""}" data-tab="${t.id}">${t.label}</button>`).join("")}
          ${state.isPlatformAdmin ? `<a class="sidebar-btn" href="/admin">Super-Admin Console</a>` : ""}
          <button type="button" class="sidebar-btn" id="btn-logout" style="color: var(--red);">Sign Out</button>
        </aside>
        <div>
          ${renderBannerHtml()}
          ${panelHtml}
        </div>
      </div>
    `;
  }

  function render() {
    const root = document.getElementById("app-root");
    if (!root) return;
    if (!state.session) {
      root.innerHTML = renderAuthView();
    } else if (state.merchants.length === 0) {
      root.innerHTML = renderOnboardingWizard();
    } else {
      root.innerHTML = renderWorkspace();
    }
    bindEvents();
    if (state.tab === "kit" && state.detail) {
      const host = document.getElementById("kit-qr-svg");
      const program = (state.detail.programs || [])[0] || {};
      const url = (state.kitQr && state.kitQr.url) || `${window.location.origin}/p/${program.publicCode || "demo"}`;
      if (host && window.StampiesQR) {
        window.StampiesQR.mountSvg(host, url, { label: "Counter enrollment QR code" });
      }
    }
  }

  function bindEvents() {
    // Auth mode switches
    document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.authMode = btn.getAttribute("data-auth-mode");
        setFeedback(null, null);
        render();
      });
    });

    const loginForm = document.getElementById("auth-login-form");
    if (loginForm) {
      loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        setFeedback(null, null);
        try {
          const email = document.getElementById("login-email").value.trim();
          const password = document.getElementById("login-password").value;
          const res = await api("/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password }),
          });
          saveSession({ accessToken: res.accessToken, refreshToken: res.refreshToken });
          await hydrateWorkspace();
          render();
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    const signupForm = document.getElementById("auth-signup-form");
    if (signupForm) {
      signupForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        setFeedback(null, null);
        try {
          const name = document.getElementById("signup-name").value.trim();
          const email = document.getElementById("signup-email").value.trim();
          const password = document.getElementById("signup-password").value;
          const acceptedTerms = Boolean(document.getElementById("signup-terms").checked);
          const res = await api("/api/v1/auth/signup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, email, password, acceptedTerms }),
          });
          saveSession({ accessToken: res.accessToken, refreshToken: res.refreshToken });
          await hydrateWorkspace();
          render();
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    const forgotForm = document.getElementById("auth-forgot-form");
    if (forgotForm) {
      forgotForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        setFeedback(null, null);
        try {
          const email = document.getElementById("forgot-email").value.trim();
          await api("/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          setFeedback("If that email exists, a password reset link has been sent.", null);
          state.authMode = "login";
          render();
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    // 4-step onboarding wizard
    const wizForm = document.getElementById("wizard-form");
    if (wizForm) {
      const prev = document.getElementById("wiz-prev");
      if (prev) {
        prev.addEventListener("click", () => {
          state.wizardStep = Math.max(1, state.wizardStep - 1);
          render();
        });
      }
      wizForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        setFeedback(null, null);
        const w = state.wizard;
        if (state.wizardStep === 1) {
          w.name = document.getElementById("wiz-name").value.trim();
          w.category = document.getElementById("wiz-category").value;
          w.abn = document.getElementById("wiz-abn").value.trim();
          state.wizardStep = 2;
          render();
          return;
        }
        if (state.wizardStep === 2) {
          w.locName = document.getElementById("wiz-loc-name").value.trim();
          w.locAddress = document.getElementById("wiz-loc-addr").value.trim();
          w.timeZone = document.getElementById("wiz-tz").value;
          state.wizardStep = 3;
          render();
          return;
        }
        if (state.wizardStep === 3) {
          w.rewardText = document.getElementById("wiz-reward").value.trim();
          w.target = Number(document.getElementById("wiz-target").value) || 8;
          w.dailyLimit = Number(document.getElementById("wiz-daily").value) || 3;
          w.cooldownSeconds = Number(document.getElementById("wiz-cooldown").value) || 60;
          state.wizardStep = 4;
          render();
          return;
        }
        w.brandColor = document.getElementById("wiz-color").value;
        w.coverStyle = document.getElementById("wiz-cover").value;
        try {
          const created = await api("/api/v1/merchants", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: w.name,
              category: w.category,
              abn: w.abn || undefined,
              location: { name: w.locName, address: w.locAddress, timeZone: w.timeZone },
              program: {
                rewardText: w.rewardText,
                target: w.target,
                dailyLimit: w.dailyLimit,
                cooldownSeconds: w.cooldownSeconds,
                brandColor: w.brandColor,
                coverStyle: w.coverStyle,
              },
            }),
          });
          state.activeBusinessId = created.merchant.businessId || created.merchant.id;
          await hydrateWorkspace();
          setFeedback("Workspace created! Your 1-month free trial is now active.", null);
          render();
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    // Sidebar navigation & switcher
    const switcher = document.getElementById("merchant-switcher");
    if (switcher) {
      switcher.addEventListener("change", async () => {
        stopCamera();
        state.activeBusinessId = switcher.value;
        setFeedback(null, null);
        await loadMerchantDetail().catch((err) => setFeedback(null, err.message));
        render();
      });
    }

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        stopCamera();
        state.tab = btn.getAttribute("data-tab");
        setFeedback(null, null);
        try {
          if (state.tab === "overview") await loadAnalytics();
          if (state.tab === "customers") await loadCustomers();
          if (state.tab === "billing") await loadBilling();
          if (state.tab === "settings") await loadSettings();
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    });

    const logoutBtn = document.getElementById("btn-logout");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async () => {
        stopCamera();
        if (state.session && state.session.refreshToken) {
          await api("/api/v1/auth/logout", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshToken: state.session.refreshToken }),
          }).catch(() => {});
        }
        saveSession(null);
        state.merchants = [];
        state.detail = null;
        render();
      });
    }

    // Overview range & CSV export
    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.analyticsRange = btn.getAttribute("data-range");
        await loadAnalytics().catch((err) => setFeedback(null, err.message));
        render();
      });
    });

    const csvBtn = document.getElementById("btn-export-csv");
    if (csvBtn && state.analytics) {
      csvBtn.addEventListener("click", () => {
        const rows = [["Date", "Label", "Stamps"]];
        for (const pt of state.analytics.series || []) {
          rows.push([pt.date || "", pt.label || "", String(pt.stamps || 0)]);
        }
        const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `stampies-analytics-${state.analyticsRange}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      });
    }

    // Studio events
    document.querySelectorAll("[data-studio-preview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.studioPreview = btn.getAttribute("data-studio-preview");
        render();
      });
    });

    const studioColor = document.getElementById("studio-color");
    function applyStudioColor(hex) {
      if (studioColor) studioColor.value = hex;
      const c = UI.pickInkForHex(hex);
      const card = document.getElementById("studio-live-card");
      const badge = document.getElementById("studio-contrast-badge");
      if (card) {
        card.style.setProperty("--brand-color", hex);
        card.style.setProperty("--brand-ink", c.ink);
      }
      if (badge) {
        badge.textContent = `${c.ratio.toFixed(2)}:1 ${c.ratio >= 7 ? "WCAG AAA" : c.ratio >= 4.5 ? "WCAG AA" : "Low Contrast"}`;
        badge.className = `badge tabular ${c.ratio >= 4.5 ? "badge-green" : "badge-amber"}`;
      }
      document.querySelectorAll("[data-studio-swatch]").forEach((b) => {
        b.classList.toggle("is-active", (b.getAttribute("data-studio-swatch") || "").toLowerCase() === hex.toLowerCase());
      });
    }
    if (studioColor) {
      studioColor.addEventListener("input", () => applyStudioColor(studioColor.value));
    }
    document.querySelectorAll("[data-studio-swatch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hex = btn.getAttribute("data-studio-swatch");
        if (hex) applyStudioColor(hex);
      });
    });

    const studioForm = document.getElementById("studio-form");
    if (studioForm) {
      studioForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const program = (state.detail?.programs || [])[0];
        if (!program) return;
        try {
          await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/programs/${encodeURIComponent(program.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              rewardText: document.getElementById("studio-reward").value.trim(),
              target: Number(document.getElementById("studio-target").value) || 8,
              brandColor: document.getElementById("studio-color").value,
              coverStyle: document.getElementById("studio-cover").value,
            }),
          });
          await loadMerchantDetail();
          setFeedback("Program saved.", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const studioPublish = document.getElementById("studio-publish");
    if (studioPublish) {
      studioPublish.addEventListener("click", async () => {
        const program = (state.detail?.programs || [])[0];
        if (!program) return;
        try {
          const res = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/programs/${encodeURIComponent(program.id)}/publish`, {
            method: "POST",
          });
          await loadMerchantDetail();
          setFeedback(`Program published! Share URL: ${res.shareUrl || ""}`, null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    // Counter Kit events
    document.querySelectorAll("[data-kit-layout]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.kitLayout = btn.getAttribute("data-kit-layout");
        render();
      });
    });

    const kitGen = document.getElementById("kit-generate");
    if (kitGen) {
      kitGen.addEventListener("click", async () => {
        const program = (state.detail?.programs || [])[0];
        const locId = document.getElementById("kit-location")?.value || (state.detail?.locations || [])[0]?.id;
        if (!program || !locId) return;
        try {
          state.kitQr = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/counter-qr`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ locationId: locId, programId: program.id, kind: "enroll" }),
          });
          setFeedback("Fresh counter QR generated.", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const kitPrint = document.getElementById("kit-print");
    if (kitPrint) {
      kitPrint.addEventListener("click", () => window.print());
    }

    // Web Counter Stamper
    const lookupForm = document.getElementById("stamper-lookup-form");
    if (lookupForm) {
      lookupForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const passId = document.getElementById("stamper-pass-input").value.trim();
        if (!passId) return;
        try {
          const res = await api(`/api/v1/loyalty/passes/${encodeURIComponent(passId)}?businessId=${encodeURIComponent(state.activeBusinessId)}`);
          state.stamperPass = res.pass || res;
          setFeedback(null, null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const camStart = document.getElementById("stamper-camera-start");
    if (camStart) {
      camStart.addEventListener("click", async () => {
        const video = document.getElementById("stamper-video");
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setFeedback(null, "Camera access is not supported in this browser. Enter Pass ID manually.");
          render();
          return;
        }
        try {
          state.cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
          if (video) {
            video.srcObject = state.cameraStream;
            video.classList.remove("hidden");
            await video.play();
            if ("BarcodeDetector" in window) {
              const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
              const scanLoop = async () => {
                if (!state.cameraStream) return;
                try {
                  const codes = await detector.detect(video);
                  if (codes.length > 0 && codes[0].rawValue) {
                    const input = document.getElementById("stamper-pass-input");
                    if (input) input.value = codes[0].rawValue;
                    stopCamera();
                    lookupForm.requestSubmit();
                    return;
                  }
                } catch {
                  // ignore frame decode error
                }
                requestAnimationFrame(scanLoop);
              };
              requestAnimationFrame(scanLoop);
            }
          }
        } catch (err) {
          setFeedback(null, `Camera error: ${err.message}`);
          render();
        }
      });
    }

    const camStop = document.getElementById("stamper-camera-stop");
    if (camStop) {
      camStop.addEventListener("click", () => {
        stopCamera();
        const video = document.getElementById("stamper-video");
        if (video) video.classList.add("hidden");
      });
    }

    const stampBtn = document.getElementById("btn-issue-stamp");
    if (stampBtn && state.stamperPass) {
      stampBtn.addEventListener("click", async () => {
        const locId = document.getElementById("stamper-location")?.value || (state.detail?.locations || [])[0]?.id;
        try {
          const res = await api("/api/v1/loyalty/stamps", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": UI.randomKey(),
            },
            body: JSON.stringify({
              businessId: state.activeBusinessId,
              passId: state.stamperPass.passId || state.stamperPass.id,
              locationId: locId,
              method: "Staff",
              count: 1,
            }),
          });
          const tx = res.transaction || {};
          state.stamperPass = Object.assign({}, state.stamperPass, {
            balance: tx.balance,
            target: tx.target,
            state: tx.state,
            rewardAvailable: tx.rewardAvailable,
          });
          setFeedback(`+1 stamp recorded! Balance: ${tx.balance} / ${tx.target}.`, null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const redeemBtn = document.getElementById("btn-redeem-reward");
    if (redeemBtn && state.stamperPass) {
      redeemBtn.addEventListener("click", async () => {
        const locId = document.getElementById("stamper-location")?.value || (state.detail?.locations || [])[0]?.id;
        try {
          const res = await api("/api/v1/loyalty/redemptions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": UI.randomKey(),
            },
            body: JSON.stringify({
              businessId: state.activeBusinessId,
              passId: state.stamperPass.passId || state.stamperPass.id,
              locationId: locId,
              kind: "reward",
            }),
          });
          const tx = res.transaction || {};
          state.stamperPass = Object.assign({}, state.stamperPass, {
            balance: tx.balance,
            target: tx.target,
            state: tx.state,
            rewardAvailable: false,
          });
          setFeedback("Reward redeemed successfully!", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    // Customers & Win-back
    const custSearch = document.getElementById("customer-search-form");
    if (custSearch) {
      custSearch.addEventListener("submit", async (e) => {
        e.preventDefault();
        state.customerQuery = document.getElementById("customer-query").value.trim();
        state.customerFilter = document.getElementById("customer-filter").value;
        await loadCustomers().catch((err) => setFeedback(null, err.message));
        render();
      });
    }

    const winbackForm = document.getElementById("winback-form");
    if (winbackForm) {
      winbackForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const message = document.getElementById("winback-message").value.trim();
        try {
          const res = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/campaigns/winback`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message }),
          });
          setFeedback(`Win-back queued for ${res.queued || 0} opted-in customers (skipped opt-out: ${res.skippedOptOut || 0}).`, null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    // Billing
    document.querySelectorAll("[data-bill-int]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.billingInterval = btn.getAttribute("data-bill-int");
        render();
      });
    });

    const billLocs = document.getElementById("bill-locs");
    if (billLocs) {
      billLocs.addEventListener("change", () => {
        state.billingLocations = Math.max(1, Number(billLocs.value) || 1);
        render();
      });
    }

    const checkoutBtn = document.getElementById("btn-stripe-checkout");
    if (checkoutBtn) {
      checkoutBtn.addEventListener("click", async () => {
        try {
          const res = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/billing/checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ interval: state.billingInterval, locations: state.billingLocations }),
          });
          if (res.checkoutUrl) window.location.href = res.checkoutUrl;
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    const portalBtn = document.getElementById("btn-stripe-portal");
    if (portalBtn) {
      portalBtn.addEventListener("click", async () => {
        try {
          const res = await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/billing/portal`, {
            method: "POST",
          });
          if (res.portalUrl) window.location.href = res.portalUrl;
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    // Settings
    const addLocForm = document.getElementById("add-location-form");
    if (addLocForm) {
      addLocForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/locations`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: document.getElementById("new-loc-name").value.trim(),
              address: document.getElementById("new-loc-addr").value.trim(),
              timeZone: "Australia/Sydney",
            }),
          });
          await loadMerchantDetail();
          setFeedback("Location added.", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const inviteForm = document.getElementById("invite-staff-form");
    if (inviteForm) {
      inviteForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api(`/api/v1/merchants/${encodeURIComponent(state.activeBusinessId)}/team/invites`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: document.getElementById("invite-email").value.trim(),
              role: document.getElementById("invite-role").value,
            }),
          });
          setFeedback("Staff invite created.", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }

    const exportBtn = document.getElementById("btn-account-export");
    if (exportBtn) {
      exportBtn.addEventListener("click", async () => {
        try {
          const data = await api("/api/v1/account/export", { method: "POST" });
          const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "stampies-account-export.json";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        } catch (err) {
          setFeedback(null, err.message);
          render();
        }
      });
    }

    const delForm = document.getElementById("delete-account-form");
    if (delForm) {
      delForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const password = document.getElementById("del-password").value;
        const confirmText = document.getElementById("del-confirm").value.trim();
        try {
          await api("/api/v1/account", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password, confirmText, deleteOwnedBusinesses: true }),
          });
          saveSession(null);
          state.merchants = [];
          state.detail = null;
          setFeedback("Your account has been permanently deleted.", null);
        } catch (err) {
          setFeedback(null, err.message);
        }
        render();
      });
    }
  }

  async function boot() {
    if (!UI) return;
    state.session = loadStoredSession();
    if (state.session && state.session.accessToken) {
      try {
        await hydrateWorkspace();
      } catch {
        saveSession(null);
      }
    }
    render();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
