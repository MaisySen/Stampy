/* Stampies Theme Controller & Shared UI Utilities */
(function () {
  const STORAGE_KEY = "stampies.theme";

  function readConfig() {
    const meta = document.querySelector('meta[name="stampies-config"]');
    if (!meta) return { apiBase: "", surface: "public" };
    try {
      return JSON.parse(meta.getAttribute("content") || "{}");
    } catch {
      return { apiBase: "", surface: "public" };
    }
  }

  function applyTheme(theme) {
    const mode = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", mode);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", mode === "light" ? "#F6F4EF" : "#0A0A0F");
    }
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.setAttribute("aria-pressed", mode === "light" ? "true" : "false");
      const label = btn.querySelector("[data-theme-label]");
      if (label) {
        label.textContent = mode === "light" ? "Dark" : "Light";
      }
    });
  }

  function initTheme() {
    let saved = "dark";
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "light" || stored === "dark") {
        saved = stored;
      }
    } catch {
      saved = "dark";
    }
    applyTheme(saved);

    document.addEventListener("click", (event) => {
      const toggle = event.target.closest("[data-theme-toggle]");
      if (!toggle) return;
      const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
      const next = current === "light" ? "dark" : "light";
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Storage unavailable; apply in-memory only.
      }
      applyTheme(next);
    });
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "").trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return { r: 201, g: 184, b: 255 };
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }

  function luminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function contrastRatio(hexA, hexB) {
    const l1 = luminance(hexA);
    const l2 = luminance(hexB);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function pickInkForHex(bgHex) {
    const darkInk = "#17171E";
    const lightInk = "#FFFFFF";
    const darkRatio = contrastRatio(bgHex, darkInk);
    const lightRatio = contrastRatio(bgHex, lightInk);
    if (darkRatio >= lightRatio) {
      return { ink: darkInk, ratio: darkRatio };
    }
    return { ink: lightInk, ratio: lightRatio };
  }

  function apiUrl(path) {
    const cfg = readConfig();
    const base = String(cfg.apiBase || "").replace(/\/+$/, "");
    return base ? `${base}${path}` : path;
  }

  function randomKey() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  window.StampiesUI = {
    readConfig,
    applyTheme,
    escapeHtml,
    contrastRatio,
    pickInkForHex,
    apiUrl,
    randomKey,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initTheme);
  } else {
    initTheme();
  }
})();
