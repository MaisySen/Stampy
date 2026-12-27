# Stampies API Contract (v1)

Single source of truth for Backend, Web Surfaces, Mobile App, and E2E tests.
All JSON responses use `Content-Type: application/json; charset=utf-8` and `Cache-Control: private, no-store`.
All timestamps are ISO-8601 UTC strings. All IDs are UUIDs or opaque URL-safe strings.
Every error response has shape: `{ "error": { "code": "string", "message": "string", "details"?: object } }`.

## 1. Health & OIDC Discovery

- `GET /health` -> `200 { "ok": true, "service": "stampies-api", "version": "1.0.0" }`
- `GET /ready` -> `200 { "ok": true, "db": "ok", "appleWallet": boolean, "googleWallet": boolean }` (503 if DB down)
- `GET /.well-known/openid-configuration` -> Standard OIDC discovery JSON (`issuer`, `jwks_uri`, `id_token_signing_alg_values_supported: ["RS256"]`)
- `GET /.well-known/jwks.json` -> `{ "keys": [JWK] }`

## 2. Authentication & Account (Standalone Stampies RS256 OIDC)

- `POST /api/v1/auth/signup`
  - Body: `{ "name": string, "email": string, "password": string, "acceptedTerms": true }`
  - Returns `201`: `{ "user": UserProfile, "accessToken": string, "refreshToken": string, "expiresIn": number }`
- `POST /api/v1/auth/login`
  - Body: `{ "email": string, "password": string }`
  - Returns `200`: `{ "user": UserProfile, "accessToken": string, "refreshToken": string, "expiresIn": number, "merchants": MerchantSummary[] }`
- `POST /api/v1/auth/refresh`
  - Body: `{ "refreshToken": string }`
  - Returns `200`: `{ "accessToken": string, "refreshToken": string, "expiresIn": number }`
- `POST /api/v1/auth/logout`
  - Body: `{ "refreshToken": string }` -> `204`
- `POST /api/v1/auth/forgot-password`
  - Body: `{ "email": string }` -> `200 { "sent": true }`
- `POST /api/v1/auth/reset-password`
  - Body: `{ "token": string, "password": string }` -> `200 { "reset": true }`
- `GET /api/v1/me` (Bearer JWT)
  - Returns `200`: `{ "user": UserProfile, "merchants": MerchantSummary[], "isPlatformAdmin": boolean }`
- `POST /api/v1/invites/:token/accept` (Bearer JWT or new user `{ "name", "email", "password", "pin" }`)
  - Returns `200`: `{ "merchant": MerchantSummary, "accessToken"?: string, "refreshToken"?: string }`
- `POST /api/v1/account/export` (Bearer JWT) -> `200 { "exportedAt": string, "user": object, "merchants": object[] }`
- `DELETE /api/v1/account` (Bearer JWT, Apple Guideline 5.1.1(v))
  - Body: `{ "password": string, "confirmText": "DELETE", "deleteOwnedBusinesses"?: boolean }`
  - Returns `200 { "deleted": true }`

## 3. Public Customer & Wallet (Zero Login Required)

- `GET /api/v1/public/programs/:publicCode`
  - Returns `200`: `{ "program": PublicProgram, "business": { "name": string, "category": string, "logoUrl": string | null }, "wallets": { "apple": boolean, "google": boolean } }`
- `POST /api/v1/public/programs/:publicCode/enroll`
  - Body: `{ "customerName"?: string, "birthdayMonth"?: number, "birthdayDay"?: number, "email"?: string, "marketingOptIn": boolean }`
  - Returns `201`: `{ "passId": string, "passToken": string, "cardUrl": string, "appleGrant"?: { "token": string, "expiresAt": string }, "googleGrant"?: { "token": string, "expiresAt": string }, "card": CustomerCardView }`
- `GET /api/v1/public/cards/:passToken`
  - Returns `200`: `{ "card": CustomerCardView, "appleGrant"?: { "token": string, "expiresAt": string }, "googleGrant"?: { "token": string, "expiresAt": string } }`
- `GET /api/v1/public/cards/:passToken/preferences` -> `200 { "customerName": string | null, "birthdayMonth": number | null, "birthdayDay": number | null, "email": string | null, "marketingOptIn": boolean, "businessName": string }`
- `PATCH /api/v1/public/cards/:passToken/preferences` -> Body `{ "customerName"?, "birthdayMonth"?, "birthdayDay"?, "marketingOptIn"? }` -> `200 { "updated": true, "marketingOptIn": boolean }`
- `DELETE /api/v1/public/cards/:passToken/preferences` -> `200 { "deleted": true }`
- `POST /wallet/apple` (Authorization: Bearer <90s grant token>) -> `200 application/vnd.apple.pkpass`
- `POST /wallet/google` (Authorization: Bearer <90s grant token>) -> `200 { "saveUrl": string }`
- Apple PassKit `/v1/devices/:deviceLibraryId/registrations/:passTypeId/:serial` (POST/DELETE), `/v1/devices/:deviceLibraryId/registrations/:passTypeId` (GET), `/v1/passes/:passTypeId/:serial` (GET + 304), `/v1/log` (POST).

## 4. Merchant Onboarding, Locations, Team & Programs (Bearer JWT)

