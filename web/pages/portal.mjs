import { escapeAttr, escapeHtml, renderPage, sanitizeHexColor } from "../layout.mjs";

const APPLE_WALLET_ICON = `<svg width="18" height="14" viewBox="0 0 22 16" fill="none" aria-hidden="true"><rect x="1" y="1" width="20" height="14" rx="2.5" stroke="currentColor" stroke-width="1.6"/><path d="M1 5.5h20" stroke="currentColor" stroke-width="1.4"/><path d="M1 8.5h6.5a3.5 3.5 0 0 0 7 0H21" stroke="currentColor" stroke-width="1.4"/></svg>`;
const STAMP_CHECK_SVG = `<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5.2 10.4l3.1 3.1 6.5-7" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function pickInkHex(bgHex) {
  const clean = sanitizeHexColor(bgHex, "#154734").slice(1);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const ch = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  const darkRatio = (Math.max(lum, 0.007) + 0.05) / (Math.min(lum, 0.007) + 0.05);
  const lightRatio = (Math.max(lum, 1) + 0.05) / (Math.min(lum, 1) + 0.05);
  return lightRatio >= darkRatio ? "#FFFFFF" : "#141413";
}

function renderStampDotsHtml(balance, target) {
  const total = Math.max(1, Math.min(20, Number(target) || 8));
  const filled = Math.max(0, Math.min(total, Number(balance) || 0));
  let out = "";
  for (let i = 1; i <= total; i += 1) {
    const isFilled = i <= filled;
    out += `<div class="pass-stamp-dot${isFilled ? " is-filled" : ""}"><span>${isFilled ? STAMP_CHECK_SVG : i}</span></div>`;
  }
  return out;
}

function normalizeStateMeta(state, rewardAvailable) {
  const raw = String(state || "").toLowerCase();
  if (raw === "expired" || raw === "voided" || raw === "blocked") {
    return {
      label: raw === "blocked" ? "Voided" : "Expired",
      banner: "This pass has expired or been voided. Contact the business for help.",
      tone: "alert-error",
    };
  }
  if (raw === "redeemed") {
    return {
      label: "Redeemed",
      banner: "Reward redeemed! Collect your next stamp to start a fresh card.",
      tone: "alert-success",
    };
  }
  if (raw === "reward_ready" || raw === "reward-ready" || raw === "reward-earned" || rewardAvailable) {
    return {
      label: "Reward Ready",
      banner: "Reward unlocked! Show this QR code at the counter to redeem.",
      tone: "alert-success",
    };
  }
  return { label: "Active", banner: "", tone: "" };
}

export function renderPortalNotFoundPage({
  title = "Loyalty Card Unavailable - Stampies",
  heading = "Loyalty card unavailable",
  message = "This loyalty program or customer pass could not be found, has not been published yet, or has been removed.",
  apiBase = "",
} = {}) {
  const bodyHtml = `
    <section class="container container-portal">
      <div class="card" style="text-align: center; padding: 32px 24px;">
        <h1 class="page-title">${escapeHtml(heading)}</h1>
        <p class="muted mt-1">${escapeHtml(message)}</p>
        <div class="row mt-3" style="justify-content: center;">
          <a class="btn btn-primary" href="/">About Stampies</a>
          <a class="btn btn-secondary" href="/support">Get Help</a>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title,
    description: message,
    surface: "portal",
    apiBase,
    hideChrome: true,
    bodyHtml,
  });
}

function formatExpiryDisclosure(program) {
  if (!program) return "";
  const policy = String(program.expiryPolicy || "").toLowerCase();
  if (policy === "rolling_days" && Number(program.expiryDays) > 0) {
    return `Stamps expire ${Number(program.expiryDays)} days after your last visit.`;
  }
  const fixedDate = program.expiryDate || program.expiryIso || "";
  if (policy === "fixed_date" && fixedDate) {
    return `Program stamps expire on ${fixedDate}.`;
  }
  return "";
}

