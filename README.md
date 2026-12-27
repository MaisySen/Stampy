# Stampies

Paper stamp cards, rebuilt for Apple and Google Wallet.

Stampies is a digital loyalty app for small businesses. Customers add a business card to their Wallet once. They earn stamps by NFC tap, QR code, or staff stamp. When the card is full, they get the reward. No app download. No card to lose. No login.

## Who it is for

Start narrow: cafes, bakeries, and barbers in Sydney. These businesses want repeat customers, and their customers already carry a phone all day.

## How it works

Customer side:

1. Add the business card to Apple Wallet or Google Wallet.
2. Earn a stamp at the counter by tap, scan, or staff stamp.
3. Watch progress on the card. At 8 stamps, the 9th visit earns the reward.
4. Redeem the reward at the counter.

Business side:

1. Set the reward rule and card design in the dashboard.
2. Give stamps from the counter with NFC, QR, or staff stamp.
3. See stamps given, customers who visited, and stamps over time.
4. Send a nearby nudge when a customer is close, and a birthday treat on their birthday.

## Pass builder

A business builds its own pass in four steps: Details, Design, Links, Preview. Details are the business name, reward text, and stamp target, with 9 as the default. Design is the brand colour, cover style, and an optional business photo. Links are the menu, Wi-Fi, feedback, and one external link. All fields are business made, optional where marked, and clearable. The Preview step shows a live phone preview titled Building your pass, with the photo front and centre, the stamp count big as 0/9, and a QR code to add the pass to Wallet. Publish shows the share link and QR code. The customer needs no app download to add the pass. Every pass is marked Powered by Stampies.

## Fraud controls

Staff stamps need the 4 digit staff code, set in Program settings. A stamp is blocked during the 60 second cooldown, and after one stamp per day. The stamp screen shows the reason when a stamp is blocked, and a Check again button. No login is needed.

## Birthday and win-back

The Wallet screen shows a birthday reward card when the birthday is this month, and a ready state on the day itself. Analytics shows a win-back list for customers quiet for 30 days or more, with a Send nudge button per customer, and a birthdays this month list. Lists use local demo customers, and the business can clear them from Analytics.

## Legal pages

Privacy, terms, and support pages live in `docs/PRIVACY.md`, `docs/TERMS.md`, and `docs/SUPPORT.md`, and in the app under Program, About Stampies. Each names Fintex Australia Pty Ltd (ABN 60 688 406 108), contact contact@fintex.au, and website https://fintex.au. No login is needed, and no ads are shown.

## What is in this repo

- `App.tsx` and `src/`: the Expo SDK 53 app (28 merchant and counter screens, Counterpress theme, SecureStore JWT auth, live camera QR scanner, offline stamp queue with authenticated drain, Pass Studio, Counter QR Kit, Analytics, Customers, Billing, Team, and permanent in-app Account Deletion).
- `server/auth/`: standalone RS256 OIDC issuer (`/.well-known/openid-configuration`, `/.well-known/jwks.json`), scrypt password hashing, refresh rotation, staff invites, and counter PIN verification.
- `server/loyalty/`: canonical PostgreSQL 16 loyalty ledger, cooldown/daily limits, dynamic counter QR codes, opt-in win-back campaigns, audit logs, and wallet projection outbox.
- `server/wallet/`: Apple Wallet `.pkpass` CMS signing (`openssl smime`), pure-Node `@1x/@2x/@3x` PNG asset generation with WCAG auto-contrast, PassKit `/v1` update protocol, APNs wake worker, and Google Wallet updater.
- `server/api/`: unified production server (`platform-server.mjs`, `start.mjs`, `migrate.mjs`, `billing.mjs`), `Dockerfile`, and `render.yaml`.
- `web/`: zero-bundler Node ESM web router serving all 4 surfaces (Public Site, Customer Zero-App Portal, Merchant Web Dashboard, Platform Super-Admin Console) plus self-hosted `.woff2` fonts under strict CSP.
- `scripts/`: `e2e-live.mjs`, `verify-apple-pkpass.mjs`, `make-assets.py`, `check-ci-config.mjs`, `run-tests.mjs`, and `scan.mjs`.
- `tests/`: unit tests (`142`), web surface tests (`10`), PostgreSQL 16 platform E2E (`12`), PostgreSQL 16 loyalty/auth suites (`50`), and Wallet suites (`25`).

