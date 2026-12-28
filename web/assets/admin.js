/* Stampies Platform Super-Admin Console SPA (A01-A06) */
(function () {
  const UI = window.StampiesUI;
  const AUTH_KEY = "stampies.merchant.session";

  const state = {
    session: null,
    user: null,
    isPlatformAdmin: false,
    tab: "overview",
    overview: null,
    merchants: [],
    merchantQuery: "",
    merchantStatus: "",
    walletHealth: null,
    fraud: [],
    dsar: [],
    flags: [],
    auditLogs: [],
    notice: null,
    error: null,
  };

  function loadSession() {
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
      if (session) window.localStorage.setItem(AUTH_KEY, JSON.stringify(session));
      else window.localStorage.removeItem(AUTH_KEY);
    } catch {
      // ignore
    }
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: {} }, options || {});
    if (state.session && state.session.accessToken) {
      opts.headers.Authorization = `Bearer ${state.session.accessToken}`;
    }
    const res = await fetch(UI.apiUrl(path), opts);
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

  async function loadTabData() {
    if (!state.isPlatformAdmin) return;
    if (state.tab === "overview") {
      state.overview = await api("/api/v1/admin/overview");
    } else if (state.tab === "merchants") {
      const qs = new URLSearchParams();
      if (state.merchantQuery) qs.set("q", state.merchantQuery);
      if (state.merchantStatus) qs.set("status", state.merchantStatus);
      const res = await api(`/api/v1/admin/merchants?${qs}`);
      state.merchants = Array.isArray(res) ? res : res.merchants || [];
    } else if (state.tab === "wallet") {
      state.walletHealth = await api("/api/v1/admin/wallet-health");
    } else if (state.tab === "fraud") {
      const res = await api("/api/v1/admin/fraud");
      state.fraud = Array.isArray(res) ? res : res.alerts || res.anomalies || res.events || [];
    } else if (state.tab === "dsar") {
      const res = await api("/api/v1/admin/dsar");
      state.dsar = Array.isArray(res) ? res : res.requests || res.events || res.queue || [];
    } else if (state.tab === "flags") {
      const [flagsRes, logsRes] = await Promise.all([
        api("/api/v1/admin/feature-flags"),
        api("/api/v1/admin/audit-logs"),
      ]);
      state.flags = Array.isArray(flagsRes) ? flagsRes : flagsRes.flags || [];
      state.auditLogs = Array.isArray(logsRes) ? logsRes : logsRes.logs || logsRes.auditLogs || [];
    }
  }

  function renderBanner() {
    let html = "";
    if (state.error) html += `<div class="alert alert-error" role="alert">${UI.escapeHtml(state.error)}</div>`;
    if (state.notice) html += `<div class="alert alert-success" role="status">${UI.escapeHtml(state.notice)}</div>`;
    return html;
  }

  function renderLoginGate() {
    return `
      <div class="card" style="max-width: 460px; margin: 24px auto;">
        <h1 class="page-title">Super-Admin Sign In</h1>
        ${renderBanner()}
        ${state.session && !state.isPlatformAdmin ? `
          <div class="alert alert-warn">
            Signed in as ${UI.escapeHtml(state.user?.email || "user")}, which does not have platform administrator permissions.
          </div>
        ` : ""}
        <form id="admin-login-form" class="mt-2">
          <div class="field">
            <label for="admin-email">Admin email</label>
            <input id="admin-email" class="input" type="email" required autocomplete="email">
          </div>
          <div class="field">
            <label for="admin-password">Password</label>
            <input id="admin-password" class="input" type="password" required autocomplete="current-password">
          </div>
          <button type="submit" class="btn btn-primary btn-block">Sign In to Admin Console</button>
        </form>
      </div>
    `;
  }

  function renderOverview() {
    const o = state.overview || {};
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Stampies Fleet Health</h2>
          <p class="small muted mb-0">Platform overview across all active Australian merchants.</p>
        </div>
        <div class="metric-strip">
          <div class="metric-cell"><span class="caption">Total Merchants</span><div class="metric-lg tabular mt-1">${Number(o.totalMerchants ?? o.merchants ?? 0)}</div></div>
          <div class="metric-cell"><span class="caption">Active Passes</span><div class="metric-lg tabular mt-1">${Number(o.activePasses ?? o.passes ?? 0)}</div></div>
          <div class="metric-cell"><span class="caption">Stamps (30d)</span><div class="metric-lg tabular mt-1">${Number(o.stamps30d ?? o.stampsTotal ?? 0)}</div></div>
          <div class="metric-cell"><span class="caption">MRR (AUD ex GST)</span><div class="metric-lg tabular mt-1">A$${Number(o.mrrAudExGst ?? 0).toFixed(0)}</div></div>
        </div>
      </div>
    `;
  }

  function renderMerchants() {
    return `
      <div class="stack">
        <div class="row-between">
          <div>
            <h2 class="page-title mb-0">Businesses &amp; Trials</h2>
          </div>
          <form id="admin-merchant-search" class="row">
            <input id="admin-mq" class="input" style="width: 210px;" type="search" value="${UI.escapeHtml(state.merchantQuery)}" placeholder="Search merchant...">
            <select id="admin-ms" class="select" style="width: auto;">
              <option value="">All statuses</option>
              <option value="active" ${state.merchantStatus === "active" ? "selected" : ""}>Active</option>
              <option value="trial" ${state.merchantStatus === "trial" ? "selected" : ""}>Trial</option>
              <option value="suspended" ${state.merchantStatus === "suspended" ? "selected" : ""}>Suspended</option>
            </select>
            <button type="submit" class="btn btn-secondary btn-sm">Search</button>
          </form>
        </div>

        <div class="card">
          <div class="table-wrap">
            <table>
              <thead><tr><th>Business</th><th>Status</th><th>Plan</th><th>Actions</th></tr></thead>
              <tbody>
                ${state.merchants.length === 0
                  ? `<tr><td colspan="4" class="muted">No merchants found.</td></tr>`
                  : state.merchants
                      .map((m) => {
                        const bizKey = m.businessId || m.id;
                        return `
                        <tr>
                          <td><strong>${UI.escapeHtml(m.name)}</strong><br><span class="caption">${UI.escapeHtml(bizKey)}</span></td>
                          <td><span class="badge ${m.status === "suspended" ? "badge-red" : m.plan === "trial" ? "badge-amber" : "badge-green"}">${UI.escapeHtml(m.status || "active")}</span></td>
                          <td><span class="badge ${m.plan === "trial" ? "badge-amber" : "badge-accent"}">${UI.escapeHtml(m.plan || "trial")}</span></td>
                          <td>
                            <div class="row">
                              ${m.status === "suspended"
                                ? `<button type="button" class="btn btn-success btn-sm" data-admin-action="unsuspend" data-biz-id="${UI.escapeHtml(bizKey)}">Unsuspend</button>`
                                : `<button type="button" class="btn btn-danger btn-sm" data-admin-action="suspend" data-biz-id="${UI.escapeHtml(bizKey)}">Suspend</button>`}
                              <button type="button" class="btn btn-secondary btn-sm" data-admin-action="extend-trial" data-biz-id="${UI.escapeHtml(bizKey)}">+14d Trial</button>
                            </div>
                          </td>
                        </tr>
                      `;
                      })
                      .join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderWalletHealth() {
    const w = state.walletHealth || {};
    const certId = w.appleCertSerial || (w.appleEnabled ? "Loaded" : "Not configured");
    const expiry = w.appleCertExpiresAt ? UI.formatAuDate(w.appleCertExpiresAt) : (w.appleEnabled ? "Active" : "Not configured");
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Apple PassKit &amp; Google Wallet</h2>
        </div>

        <div class="grid grid-3">
          <div class="card">
            <span class="caption">Apple Pass Type Cert</span>
            <div class="metric-lg tabular mt-1" style="font-size: 1.15rem; word-break: break-all;">${UI.escapeHtml(certId)}</div>
            <p class="caption mt-1 mb-0">Expires: <span class="tabular">${UI.escapeHtml(expiry)}</span></p>
          </div>
          <div class="card">
            <span class="caption">APNs Pending Wakes</span>
            <div class="metric-lg tabular mt-1">${Number(w.pendingWakes ?? w.appleWakesQueued ?? 0)}</div>
            <p class="caption mt-1 mb-0">Dead wakes: <span class="tabular">${Number(w.deadWakes ?? w.appleWakesDead ?? 0)}</span> - APNs: ${w.apnsEnabled ? "Active" : "Disabled"}</p>
          </div>
          <div class="card">
            <span class="caption">Wallet Passes &amp; Outbox</span>
            <div class="metric-lg tabular mt-1">${Number(w.applePasses ?? 0)}</div>
            <p class="caption mt-1 mb-0">Apple: ${w.appleEnabled ? "Active" : "Off"} - Google: ${w.googleEnabled ? "Active" : "Standby"} - Outbox: ${Number(w.outboxPending ?? 0)}</p>
          </div>
        </div>

        <div class="card">
          <h3 class="section-title">APNs Dead-Wake &amp; Outbox Maintenance</h3>
          <p class="small muted">Inspect or purge stale APNs push tokens, or retry failed wallet projection outbox items and campaign emails.</p>
          <div class="row">
            <button type="button" class="btn btn-primary" id="btn-retry-outbox">Retry Failed Outbox &amp; Emails</button>
            <button type="button" class="btn btn-secondary" id="btn-dead-wake-dry">Dry-Run Dead-Wake Cleanup</button>
            <button type="button" class="btn btn-danger" id="btn-dead-wake-exec">Cleanup Dead Wakes</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderFraud() {
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Velocity &amp; Abuse Signals</h2>
        </div>
        <div class="card">
          <div class="table-wrap">
            <table>
              <thead><tr><th>Signal</th><th>Merchant</th><th>Severity</th><th>Time</th></tr></thead>
              <tbody>
                ${state.fraud.length === 0
                  ? `<tr><td colspan="4" class="muted">No active fraud alerts.</td></tr>`
                  : state.fraud.map((f) => `<tr><td>${UI.escapeHtml(f.reason || f.type || "anomaly")}</td><td>${UI.escapeHtml(f.businessName || f.businessId || "")}</td><td><span class="badge badge-amber">${UI.escapeHtml(f.severity || "medium")}</span></td><td class="tabular">${UI.escapeHtml(UI.formatAuDate(f.createdAt))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderDsar() {
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">APP Access &amp; Deletion Requests</h2>
        </div>
        <div class="card">
          <div class="table-wrap">
            <table>
              <thead><tr><th>Request</th><th>Subject</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                ${state.dsar.length === 0
                  ? `<tr><td colspan="4" class="muted">No pending DSAR requests.</td></tr>`
                  : state.dsar.map((d) => `<tr><td>${UI.escapeHtml(d.kind || d.type || "deletion")}</td><td>${UI.escapeHtml(d.subject || d.email || d.id || "")}</td><td><span class="badge badge-accent">${UI.escapeHtml(d.status || "open")}</span></td><td class="tabular">${UI.escapeHtml(UI.formatAuDate(d.createdAt))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderFlagsAndAudit() {
    return `
      <div class="stack">
        <div>
          <h2 class="page-title mb-0">Platform Controls</h2>
        </div>

        <div class="card">
          <h3 class="section-title">Feature Flags</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Flag Key</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${state.flags.length === 0
                  ? `<tr><td colspan="3" class="muted">No feature flags returned.</td></tr>`
                  : state.flags
                      .map((fl) => `
                        <tr>
                          <td><code>${UI.escapeHtml(fl.key)}</code></td>
                          <td><span class="badge ${fl.enabled ? "badge-green" : "badge-amber"}">${fl.enabled ? "Enabled" : "Disabled"}</span></td>
                          <td>
                            <button type="button" class="btn btn-secondary btn-sm" data-toggle-flag="${UI.escapeHtml(fl.key)}" data-next-enabled="${fl.enabled ? "false" : "true"}">
                              ${fl.enabled ? "Disable" : "Enable"}
                            </button>
                          </td>
                        </tr>
                      `)
                      .join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <h3 class="section-title">Admin Audit Log</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Action</th><th>Actor</th><th>Reason</th><th>Time</th></tr></thead>
              <tbody>
                ${state.auditLogs.length === 0
                  ? `<tr><td colspan="4" class="muted">No admin audit logs recorded.</td></tr>`
                  : state.auditLogs.slice(0, 25).map((l) => `<tr><td>${UI.escapeHtml(l.action || "")}</td><td>${UI.escapeHtml(l.actorEmail || l.actorId || "")}</td><td>${UI.escapeHtml(l.reason || "")}</td><td class="tabular">${UI.escapeHtml(UI.formatAuDate(l.createdAt))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderConsole() {
    const tabs = [
      { id: "overview", label: "Platform Overview" },
      { id: "merchants", label: "Merchants Directory" },
      { id: "wallet", label: "Wallet & APNs Health" },
      { id: "fraud", label: "Fraud Monitor" },
      { id: "dsar", label: "DSAR / Privacy Queue" },
      { id: "flags", label: "Flags & Audit Log" },
    ];

    let panel = "";
    if (state.tab === "overview") panel = renderOverview();
    else if (state.tab === "merchants") panel = renderMerchants();
    else if (state.tab === "wallet") panel = renderWalletHealth();
    else if (state.tab === "fraud") panel = renderFraud();
    else if (state.tab === "dsar") panel = renderDsar();
    else if (state.tab === "flags") panel = renderFlagsAndAudit();

    return `
      <div class="app-layout">
        <aside class="sidebar" aria-label="Super-Admin navigation">
          ${tabs.map((t) => `<button type="button" class="sidebar-btn ${state.tab === t.id ? "is-active" : ""}" data-admin-tab="${t.id}">${t.label}</button>`).join("")}
          <button type="button" class="sidebar-btn" id="admin-logout" style="color: var(--red);">Sign Out</button>
        </aside>
        <div>
          ${renderBanner()}
          ${panel}
        </div>
      </div>
    `;
  }

  function render() {
    const root = document.getElementById("admin-root");
    if (!root) return;
    if (!state.session || !state.isPlatformAdmin) {
      root.innerHTML = renderLoginGate();
    } else {
      root.innerHTML = renderConsole();
    }
    bindEvents();
  }

  function bindEvents() {
    const loginForm = document.getElementById("admin-login-form");
    if (loginForm) {
      loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        state.error = null;
        state.notice = null;
        try {
          const email = document.getElementById("admin-email").value.trim();
          const password = document.getElementById("admin-password").value;
          const res = await api("/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password }),
          });
          saveSession({ accessToken: res.accessToken, refreshToken: res.refreshToken });
          const me = await api("/api/v1/me");
          state.user = me.user;
          state.isPlatformAdmin = Boolean(me.isPlatformAdmin);
          if (state.isPlatformAdmin) await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    }

    document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.tab = btn.getAttribute("data-admin-tab");
        state.error = null;
        state.notice = null;
        try {
          await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    });

    const logout = document.getElementById("admin-logout");
    if (logout) {
      logout.addEventListener("click", () => {
        saveSession(null);
        state.isPlatformAdmin = false;
        render();
      });
    }

    const mSearch = document.getElementById("admin-merchant-search");
    if (mSearch) {
      mSearch.addEventListener("submit", async (e) => {
        e.preventDefault();
        state.merchantQuery = document.getElementById("admin-mq").value.trim();
        state.merchantStatus = document.getElementById("admin-ms").value;
        state.error = null;
        await loadTabData().catch((err) => { state.error = err.message; });
        render();
      });
    }

    const mStatusSelect = document.getElementById("admin-ms");
    if (mStatusSelect) {
      mStatusSelect.addEventListener("change", async () => {
        state.merchantQuery = (document.getElementById("admin-mq")?.value || "").trim();
        state.merchantStatus = mStatusSelect.value;
        state.error = null;
        await loadTabData().catch((err) => { state.error = err.message; });
        render();
      });
    }

    document.querySelectorAll("[data-admin-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-admin-action");
        const bizId = btn.getAttribute("data-biz-id");
        const reason = window.prompt(`Reason for ${action}:`);
        if (!reason) return;
        try {
          const body = action === "extend-trial" ? { days: 14, reason } : { reason };
          await api(`/api/v1/admin/merchants/${encodeURIComponent(bizId)}/${action}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          state.notice = `Completed ${action} for ${bizId}.`;
          await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    });

    const retryOutboxBtn = document.getElementById("btn-retry-outbox");
    if (retryOutboxBtn) {
      retryOutboxBtn.addEventListener("click", async () => {
        state.error = null;
        try {
          const res = await api("/api/v1/admin/outbox/retry", {
            method: "POST",
          });
          const walletRetried = Number(res?.walletRetried ?? 0);
          const emailRetried = Number(res?.emailRetried ?? 0);
          state.notice = `Retried failed items: walletRetried=${walletRetried}, emailRetried=${emailRetried}.`;
          await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    }

    const dryBtn = document.getElementById("btn-dead-wake-dry");
    if (dryBtn) {
      dryBtn.addEventListener("click", async () => {
        try {
          const res = await api("/api/v1/admin/wallet/cleanup-dead-wakes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: true }),
          });
          state.notice = `Dry-run complete: ${JSON.stringify(res)}`;
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    }

    const execBtn = document.getElementById("btn-dead-wake-exec");
    if (execBtn) {
      execBtn.addEventListener("click", async () => {
        if (!window.confirm("Purge dead APNs wake registrations?")) return;
        try {
          const res = await api("/api/v1/admin/wallet/cleanup-dead-wakes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: false }),
          });
          state.notice = `Cleanup complete: ${JSON.stringify(res)}`;
          await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    }

    document.querySelectorAll("[data-toggle-flag]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.getAttribute("data-toggle-flag");
        const enabled = btn.getAttribute("data-next-enabled") === "true";
        const reason = window.prompt(`Reason for setting ${key} to ${enabled}:`);
        if (!reason) return;
        try {
          await api(`/api/v1/admin/feature-flags/${encodeURIComponent(key)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled, reason }),
          });
          state.notice = `Updated feature flag ${key}.`;
          await loadTabData();
        } catch (err) {
          state.error = err.message;
        }
        render();
      });
    });
  }

  async function boot() {
    if (!UI) return;
    state.session = loadSession();
    if (state.session && state.session.accessToken) {
      try {
        const me = await api("/api/v1/me");
        state.user = me.user;
        state.isPlatformAdmin = Boolean(me.isPlatformAdmin);
        if (state.isPlatformAdmin) await loadTabData();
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