export function renderEnrollPage({ publicCode, apiBase = "", initialData = null } = {}) {
  const safeCode = escapeHtml(publicCode);
  const ssrProgram = initialData?.program || null;
  const ssrBusiness = initialData?.business || null;
  const bg = sanitizeHexColor(ssrProgram?.brandColor, "#154734");
  const ink = pickInkHex(bg);
  const target = Number(ssrProgram?.target) || 8;
  const welcomeStamps = Math.max(0, Number(ssrProgram?.welcomeStamps) || 0);
  const expiryDisclosure = formatExpiryDisclosure(ssrProgram);
  const businessName = ssrBusiness?.name || "Stampies Loyalty";
  const category = ssrBusiness?.category || "Loyalty Card";
  const rewardText = ssrProgram?.rewardText || "Loyalty Reward";
  const pageTitle = ssrBusiness?.name
    ? `${ssrBusiness.name} - Join Loyalty Program - Stampies`
    : "Join Loyalty Program - Stampies";
  const pageDesc = ssrBusiness?.name
    ? `Join ${ssrBusiness.name} on Stampies (${target} stamps for ${rewardText}). Zero app download.`
    : "Join this digital loyalty stamp card with zero app download.";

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

      <div class="pass-stage">
        <div class="pass-card" id="enroll-card-preview" style="--brand-color: ${escapeAttr(bg)}; --brand-ink: ${escapeAttr(ink)};">
          <div class="pass-card-header">
            <div>
              <div class="pass-merchant-name" id="enroll-business-name">${escapeHtml(businessName)}</div>
              <span class="pass-field-label" id="enroll-category">${escapeHtml(category)}</span>
            </div>
            <div class="pass-header-metric">
              <span class="pass-field-label">Stamps</span>
              <span class="pass-field-value tabular" id="enroll-target-badge">${welcomeStamps} / ${target}</span>
            </div>
          </div>

          <div class="pass-stamp-strip">
            <div class="pass-stamp-grid" id="enroll-stamp-grid" aria-hidden="true">${renderStampDotsHtml(welcomeStamps, target)}</div>
          </div>

          <div class="pass-fields-row mb-0">
            <div>
              <span class="pass-field-label">Reward</span>
              <span class="pass-field-value" id="enroll-reward-text">${escapeHtml(rewardText)}</span>
            </div>
            <div style="text-align: right;">
              <span class="pass-field-label">Format</span>
              <span class="pass-field-value">Apple &amp; Google Wallet</span>
            </div>
          </div>
        </div>
      </div>

      <div id="enroll-welcome-badge" class="alert alert-success mt-3${welcomeStamps > 0 ? "" : " hidden"}" role="status">
        <strong>Welcome Bonus:</strong> <span id="enroll-welcome-text">Join today and start with +${welcomeStamps} free ${welcomeStamps === 1 ? "stamp" : "stamps"}!</span>
      </div>

      <div id="enroll-ref-banner" class="alert alert-success mt-2 hidden" role="status">
        <strong>Friend referral applied:</strong> You and your friend will earn bonus stamps on your first scan!
      </div>

      <div id="enroll-expiry-notice" class="alert alert-warn mt-2${expiryDisclosure ? "" : " hidden"}" role="note">
        <strong>Expiry policy:</strong> <span id="enroll-expiry-text">${escapeHtml(expiryDisclosure)}</span>
      </div>

      <div class="card mt-3">
        <form id="enroll-form" novalidate>
          <p class="small muted mt-0">
            All details below are optional. You can join anonymously and start collecting stamps right away.
          </p>

          <div class="field">
            <label for="enroll-name">First name (optional)</label>
            <input id="enroll-name" name="customerName" class="input" type="text" maxlength="60" autocomplete="given-name" placeholder="e.g. Alex">
          </div>

          <div class="grid grid-2">
            <div class="field">
              <label for="enroll-bday-day">Birthday day</label>
              <select id="enroll-bday-day" name="birthdayDay" class="select">
                <option value="">Day</option>
                ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="enroll-bday-month">Birthday month</label>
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

        <div id="enroll-success" class="stack hidden" aria-live="polite">
          <div class="alert alert-success mb-0">
            <strong>Your card is ready.</strong> Save it to your phone wallet or open your live web pass.
          </div>
          <a class="btn btn-wallet-apple btn-block hidden" id="btn-apple-wallet" href="#">
            ${APPLE_WALLET_ICON}
            <span>Add to Apple Wallet</span>
          </a>
          <button type="button" class="btn btn-secondary btn-block hidden" id="btn-google-wallet">
            Add to Google Wallet
          </button>
          <a class="btn btn-primary btn-block" id="btn-web-pass" href="#">
            Open Digital Web Pass
          </a>
        </div>
      </div>

      <p class="caption mt-2" style="text-align: center;">Program code: <span class="mono">${safeCode}</span></p>
    </section>
  `;

  return renderPage({
    title: pageTitle,
    description: pageDesc,
    surface: "portal",
    apiBase,
    config: {
      portalView: "enroll",
      publicCode,
      ssrHydrated: Boolean(ssrProgram),
    },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/portal.js"],
  });
}

export function renderCardPage({ passToken, apiBase = "", initialData = null, qrSvg = "" } = {}) {
  const safePrefHref = `/card/${encodeURIComponent(passToken)}/preferences`;
  const card = initialData?.card || null;
  const appleGrant = initialData?.appleGrant || null;
  const googleGrant = initialData?.googleGrant || null;
  const bg = sanitizeHexColor(card?.brandColor, "#154734");
  const ink = pickInkHex(bg);
  const target = Number(card?.target) || 8;
  const balance = Number(card?.balance) || 0;
  const rewardsAvailable = Math.max(0, Number(card?.rewardsAvailable ?? 0));
  const businessName = card?.businessName || "Stampies Card";
  const customerName = card?.customerName || "Member Pass";
  const rewardText = card?.rewardText || "Loyalty Card";
  const passId = card?.passId || passToken;
  const memberCode = card?.memberCode || String(passId || "").replace(/^stp_/i, "").slice(0, 6).toUpperCase();
  const lastMessage = card?.lastMessage ? String(card.lastMessage) : "";
  const referralUrl = card?.referralUrl && /^https?:\/\//i.test(card.referralUrl) ? card.referralUrl : "";
  const st = normalizeStateMeta(card?.state, card?.rewardAvailable || rewardsAvailable > 0 || balance >= target);

  const links = [];
  if (card?.menuUrl && /^https?:\/\//i.test(card.menuUrl)) {
    links.push({ label: "Menu", url: card.menuUrl });
  }
  if (card?.feedbackUrl && /^https?:\/\//i.test(card.feedbackUrl)) {
    links.push({ label: "Feedback", url: card.feedbackUrl });
  }
  if (card?.customLinkUrl && /^https?:\/\//i.test(card.customLinkUrl)) {
    links.push({ label: card.customLinkLabel || "Website", url: card.customLinkUrl });
  }

  const appleHref = appleGrant?.token
    ? `/api/v1/public/wallet/apple/${encodeURIComponent(appleGrant.token)}`
    : "#";

  const bodyHtml = `
    <section class="container container-portal">
      <div id="inapp-banner" class="alert alert-warn hidden" role="status">
        <strong>Using an in-app browser?</strong>
        <p class="small mb-0 mt-1">
          To add your card to Apple Wallet on iOS, tap the menu or share icon and choose <strong>Open in Safari</strong>.
        </p>
      </div>

      <div id="portal-error" class="alert alert-error hidden" role="alert"></div>

      <div class="pass-stage">
        <div class="pass-card" id="live-pass-card" style="--brand-color: ${escapeAttr(bg)}; --brand-ink: ${escapeAttr(ink)};">
          <div class="pass-card-header">
            <div>
              <div class="pass-merchant-name" id="card-business-name">${escapeHtml(businessName)}</div>
              <span class="pass-field-label" id="card-customer-name">${escapeHtml(customerName)}</span>
            </div>
            <div class="pass-header-metric">
              <span class="pass-field-label">Stamps</span>
              <span class="pass-field-value tabular" id="card-balance">${balance} / ${target}</span>
            </div>
          </div>

          <div class="pass-stamp-strip">
            <div class="pass-stamp-grid" id="card-stamp-grid" aria-label="Stamp progress">${renderStampDotsHtml(balance, target)}</div>
          </div>

          <div class="pass-fields-row">
            <div>
              <span class="pass-field-label">Reward</span>
              <span class="pass-field-value" id="card-reward-text">${escapeHtml(rewardText)}</span>
            </div>
            <div style="text-align: right;">
              <span class="pass-field-label">Status</span>
              <span class="pass-field-value" id="card-state-badge">${escapeHtml(st.label)}</span>
            </div>
          </div>

          <div class="pass-barcode-foot">
            <div class="qr-frame">
              <div class="pass-qr-box" id="card-qr">${qrSvg}</div>
              <span class="pass-serial" id="card-pass-id" style="font-size: 1rem; font-weight: 700; letter-spacing: 0.08em;">#${escapeHtml(memberCode)}</span>
            </div>
          </div>
        </div>
      </div>

      <div id="card-banked-rewards" class="alert alert-success mt-3${rewardsAvailable > 0 ? "" : " hidden"}" role="status">
        <strong id="card-banked-rewards-text">${rewardsAvailable} ${rewardsAvailable === 1 ? "reward" : "rewards"} ready to claim!</strong> Show this QR code at the counter.
      </div>

      <div id="card-last-message" class="alert alert-warn mt-3${lastMessage ? "" : " hidden"}" role="status">
        <strong id="card-last-message-sender">Update from ${escapeHtml(businessName)}:</strong> <span id="card-last-message-text">${escapeHtml(lastMessage)}</span>
      </div>

      <div id="card-state-banner" class="alert mt-3 ${st.banner ? escapeAttr(st.tone) : "hidden"}" role="status">${escapeHtml(st.banner)}</div>

      <div class="card mt-3">
        <div class="stack">
          <div class="grid grid-2">
            <button type="button" class="btn btn-primary" id="card-refresh">Refresh Balance</button>
            <a class="btn btn-wallet-apple${appleGrant?.token ? "" : " hidden"}" id="card-apple-wallet" href="${escapeAttr(appleHref)}">
              ${APPLE_WALLET_ICON}
              <span>Add to Apple Wallet</span>
            </a>
            <button type="button" class="btn btn-secondary${googleGrant?.token ? "" : " hidden"}" id="card-google-wallet">Add to Google Wallet</button>
          </div>

          <div id="card-referral-box" class="card-inner${referralUrl ? "" : " hidden"}">
            <div class="caption">Refer a Friend</div>
            <p class="small mt-1 mb-1">Share with a friend - you both earn bonus stamps on their first scan!</p>
            <div class="row">
              <input id="card-referral-url" class="input mono" style="flex: 1; font-size: 0.8rem;" type="text" readonly value="${escapeAttr(referralUrl)}" aria-label="Referral link">
              <button type="button" class="btn btn-secondary btn-sm" id="card-copy-referral" data-referral-url="${escapeAttr(referralUrl)}">Copy Link</button>
            </div>
          </div>

          <div id="card-wifi-box" class="card-inner${card?.wifiSsid || card?.wifiPassword ? "" : " hidden"}">
            <div class="row-between">
              <div>
                <div class="caption">In-Store Wi-Fi</div>
                <strong id="card-wifi-ssid">${escapeHtml(card?.wifiSsid || "Guest Wi-Fi")}</strong>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="card-copy-wifi" data-wifi-pass="${escapeAttr(card?.wifiPassword || "")}">Copy Wi-Fi Password</button>
            </div>
          </div>

          <div id="card-links-box" class="row${links.length > 0 ? "" : " hidden"}">
            ${links
              .map((l) => `<a class="btn btn-secondary btn-sm" href="${escapeAttr(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}</a>`)
              .join("")}
          </div>

          <a class="btn btn-ghost btn-block" href="${escapeAttr(safePrefHref)}">
            Manage Preferences &amp; Privacy
          </a>
        </div>
      </div>
    </section>
  `;

  return renderPage({
    title: card?.businessName
      ? `${card.businessName} - Your Digital Loyalty Card - Stampies`
      : "Your Digital Loyalty Card - Stampies",
    description: "Live Stampies digital loyalty card.",
    surface: "portal",
    apiBase,
    config: {
      portalView: "card",
      passToken,
      ssrHydrated: Boolean(card),
      hasQrSvg: Boolean(qrSvg),
      appleGrantToken: appleGrant?.token || "",
      googleGrantToken: googleGrant?.token || "",
    },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/qr.js", "/assets/portal.js"],
  });
}

export function renderPreferencesPage({ passToken, apiBase = "", initialData = null } = {}) {
  const safeCardHref = `/card/${encodeURIComponent(passToken)}`;
  const prefs = initialData || null;
  const bizLabel = prefs?.businessName
    ? `Loyalty card for ${prefs.businessName}`
    : "Manage your loyalty card preferences";
  const bdayDay = Number(prefs?.birthdayDay || 0);
  const bdayMonth = Number(prefs?.birthdayMonth || 0);
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  const bodyHtml = `
    <section class="container container-portal">
      <div id="portal-error" class="alert alert-error hidden" role="alert"></div>
      <div id="portal-status" class="alert alert-success hidden" role="status"></div>

      <div class="card">
        <div class="row-between">
          <h1 class="page-title mb-0" style="font-size: 1.45rem;">Card Preferences</h1>
          <a class="btn btn-secondary btn-sm" href="${escapeAttr(safeCardHref)}">Back to Card</a>
        </div>
        <p class="small muted mt-1" id="pref-business-label">${escapeHtml(bizLabel)}</p>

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
            <label for="pref-name">First name</label>
            <input id="pref-name" class="input" type="text" maxlength="60" value="${escapeAttr(prefs?.customerName || "")}">
          </div>

          <div class="grid grid-2">
            <div class="field">
              <label for="pref-bday-day">Birthday day</label>
              <select id="pref-bday-day" class="select">
                <option value="">Not set</option>
                ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${bdayDay === i + 1 ? " selected" : ""}>${i + 1}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="pref-bday-month">Birthday month</label>
              <select id="pref-bday-month" class="select">
                <option value="">Not set</option>
                ${months.map((m, idx) => `<option value="${idx + 1}"${bdayMonth === idx + 1 ? " selected" : ""}>${m}</option>`).join("")}
              </select>
            </div>
          </div>

          <label class="checkbox-row" for="pref-marketing">
            <input id="pref-marketing" type="checkbox"${prefs?.marketingOptIn ? " checked" : ""}>
            <span class="small">
              <strong>Receive birthday &amp; marketing offers</strong>
              (Uncheck to opt out of all promotional messages.)
            </span>
          </label>

          <button type="submit" class="btn btn-primary btn-block mt-3" id="pref-save">
            Save Preferences
          </button>
        </form>

        <div class="card-inner mt-3" style="border-color: color-mix(in srgb, var(--red) 35%, transparent);">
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
    config: {
      portalView: "preferences",
      passToken,
      ssrHydrated: Boolean(prefs),
    },
    hideChrome: true,
    bodyHtml,
    scripts: ["/assets/portal.js"],
  });
}