- `POST /api/v1/merchants` (Onboarding Wizard)
  - Body: `{ "name": string, "category": string, "abn"?: string, "location": { "name": string, "address": string, "lat"?: number, "lng"?: number, "timeZone": string }, "program": { "rewardText": string, "target": number, "dailyLimit"?: number, "cooldownSeconds"?: number, "brandColor"?: string, "coverStyle"?: string } }`
  - Returns `201`: `{ "merchant": MerchantSummary, "location": LocationRecord, "program": ProgramRecord }`
- `GET /api/v1/merchants/:businessId` -> `200 { "merchant": MerchantDetail, "locations": LocationRecord[], "programs": ProgramRecord[] }`
- `PATCH /api/v1/merchants/:businessId` -> updates business profile/settings
- `GET/POST/PATCH /api/v1/merchants/:businessId/locations`
- `GET/POST/PATCH/DELETE /api/v1/merchants/:businessId/team` & `POST .../team/invites` & `POST .../team/pin-verify` (`{ "pin": string }` -> `{ "verified": true, "member": { "id", "name", "role" } }`)
- `GET/POST/PATCH /api/v1/merchants/:businessId/programs` & `POST .../programs/:programId/publish` -> `200 { "program": ProgramRecord, "shareUrl": string }`
- `POST /api/v1/merchants/:businessId/counter-qr` -> Body `{ "locationId": string, "programId": string, "kind": "enroll" | "checkin" }` -> `200 { "code": string, "url": string, "expiresAt": string }`
- `GET /api/v1/merchants/:businessId/audit-logs?limit=50`

## 5. Loyalty Counter Transactions (Bearer JWT + Idempotency-Key)

- `GET /api/v1/loyalty/passes/:passId?businessId=...` -> `200 { "pass": MerchantPassView }`
- `POST /api/v1/loyalty/stamps` (Header `Idempotency-Key`)
  - Body: `{ "businessId": string, "membershipId"?: string, "passId"?: string, "locationId": string, "method"?: "QR" | "Staff" | "NFC", "count"?: number, "auditReason"?: string }`
  - Returns `200`: `{ "transaction": { "eventId": string, "duplicate": boolean, "balance": number, "target": number, "rewardAvailable": boolean, "state": PassState, "walletQueued": boolean } }`
- `POST /api/v1/loyalty/redemptions` (Header `Idempotency-Key`)
  - Body: `{ "businessId": string, "membershipId"?: string, "passId"?: string, "locationId": string, "kind"?: "reward" | "birthday", "auditReason"?: string }`
  - Returns `200`: `{ "transaction": { "eventId": string, "duplicate": boolean, "balance": number, "target": number, "state": PassState, "walletQueued": boolean } }`
- `POST /api/v1/loyalty/passes/:membershipId/void` (Manager+, `{ "businessId", "reason" }`) -> `200 { "voided": true }`

## 6. Analytics, Customers, Campaigns & Billing (Bearer JWT)

- `GET /api/v1/merchants/:businessId/analytics?range=7d|30d|90d|all&locationId=...`
  - Returns `200`: `{ "range": string, "stampsGiven": number, "activePasses": number, "uniqueVisitors": number, "repeatRate": number, "redemptionCount": number, "redemptionRate": number, "split": { "QR": number, "Staff": number, "NFC": number }, "series": Array<{ "label": string, "date": string, "stamps": number }>, "recent": RecentEvent[] }`
- `GET /api/v1/merchants/:businessId/customers?q=...&filter=all|reward-ready|lapsed|birthdays|opted-in`
- `GET /api/v1/merchants/:businessId/customers/:membershipId`
- `GET /api/v1/merchants/:businessId/campaigns`
- `POST /api/v1/merchants/:businessId/campaigns/winback`
  - Body: `{ "membershipIds"?: string[], "message": string }`
  - Returns `200`: `{ "campaignId": string, "queued": number, "skippedOptOut": number, "skippedRateLimit": number, "skippedNoChannel": number }`
- `GET /api/v1/merchants/:businessId/billing` -> `{ "plan": "trial" | "active" | "past_due" | "cancelled", "trialEndsAt": string | null, "locationQuota": number, "locationsUsed": number, "monthlyAudExGst": number, "stripeConfigured": boolean }`
- `POST /api/v1/merchants/:businessId/billing/checkout` (Web only; Body `{ "interval": "month" | "year", "locations": number }`) -> `{ "checkoutUrl": string }`
- `POST /api/v1/merchants/:businessId/billing/portal` (Web only) -> `{ "portalUrl": string }`
- `POST /api/v1/webhooks/stripe` (Stripe-Signature verified)

## 7. Platform Super-Admin (Bearer JWT with `isPlatformAdmin: true`)

- `GET /api/v1/admin/overview`
- `GET /api/v1/admin/merchants?q=...&status=...`
- `POST /api/v1/admin/merchants/:businessId/suspend` (`{ "reason": string }`)
- `POST /api/v1/admin/merchants/:businessId/unsuspend` (`{ "reason": string }`)
- `POST /api/v1/admin/merchants/:businessId/extend-trial` (`{ "days": number, "reason": string }`)
- `GET /api/v1/admin/wallet-health`
- `POST /api/v1/admin/wallet/cleanup-dead-wakes` (`{ "dryRun": boolean }`)
- `GET /api/v1/admin/fraud`
- `GET /api/v1/admin/dsar`
- `GET /api/v1/admin/feature-flags` & `PATCH /api/v1/admin/feature-flags/:key` (`{ "enabled": boolean, "reason": string }`)
- `GET /api/v1/admin/audit-logs`
