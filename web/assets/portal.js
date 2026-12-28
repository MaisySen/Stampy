/* Customer Zero-App Portal Controller (SSR-hydrated + live Wallet handoff) */
(function () {
  const UI = window.StampiesUI;

  function showError(message) {
    const el = document.getElementById("portal-error");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function clearError() {
    const el = document.getElementById("portal-error");
    if (!el) return;
    el.textContent = "";
    el.classList.add("hidden");
  }

  function showStatus(message) {
    const el = document.getElementById("portal-status");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function detectInAppBrowser() {
    const ua = navigator.userAgent || "";
    const isInApp = /Instagram|FBAN|FBAV|FB_IAB|musical_ly|BytedanceWebview|TikTok|Line\/|Snapchat/i.test(ua);
    const banner = document.getElementById("inapp-banner");
    if (banner && isInApp) {
      banner.classList.remove("hidden");
    }
  }

  async function apiJson(path, options) {
    const res = await fetch(UI.apiUrl(path), options);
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

  function appleWalletDownloadUrl(grantToken) {
    return UI.apiUrl(`/api/v1/public/wallet/apple/${encodeURIComponent(grantToken)}`);
  }

  async function openGoogleWallet(grantToken) {
    const data = await apiJson("/wallet/google", {
      method: "POST",
      headers: { Authorization: `Bearer ${grantToken}` },
    });
    if (data && data.saveUrl) {
      window.location.href = data.saveUrl;
    }
  }

  function renderStampDots(container, balance, target) {
    if (!container) return;
    const total = Math.max(1, Math.min(20, Number(target) || 8));
    const filled = Math.max(0, Math.min(total, Number(balance) || 0));
    const iconHtml = UI && UI.stampIconSvg ? UI.stampIconSvg() : "&#10003;";
    container.innerHTML = "";
    for (let i = 1; i <= total; i++) {
      const dot = document.createElement("div");
      dot.className = "pass-stamp-dot" + (i <= filled ? " is-filled" : "");
      dot.innerHTML = i <= filled ? `<span>${iconHtml}</span>` : `<span>${i}</span>`;
      container.appendChild(dot);
    }
  }

  function applyCardTheme(cardEl, hexColor) {
    if (!cardEl) return;
    const bg = /^#[0-9a-fA-F]{6}$/.test(String(hexColor || "")) ? hexColor : "#154734";
    const { ink } = UI.pickInkForHex(bg);
    cardEl.style.setProperty("--brand-color", bg);
    cardEl.style.setProperty("--brand-ink", ink);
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

  function formatMemberCode(card, fallbackId) {
    if (card && card.memberCode) return `#${String(card.memberCode).replace(/^#/, "")}`;
    const raw = String(fallbackId || "").replace(/^stp_/i, "").slice(0, 6).toUpperCase();
    return raw ? `#${raw}` : "";
  }

  async function initEnroll(publicCode, ssrHydrated) {
    detectInAppBrowser();
    const cardPreview = document.getElementById("enroll-card-preview");
    const businessEl = document.getElementById("enroll-business-name");
    const categoryEl = document.getElementById("enroll-category");
    const rewardEl = document.getElementById("enroll-reward-text");
    const targetBadge = document.getElementById("enroll-target-badge");
    const stampGrid = document.getElementById("enroll-stamp-grid");
    const welcomeBadge = document.getElementById("enroll-welcome-badge");
    const welcomeText = document.getElementById("enroll-welcome-text");
    const refBanner = document.getElementById("enroll-ref-banner");
    const expiryNotice = document.getElementById("enroll-expiry-notice");
    const expiryText = document.getElementById("enroll-expiry-text");
    const form = document.getElementById("enroll-form");
    const submitBtn = document.getElementById("enroll-submit");
    const successBox = document.getElementById("enroll-success");
    const appleBtn = document.getElementById("btn-apple-wallet");
    const googleBtn = document.getElementById("btn-google-wallet");
    const webPassLink = document.getElementById("btn-web-pass");

    const referralCode = (new URLSearchParams(window.location.search).get("ref") || "").trim();
    if (referralCode && refBanner) {
      refBanner.classList.remove("hidden");
    }

    if (!ssrHydrated) {
      try {
        const data = await apiJson(`/api/v1/public/programs/${encodeURIComponent(publicCode)}`);
        const program = data.program || {};
        const business = data.business || {};
        const target = Number(program.target) || 8;
        const welcomeStamps = Math.max(0, Number(program.welcomeStamps) || 0);
        if (businessEl) businessEl.textContent = business.name || "Stampies Merchant";
        if (categoryEl) categoryEl.textContent = business.category || "Loyalty";
        if (rewardEl) rewardEl.textContent = program.rewardText || "Free Reward";
        if (targetBadge) targetBadge.textContent = `${welcomeStamps} / ${target}`;
        applyCardTheme(cardPreview, program.brandColor);
        renderStampDots(stampGrid, welcomeStamps, target);

        if (welcomeBadge && welcomeStamps > 0) {
          if (welcomeText) {
            welcomeText.textContent = `Join today and start with +${welcomeStamps} free ${welcomeStamps === 1 ? "stamp" : "stamps"}!`;
          }
          welcomeBadge.classList.remove("hidden");
        }
        const disclosure = formatExpiryDisclosure(program);
        if (expiryNotice && disclosure) {
          if (expiryText) expiryText.textContent = disclosure;
          expiryNotice.classList.remove("hidden");
        }
      } catch (err) {
        showError(err.message);
      }
    }

    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      clearError();
      if (submitBtn) submitBtn.disabled = true;

      const nameVal = (document.getElementById("enroll-name")?.value || "").trim();
      const dayVal = Number(document.getElementById("enroll-bday-day")?.value || 0);
      const monthVal = Number(document.getElementById("enroll-bday-month")?.value || 0);
      const emailVal = (document.getElementById("enroll-email")?.value || "").trim();
      const marketingOptIn = Boolean(document.getElementById("enroll-marketing")?.checked);

      const payload = { marketingOptIn };
      if (nameVal) payload.customerName = nameVal;
      if (dayVal >= 1 && dayVal <= 31) payload.birthdayDay = dayVal;
      if (monthVal >= 1 && monthVal <= 12) payload.birthdayMonth = monthVal;
      if (emailVal) payload.email = emailVal;
      if (referralCode) payload.referralCode = referralCode;

      try {
        const result = await apiJson(`/api/v1/public/programs/${encodeURIComponent(publicCode)}/enroll`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        form.classList.add("hidden");
        if (successBox) successBox.classList.remove("hidden");

        if (webPassLink) {
          webPassLink.href = result.cardUrl || `/card/${encodeURIComponent(result.passToken)}`;
        }
        if (appleBtn && result.appleGrant && result.appleGrant.token) {
          appleBtn.href = appleWalletDownloadUrl(result.appleGrant.token);
          appleBtn.classList.remove("hidden");
        }
        if (googleBtn && result.googleGrant && result.googleGrant.token) {
          googleBtn.classList.remove("hidden");
          googleBtn.onclick = () => openGoogleWallet(result.googleGrant.token).catch((err) => showError(err.message));
        }
      } catch (err) {
        showError(err.message);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  function normalizeStateLabel(state, rewardAvailable) {
    const raw = String(state || "").toLowerCase();
    if (raw === "expired" || raw === "voided" || raw === "blocked") {
      return { label: raw === "blocked" ? "Voided" : "Expired", banner: "This pass has expired or been voided. Contact the business for help.", tone: "alert-error" };
    }
    if (raw === "redeemed") {
      return { label: "Redeemed", banner: "Reward redeemed! Collect your next stamp to start a fresh card.", tone: "alert-success" };
    }
    if (raw === "reward_ready" || raw === "reward-ready" || raw === "reward-earned" || rewardAvailable) {
      return { label: "Reward Ready", banner: "Reward unlocked! Show this QR code at the counter to redeem.", tone: "alert-success" };
    }
    return { label: "Active", banner: "", tone: "" };
  }

  function bindWifiCopy(btn, password) {
    if (!btn) return;
    btn.onclick = async () => {
      if (!password) return;
      try {
        await navigator.clipboard.writeText(password);
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = "Copy Wi-Fi Password"; }, 2000);
      } catch {
        btn.textContent = password;
      }
    };
  }

  function bindReferralCopy(btn, url) {
    if (!btn) return;
    btn.onclick = async () => {
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = "Copy Link"; }, 2000);
      } catch {
        const input = document.getElementById("card-referral-url");
        if (input) {
          input.select();
        }
        btn.textContent = "Selected";
        setTimeout(() => { btn.textContent = "Copy Link"; }, 2000);
      }
    };
  }

  async function initCard(passToken, cfg) {
    detectInAppBrowser();
    const cardEl = document.getElementById("live-pass-card");
    const businessEl = document.getElementById("card-business-name");
    const rewardEl = document.getElementById("card-reward-text");
    const stateBadge = document.getElementById("card-state-badge");
    const balanceEl = document.getElementById("card-balance");
    const nameEl = document.getElementById("card-customer-name");
    const stampGrid = document.getElementById("card-stamp-grid");
    const qrHost = document.getElementById("card-qr");
    const passIdEl = document.getElementById("card-pass-id");
    const bankedBox = document.getElementById("card-banked-rewards");
    const bankedText = document.getElementById("card-banked-rewards-text");
    const lastMsgBox = document.getElementById("card-last-message");
    const lastMsgSender = document.getElementById("card-last-message-sender");
    const lastMsgText = document.getElementById("card-last-message-text");
    const stateBanner = document.getElementById("card-state-banner");
    const refreshBtn = document.getElementById("card-refresh");
    const appleBtn = document.getElementById("card-apple-wallet");
    const googleBtn = document.getElementById("card-google-wallet");
    const referralBox = document.getElementById("card-referral-box");
    const referralInput = document.getElementById("card-referral-url");
    const copyReferralBtn = document.getElementById("card-copy-referral");
    const wifiBox = document.getElementById("card-wifi-box");
    const wifiSsid = document.getElementById("card-wifi-ssid");
    const copyWifiBtn = document.getElementById("card-copy-wifi");
    const linksBox = document.getElementById("card-links-box");

    if (copyWifiBtn && copyWifiBtn.dataset.wifiPass) {
      bindWifiCopy(copyWifiBtn, copyWifiBtn.dataset.wifiPass);
    }
    if (copyReferralBtn && copyReferralBtn.dataset.referralUrl) {
      bindReferralCopy(copyReferralBtn, copyReferralBtn.dataset.referralUrl);
    }
    if (googleBtn && cfg.googleGrantToken) {
      googleBtn.onclick = () => openGoogleWallet(cfg.googleGrantToken).catch((err) => showError(err.message));
    }

    async function loadCard() {
      clearError();
      try {
        const data = await apiJson(`/api/v1/public/cards/${encodeURIComponent(passToken)}`);
        const card = data.card || {};
        const target = Number(card.target) || 8;
        const balance = Number(card.balance) || 0;
        const rewardsAvailable = Math.max(0, Number(card.rewardsAvailable ?? 0));
        const st = normalizeStateLabel(card.state, card.rewardAvailable || rewardsAvailable > 0 || balance >= target);

        applyCardTheme(cardEl, card.brandColor);
        if (businessEl) businessEl.textContent = card.businessName || "Stampies";
        if (rewardEl) rewardEl.textContent = card.rewardText || "Loyalty Reward";
        if (stateBadge) stateBadge.textContent = st.label;
        if (balanceEl) balanceEl.textContent = `${balance} / ${target}`;
        if (nameEl) nameEl.textContent = card.customerName || "Member Pass";
        renderStampDots(stampGrid, balance, target);

        const qrPayload = card.passId || passToken;
        if (qrHost && window.StampiesQR) {
          window.StampiesQR.mountSvg(qrHost, qrPayload, { label: `Pass QR code ${qrPayload}` });
        }
        if (passIdEl) passIdEl.textContent = formatMemberCode(card, qrPayload);

        if (bankedBox) {
          if (rewardsAvailable > 0) {
            if (bankedText) {
              bankedText.textContent = `${rewardsAvailable} ${rewardsAvailable === 1 ? "reward" : "rewards"} ready to claim!`;
            }
            bankedBox.classList.remove("hidden");
          } else {
            bankedBox.classList.add("hidden");
          }
        }

        if (lastMsgBox) {
          if (card.lastMessage) {
            if (lastMsgSender) lastMsgSender.textContent = `Update from ${card.businessName || "Merchant"}:`;
            if (lastMsgText) lastMsgText.textContent = String(card.lastMessage);
            lastMsgBox.classList.remove("hidden");
          } else {
            lastMsgBox.classList.add("hidden");
          }
        }

        if (stateBanner) {
          if (st.banner) {
            stateBanner.className = `alert mt-3 ${st.tone}`;
            stateBanner.textContent = st.banner;
          } else {
            stateBanner.className = "alert mt-3 hidden";
          }
        }

        if (appleBtn && data.appleGrant && data.appleGrant.token) {
          appleBtn.href = appleWalletDownloadUrl(data.appleGrant.token);
          appleBtn.classList.remove("hidden");
        }
        if (googleBtn && data.googleGrant && data.googleGrant.token) {
          googleBtn.classList.remove("hidden");
          googleBtn.onclick = () => openGoogleWallet(data.googleGrant.token).catch((err) => showError(err.message));
        }

        if (referralBox) {
          if (card.referralUrl && /^https?:\/\//i.test(card.referralUrl)) {
            referralBox.classList.remove("hidden");
            if (referralInput) referralInput.value = card.referralUrl;
            if (copyReferralBtn) {
              copyReferralBtn.dataset.referralUrl = card.referralUrl;
              bindReferralCopy(copyReferralBtn, card.referralUrl);
            }
          } else {
            referralBox.classList.add("hidden");
          }
        }

        if (wifiBox && (card.wifiSsid || card.wifiPassword)) {
          wifiBox.classList.remove("hidden");
          if (wifiSsid) wifiSsid.textContent = card.wifiSsid || "Guest Wi-Fi";
          if (copyWifiBtn) {
            copyWifiBtn.dataset.wifiPass = card.wifiPassword || "";
            bindWifiCopy(copyWifiBtn, card.wifiPassword || "");
          }
        }

        if (linksBox) {
          const links = [];
          if (card.menuUrl) links.push({ label: "Menu", url: card.menuUrl });
          if (card.feedbackUrl) links.push({ label: "Feedback", url: card.feedbackUrl });
          if (card.customLinkUrl || card.customUrl) {
            links.push({ label: card.customLinkLabel || card.customUrlLabel || "Website", url: card.customLinkUrl || card.customUrl });
          }
          if (links.length > 0) {
            linksBox.classList.remove("hidden");
            linksBox.innerHTML = links
              .filter((l) => /^https?:\/\//i.test(l.url))
              .map((l) => `<a class="btn btn-secondary btn-sm" href="${UI.escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${UI.escapeHtml(l.label)}</a>`)
              .join("");
          }
        }
      } catch (err) {
        showError(err.message);
      }
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", loadCard);
    }
    // Only fetch on initial mount if page was not SSR-hydrated (or missing server SVG QR).
    if (!cfg.ssrHydrated || !cfg.hasQrSvg) {
      await loadCard();
    }
  }

  async function initPreferences(passToken, ssrHydrated) {
    const bizLabel = document.getElementById("pref-business-label");
    const nameInput = document.getElementById("pref-name");
    const dayInput = document.getElementById("pref-bday-day");
    const monthInput = document.getElementById("pref-bday-month");
    const marketingInput = document.getElementById("pref-marketing");
    const quickUnsub = document.getElementById("pref-quick-unsub");
    const form = document.getElementById("pref-form");
    const deleteBtn = document.getElementById("pref-delete");

    if (!ssrHydrated) {
      try {
        const prefs = await apiJson(`/api/v1/public/cards/${encodeURIComponent(passToken)}/preferences`);
        if (bizLabel) bizLabel.textContent = `Loyalty card for ${prefs.businessName || "this business"}`;
        if (nameInput) nameInput.value = prefs.customerName || "";
        if (dayInput && prefs.birthdayDay) dayInput.value = String(prefs.birthdayDay);
        if (monthInput && prefs.birthdayMonth) monthInput.value = String(prefs.birthdayMonth);
        if (marketingInput) marketingInput.checked = Boolean(prefs.marketingOptIn);
      } catch (err) {
        showError(err.message);
      }
    }

    if (quickUnsub) {
      quickUnsub.addEventListener("click", async () => {
        clearError();
        try {
          await apiJson(`/api/v1/public/cards/${encodeURIComponent(passToken)}/preferences`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ marketingOptIn: false }),
          });
          if (marketingInput) marketingInput.checked = false;
          showStatus("Unsubscribed. You will no longer receive marketing or birthday messages.");
        } catch (err) {
          showError(err.message);
        }
      });
    }

    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        const body = {
          customerName: (nameInput?.value || "").trim(),
          birthdayDay: dayInput?.value ? Number(dayInput.value) : null,
          birthdayMonth: monthInput?.value ? Number(monthInput.value) : null,
          marketingOptIn: Boolean(marketingInput?.checked),
        };
        try {
          await apiJson(`/api/v1/public/cards/${encodeURIComponent(passToken)}/preferences`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          showStatus("Your preferences have been updated.");
        } catch (err) {
          showError(err.message);
        }
      });
    }

    if (deleteBtn) {
      deleteBtn.addEventListener("click", async () => {
        clearError();
        if (!window.confirm("Permanently delete your loyalty pass and all personal data? This cannot be undone.")) {
          return;
        }
        try {
          await apiJson(`/api/v1/public/cards/${encodeURIComponent(passToken)}/preferences`, {
            method: "DELETE",
          });
          if (form) form.classList.add("hidden");
          deleteBtn.disabled = true;
          showStatus("Your loyalty pass and personal data have been permanently deleted.");
        } catch (err) {
          showError(err.message);
        }
      });
    }
  }

  function boot() {
    if (!UI) return;
    const cfg = UI.readConfig();
    if (cfg.portalView === "enroll") initEnroll(cfg.publicCode, Boolean(cfg.ssrHydrated));
    if (cfg.portalView === "card") initCard(cfg.passToken, cfg);
    if (cfg.portalView === "preferences") initPreferences(cfg.passToken, Boolean(cfg.ssrHydrated));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
