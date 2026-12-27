-- Program Wi-Fi, photo, expiry policy, and customer card_token for real
-- back-of-pass preferences links and SSR customer portal rendering.
-- Apply after 003-program-design-campaigns-audit.sql.

ALTER TABLE stampies_loyalty.programs
  ADD COLUMN IF NOT EXISTS wifi_ssid TEXT,
  ADD COLUMN IF NOT EXISTS wifi_password TEXT,
  ADD COLUMN IF NOT EXISTS photo_url TEXT,
  ADD COLUMN IF NOT EXISTS expiry_policy VARCHAR(24) NOT NULL DEFAULT 'none'
    CHECK (expiry_policy IN ('none', 'rolling_days', 'fixed_date')),
  ADD COLUMN IF NOT EXISTS expiry_days INTEGER
    CHECK (expiry_days IS NULL OR expiry_days BETWEEN 1 AND 3650);

ALTER TABLE stampies_loyalty.memberships
  ADD COLUMN IF NOT EXISTS card_token TEXT;

REVOKE ALL ON SCHEMA stampies_loyalty FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA stampies_loyalty FROM PUBLIC;