## Live Production Deployment

- Production API, Web Surfaces, and Wallet Server: `https://stampies-api.onrender.com` (Render Singapore, PostgreSQL 16, live Apple Wallet `.pkpass` signing with Pass Type ID `pass.au.fintex.stampies` and certificate `DZV9N9FF2V`)
- Public Site: `/` (`https://stampies-api.onrender.com/`), `/privacy`, `/terms`, `/support`
- Customer Zero-App Portal (True SSR from PostgreSQL, zero loading placeholders): `/p/:publicCode`, `/card/:passToken`, `/card/:passToken/preferences`, plus direct iOS Safari `.pkpass` handoff at `GET /api/v1/public/wallet/apple/:grantToken`
- Merchant Web Dashboard: `/app` (Overview & Analytics, Pass Studio, Counter QR Kit, Web Stamper, Customers, Billing & AU GST, Team & Settings, Staff Invite acceptance `/app/invite/:token`, Password Reset `/app/reset-password`)
- Platform Super-Admin Console: `/admin`
- Native iOS App (TestFlight Build 20, `1.0.0 (20)`, Xcode 26): App Store Connect ID `6837253268`, Bundle ID `au.fintex.stampies`, full `en-AU` App Store and TestFlight metadata populated
- Native Android Preview APK (`1.0.0 (5)`): verified end-to-end on physical Samsung Galaxy A12 (`SM-A127F`, Android 13, 0 crashes, 0 JS errors)
- EAS OTA Updates (`runtimeVersion: 1.0.0`): published to both `testflight` and `preview` branches
- Branded custom domain `stampies.fintex.au` is pre-staged on Render (`srv-dcoh5jvb9u1s73etqv2g`) awaiting the GoDaddy SMS 2FA confirmation to save the CNAME record (`stampies` -> `stampies-api.onrender.com`).

## Design

Counterpress visual system across all 4 web surfaces and the Expo mobile app. Light default ("Counter Paper": `#F5F2EB` stoneware canvas, `#FFFFFF` paper surface, `#141413` obsidian ink, `#154734` Stamp Forest accent, `#C24124` vermilion stamp accent) with true Dark parity ("Roastery Slate": `#111110` canvas, `#191917` surface, `#4EC492` Eucalyptus accent). Self-hosted `Bricolage Grotesque`, `Hanken Grotesk`, and `JetBrains Mono` fonts served locally under strict `font-src 'self'` CSP, authentic Apple Wallet Store Card proportions, WCAG AA/AAA auto-contrasted pass ink, `tabular-nums` financial figures, and 48px touch targets.

## Setup

Requirements: Node 20 or later, npm, the Expo Go app on a phone for testing, and an EAS account for builds.

Install:

```sh
npm install
```

Generate the brand assets (icon and splash art):

```sh
python3 scripts/make-assets.py
```

Run in development:

```sh
npm start
```

Then scan the QR code with Expo Go, or press `i` for iOS Simulator, `a` for Android Emulator.

Typecheck:

```sh
npm run typecheck
```

## Configuration

Copy `.env.example` to `.env` and fill in values for your environment. Never commit `.env`. Values come from an ignored `.env` file or CI secrets at build time. Placeholders only in source. Replace the zero project ID in `app.json` and `eas.json` with the real EAS project ID when the EAS project is created.

## MVP scope

MVP is: Wallet pass creation, the pass builder, QR and staff stamping, reward redemption, basic analytics, birthday reward, and the business dashboard. NFC tap, nearby nudges, win-back campaigns, and multi-location support come in V2. See `docs/PLAN.md`.

## Privacy

The Wallet card only knows where the business is. The phone works out when the customer is nearby, on the device. Stampies does not track a customer live. There is no login and no ads for now.

## Legal

Stampies is provided by Fintex Australia Pty Ltd (ABN 60 688 406 108), New South Wales, Australia. Contact: contact@fintex.au. Website: https://fintex.au
