# Changelog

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
