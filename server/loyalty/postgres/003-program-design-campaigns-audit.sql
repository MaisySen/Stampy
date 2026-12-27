-- Program design, location metadata, customer preferences, opt-in campaigns,
-- dynamic counter QR codes, audit logs, and canonical wallet projection outbox.
-- Apply after 001-loyalty-ledger.sql and 002-transactional-authority.sql.

ALTER TABLE stampies_loyalty.programs
  ADD COLUMN IF NOT EXISTS brand_color VARCHAR(7) NOT NULL DEFAULT '#1F2937',
  ADD COLUMN IF NOT EXISTS cover_style VARCHAR(64) NOT NULL DEFAULT 'classic',
  ADD COLUMN IF NOT EXISTS logo_url TEXT,
  ADD COLUMN IF NOT EXISTS menu_url TEXT,
  ADD COLUMN IF NOT EXISTS feedback_url TEXT,
  ADD COLUMN IF NOT EXISTS custom_link_label VARCHAR(80),
  ADD COLUMN IF NOT EXISTS custom_link_url TEXT,
  ADD COLUMN IF NOT EXISTS geofence_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS geofence_message VARCHAR(160),
  ADD COLUMN IF NOT EXISTS birthday_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS birthday_reward TEXT,
  ADD COLUMN IF NOT EXISTS winback_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS winback_days INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS expiry_iso VARCHAR(10),
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE stampies_loyalty.locations
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS time_zone VARCHAR(100) NOT NULL DEFAULT 'Australia/Sydney',
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE stampies_loyalty.memberships
  ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS birthday_month SMALLINT,
  ADD COLUMN IF NOT EXISTS birthday_day SMALLINT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS marketing_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS preference_token_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS source_version BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_visit_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_visits INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS birthday_redeemed_year INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS memberships_preference_token_hash_idx
  ON stampies_loyalty.memberships (preference_token_hash)
  WHERE preference_token_hash IS NOT NULL;

ALTER TABLE stampies_loyalty.events
  ADD COLUMN IF NOT EXISTS method VARCHAR(16) NOT NULL DEFAULT 'QR',
  ADD COLUMN IF NOT EXISTS audit_reason TEXT;

CREATE TABLE IF NOT EXISTS stampies_loyalty.campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'winback' CHECK (kind IN ('winback', 'birthday', 'broadcast')),
  message TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 320),
  queued_count INTEGER NOT NULL DEFAULT 0 CHECK (queued_count >= 0),
  skipped_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (skipped_opt_out >= 0),
  skipped_rate_limit INTEGER NOT NULL DEFAULT 0 CHECK (skipped_rate_limit >= 0),
  skipped_no_channel INTEGER NOT NULL DEFAULT 0 CHECK (skipped_no_channel >= 0),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaigns_merchant_created
  ON stampies_loyalty.campaigns (merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stampies_loyalty.campaign_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES stampies_loyalty.campaigns(id) ON DELETE CASCADE,
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL REFERENCES stampies_loyalty.memberships(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('wallet', 'email', 'none')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  local_day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaign_deliveries_member_day
  ON stampies_loyalty.campaign_deliveries (membership_id, local_day);

CREATE TABLE IF NOT EXISTS stampies_loyalty.dynamic_counter_codes (
  code VARCHAR(64) PRIMARY KEY CHECK (code ~ '^[A-Za-z0-9_-]{16,64}$'),
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES stampies_loyalty.locations(id) ON DELETE CASCADE,
  program_id UUID NOT NULL REFERENCES stampies_loyalty.programs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('enroll', 'checkin')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dynamic_counter_codes_expiry
  ON stampies_loyalty.dynamic_counter_codes (expires_at);

CREATE TABLE IF NOT EXISTS stampies_loyalty.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  actor_user_id UUID,
  actor_role TEXT,
  action TEXT NOT NULL CHECK (length(trim(action)) BETWEEN 1 AND 120),
  target_type TEXT,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_logs_merchant_created
  ON stampies_loyalty.audit_logs (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_logs_action_created
  ON stampies_loyalty.audit_logs (action, created_at DESC);

CREATE TABLE IF NOT EXISTS stampies_loyalty.wallet_projection_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  membership_id UUID NOT NULL REFERENCES stampies_loyalty.memberships(id) ON DELETE CASCADE,
  pass_id VARCHAR(80) NOT NULL CHECK (pass_id ~ '^[A-Za-z0-9_-]{8,80}$'),
  source_version BIGINT NOT NULL CHECK (source_version >= 1),
  event_type TEXT NOT NULL CHECK (event_type IN ('enroll', 'stamp', 'redeem', 'void', 'campaign', 'program_update')),
  change_message VARCHAR(200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS wallet_projection_outbox_pending
  ON stampies_loyalty.wallet_projection_outbox (status, created_at ASC)
  WHERE status IN ('pending', 'failed');

REVOKE ALL ON SCHEMA stampies_loyalty FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA stampies_loyalty FROM PUBLIC;
