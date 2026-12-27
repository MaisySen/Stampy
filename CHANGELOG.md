# Changelog

## 1.0.0 (Build 20) - 2026-12-28

Level-zero rebuild, full physical-device QA on Samsung Galaxy A12 (`SM-A127F`, Android 13), SSR customer portal, direct iOS Safari Apple Wallet handoff, and complete mobile/backend/admin contract alignment.

Added and Fixed:

- **True SSR Customer Portal (`/p/:publicCode`, `/card/:passToken`, `/card/:passToken/preferences`)**: Server-side rendered directly from PostgreSQL with real business name, WCAG auto-contrasted brand colour, stamp grid, vector SVG QR code, Guest Wi-Fi, Menu links, and 404 page for invalid/unpublished codes (zero "Loading business..." or "Loading QR..." placeholders).
- **Direct Apple Wallet `.pkpass` Handoff & Dynamic Strip Art**: Added `GET /api/v1/public/wallet/apple/:grantToken` for native iOS Safari and mobile WebBrowser pass installation; upgraded `strip.png`/`@2x`/`@3x` to draw live filled/empty stamp punch progress, vermilion reward-ready state, voided projection, Guest Wi-Fi back fields, and real `/card/:token/preferences` back link.
- **Database Migration `004`**: Added `wifi_ssid`, `wifi_password`, `photo_url`, `expiry_policy`, `expiry_days` on `programs` and `card_token` on `memberships`.
- **Purged All Mobile Mocks & Fixed 15 Real Contract/Device Bugs**:
  - Removed all demo data from `src/data.ts`.
  - Fixed RN 0.79 / Hermes `expo-secure-store` session persistence (`src/lib/auth.ts`, verified across cold-kill `am force-stop` on Android 13).
  - Fixed `SettingsScreen` crash (`merchant.billingStatus` undefined before billing fetch) and hardened all `.toUpperCase()` calls across mobile screens; added `billingStatus` and `locationQuota` to `formatMerchantSummary`.
  - Fixed `SettingsScreen` `loadTeam()` wiping PIN confirmation and newly generated Staff Invite codes; hid `Revoke`/`Cycle Role` on owner/self rows.
  - Fixed inverted `ProgramScreen` `LIVE`/`Pause` toggle, `OnboardingScreen` auto-publish + 4-12 stepper alignment, `PassBuilderScreen` 4-12 stepper + base64/https media validation + green save confirmation, `AnalyticsScreen` integer percentage display, `StampScreen` Counter QR error guard, and `PassInstallScreen` direct `.pkpass` URL.
  - Fixed backend `COOLDOWN` `details.retryAfterSeconds` + catch-block error details forwarding, `card_token` pass lookup, customer detail event `delta` and `reason`, any-staff Counter Kiosk PIN verification, and Counter QR publish guard.
- **End-to-End Physical Device & Live Production Verification**:
  - Verified every mobile screen and user journey on connected Samsung Galaxy A12 (`SM-A127F`, Android 13, 720x1600): Auth, Legal, Sign Up, 4-Step Onboarding, Cold-Kill Session Persistence, Pass Hub, Pass Builder, Test Pass SSR Chrome Web Card, Counter QR, NFC, Manual Lookup + Stamp + Daily Limit + Cooldown Countdown, Analytics, Customers Detail, Win-Back Campaign, Team PIN + Staff Invite, Multi-Location CRUD, Counter Kiosk Mode Lock/Unlock, Audit Log, Light Mode, Permanent Account Deletion (`0` crashes, `0` JS errors in `logcat`).
  - Verified 20/20 live E2E (`scripts/e2e-live.mjs`) and live SSR browser QA (`0` console errors, `0` failed requests) on `https://stampies-api.onrender.com`.
  - Built final signed iOS Build 20 (`1.0.0 (20)`) and Android Preview APK v5 (`1.0.0 (5)`) with matching EAS OTA updates.

## 1.0.0 (Build 18) - 2026-12-28

Counterpress mobile asset and preset alignment, native Build 18 (iOS) / Build 3 (Android), EAS OTA updates, App Store Connect metadata, and live production visual QA.

Added and Completed:

