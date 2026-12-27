/* Interactive Sample Pass & Pricing Calculator for Stampies Landing Page */
(function () {
  function initLanding() {
    const UI = window.StampiesUI;
    const grid = document.getElementById("demo-stamp-grid");
    const status = document.getElementById("demo-status");
    const badge = document.getElementById("demo-badge");
    const card = document.getElementById("demo-pass-card");
    const qrHost = document.getElementById("demo-qr");
    const addBtn = document.getElementById("demo-add-stamp");
    const resetBtn = document.getElementById("demo-reset");

    const target = 8;
    let stamps = 5;

    function renderStamps(freshIndex) {
      if (!grid) return;
      const iconHtml = UI && UI.stampIconSvg ? UI.stampIconSvg() : "&#10003;";
      grid.innerHTML = "";
      for (let i = 1; i <= target; i++) {
        const dot = document.createElement("div");
        const filled = i <= stamps;
        dot.className =
          "pass-stamp-dot" +
          (filled ? " is-filled" : "") +
          (freshIndex === i ? " is-fresh" : "");
        dot.innerHTML = filled ? `<span>${iconHtml}</span>` : `<span>${i}</span>`;
        grid.appendChild(dot);
      }
      if (status) {
        status.textContent = `${stamps} / ${target}`;
      }
      if (badge) {
        const left = Math.max(0, target - stamps);
        badge.textContent = left === 0 ? "Reward ready" : `${left} to go`;
      }
    }

    if (qrHost && window.StampiesQR) {
      window.StampiesQR.mountSvg(qrHost, "stampies:demo:byron-roasters-01", { label: "Sample pass QR code" });
    }

    if (addBtn) {
      addBtn.addEventListener("click", () => {
        if (stamps >= target) {
          stamps = 1;
        } else {
          stamps += 1;
        }
        renderStamps(stamps);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        stamps = 0;
        renderStamps(-1);
      });
    }

    const swatches = document.querySelectorAll("[data-demo-color]");
    swatches.forEach((btn) => {
      btn.addEventListener("click", () => {
        const hex = btn.getAttribute("data-demo-color") || "#154734";
        swatches.forEach((b) => b.classList.toggle("is-active", b === btn));
        if (card && UI) {
          const { ink } = UI.pickInkForHex(hex);
          card.style.setProperty("--brand-color", hex);
          card.style.setProperty("--brand-ink", ink);
        }
      });
    });

    renderStamps(-1);

    // Pricing calculator (A$39 ex GST first location, A$25 ex GST extra, -20% annual, +10% AU GST)
    let cycle = "month";
    const slider = document.getElementById("calc-locations");
    const locLabel = document.getElementById("calc-loc-label");
    const firstEl = document.getElementById("price-first");
    const extraEl = document.getElementById("price-extra");
    const subEl = document.getElementById("calc-subtotal");
    const gstEl = document.getElementById("calc-gst");
    const totalEl = document.getElementById("calc-total");
    const periodEl = document.getElementById("calc-period");

    function updatePricing() {
      const locations = Math.max(1, Number(slider ? slider.value : 1) || 1);
      const discount = cycle === "year" ? 0.8 : 1;
      const firstRate = 39 * discount;
      const extraRate = 25 * discount;
      const monthlySubtotal = firstRate + Math.max(0, locations - 1) * extraRate;
      const billedSubtotal = cycle === "year" ? monthlySubtotal * 12 : monthlySubtotal;
      const gst = billedSubtotal * 0.1;
      const total = billedSubtotal + gst;

      if (locLabel) locLabel.textContent = String(locations);
      if (firstEl) firstEl.textContent = `A$${firstRate.toFixed(cycle === "year" ? 2 : 0)}`;
      if (extraEl) extraEl.textContent = `A$${extraRate.toFixed(cycle === "year" ? 2 : 0)}`;
      if (subEl) subEl.textContent = `A$${billedSubtotal.toFixed(2)}`;
      if (gstEl) gstEl.textContent = `A$${gst.toFixed(2)}`;
      if (totalEl) totalEl.textContent = `A$${total.toFixed(2)}`;
      if (periodEl) periodEl.textContent = cycle === "year" ? "year" : "month";
    }

    document.querySelectorAll("[data-billing-cycle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        cycle = btn.getAttribute("data-billing-cycle") === "year" ? "year" : "month";
        document.querySelectorAll("[data-billing-cycle]").forEach((b) => {
          const active = b.getAttribute("data-billing-cycle") === cycle;
          b.setAttribute("aria-pressed", active ? "true" : "false");
          b.classList.toggle("is-active", active);
        });
        updatePricing();
      });
    });

    if (slider) {
      slider.addEventListener("input", updatePricing);
    }
    updatePricing();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initLanding);
  } else {
    initLanding();
  }
})();