- Regenerated Counterpress app icon (`assets/icon.png`, 1024x1024) and splash art (`assets/splash.png`, 1242x2436) in Stamp Forest `#154734`, warm stoneware `#F5F2EB`, and vermilion `#C24124` via `scripts/make-assets.py`.
- Removed all remaining legacy Orbix colour presets and defaults across `src/components/BarChart.tsx`, `src/components/PassPreview.tsx`, `src/screens/OnboardingScreen.tsx`, `src/screens/PassBuilderScreen.tsx`, `src/lib/pass.ts`, and `web/assets/app.js` (`orbix` replaced with `forest`).
- Built and submitted native iOS Build 18 (`1.0.0 (18)`, EAS `686a0850-029c-4524-8ea5-8805daa75bec`, submission `df044522-2201-4b1c-9b6a-cf407f147cf7`, ASC Build `a5e58d2a-42b5-48c5-a58d-de87c27f3d91`) verified `VALID` in TestFlight and attached to App Store Version `1.0`.
- Built native Android Preview APK v3 (`1.0.0 (3)`, EAS `faa40d49-392d-4bbe-9edf-e7d035f8c26f`) and published EAS OTA updates to both `testflight` and `preview` branches (`runtimeVersion: 1.0.0`).
- Populated complete App Store Connect (`6837253268`) `en-AU` Store metadata (subtitle, 1,110-char Apple 3.1.1-compliant description, keywords, promotional text, support/marketing/privacy URLs, copyright) and TestFlight `en-AU` beta localizations (`feedbackEmail: contact@fintex.au`, Build 18 What to Test notes).
- Completed live production browser QA on `https://stampies-api.onrender.com` (0 console errors, 0 failed requests, Light/Dark Counterpress parity, Pass Studio `forest` cover, mobile `/p/:code` enrollment + `/card/:token` web pass, and permanent QA account deletion) alongside 19/19 live E2E pass.

## 1.0.0 (Build 17) - 2026-12-27

Complete standalone Stampies production platform, live backend, Counterpress redesign, iOS TestFlight Build 17, and Android Preview APK.

Added and Completed:

- Standalone RS256 OIDC authentication server (`server/auth/oidc-issuer.mjs`) with scrypt password hashing, refresh rotation, staff invites, counter PIN verification + 5-attempt lockout, and Apple Guideline 5.1.1(v) account export and permanent deletion.
- Unified PostgreSQL 16 platform server (`server/api/platform-server.mjs`, `start.mjs`, `migrate.mjs`) with managed-Postgres non-superuser migration support, SSL auto-detection, canonical ledger-to-Wallet outbox worker, and Stripe AU GST billing/webhook support.
- Real Apple Wallet `.pkpass` signing (`pass.au.fintex.stampies`, cert `DZV9N9FF2V`) with pure-Node `@1x/@2x/@3x` PNG asset synthesis, WCAG >= 4.5:1 auto-contrasted ink, and PassKit `/v1` push update protocol.
- Counterpress visual design system across all 4 web surfaces (Public Site, Customer Zero-App Portal, Merchant Web Dashboard, Platform Super-Admin Console) with self-hosted `Bricolage Grotesque`, `Hanken Grotesk`, and `JetBrains Mono` fonts, Light stoneware default + Dark roastery slate parity, and aligned mobile theme (`src/theme.ts`).
- Complete 28-screen Expo SDK 53 mobile app wired to live APIs with camera QR scanning, offline stamp queue + authenticated sync drain, Pass Studio, Counter QR Kit, Analytics, Customers, Billing, Team, and optional Server settings override.
- Live production deployment on Render Singapore (`https://stampies-api.onrender.com`) verified 19/19 with zero skips (`appleWallet: true`, real signed `.pkpass`).
- Native iOS Build 17 (`1.0.0 (17)`, Xcode 26, EAS `9585424c-c86c-4ae0-aafb-12def042898f`) submitted and verified `VALID` in App Store Connect TestFlight `Internal` group (`6837253268`).
- Native Android Preview APK (`1.0.0 (2)`, EAS `d422475b-f4e4-4350-b787-6f6b31f8dd2f`) built and published.

## 1.0.0 - Initial MVP (2026-11-20)

First code in the repo.

- Rename: the app was first called Stampy. Stampy already exists, so the name changed to Stampies on 2026-11-20. App name, bundle ID au.fintex.stampies, SKU stampies-ios-1, share link stampies.app, and Powered by Stampies.

Added:

- README with the pitch, setup, MVP scope, and legal line.
- Docs: full plan, decisions, releases.
- Expo config: app.json, eas.json, package.json, TypeScript config.
- App source: Orbix theme, customer Wallet card, stamp flow, business Analytics, program settings.
- Pass builder: four step flow with live phone preview, big 0/9 stamp count, QR code, publish and share, marked Powered by Stampies.
- Fraud controls wired into the stamp flow: 4 digit staff PIN for staff stamps, 60 second cooldown, one stamp per day, blocked state with the reason, Check again button.
- Birthday reward card on the Wallet screen, and win-back and birthday lists on the Analytics screen.
- Privacy, terms, and support pages in docs and in the app, naming Fintex Australia Pty Ltd.
- Polish pass: empty states, error states, and pressed states on every screen, 48px minimum touch targets, phone width layout.
- No login. No ads.
