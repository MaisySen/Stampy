-- Commercial loyalty engine expansion:
-- overflow banked rewards, welcome/milestone/referral/double-stamp mechanics,
-- 30-second undo ledger events, member codes, durable media storage,
-- real campaign delivery tracking, and Spam Act 2003 1-click unsubscribe tokens.
BEGIN;

ALTER TABLE stampies_loyalty.programs
  ADD COLUMN IF NOT EXISTS stamp_icon VARCHAR(32) NOT NULL DEFAULT 'coffee',
  ADD COLUMN IF NOT EXISTS welcome_stamps SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS milestone_at SMALLINT,
  ADD COLUMN IF NOT EXISTS milestone_reward VARCHAR(160),
  ADD COLUMN IF NOT EXISTS referral_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS referral_bonus_stamps SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS double_stamp_days SMALLINT[],
  ADD COLUMN IF NOT EXISTS double_stamp_start_hour SMALLINT,
  ADD COLUMN IF NOT EXISTS double_stamp_end_hour SMALLINT,
  ADD COLUMN IF NOT EXISTS terms_text TEXT,
  ADD COLUMN IF NOT EXISTS auto_welcome_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_birthday_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_winback_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_expiry_warn_enabled BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE stampies_loyalty.programs
  DROP CONSTRAINT IF EXISTS programs_welcome_stamps_check;
ALTER TABLE stampies_loyalty.programs
  ADD CONSTRAINT programs_welcome_stamps_check
  CHECK (welcome_stamps BETWEEN 0 AND 3);

ALTER TABLE stampies_loyalty.programs
  DROP CONSTRAINT IF EXISTS programs_referral_bonus_check;
ALTER TABLE stampies_loyalty.programs
  ADD CONSTRAINT programs_referral_bonus_check
  CHECK (referral_bonus_stamps BETWEEN 1 AND 5);

ALTER TABLE stampies_loyalty.locations
  ADD COLUMN IF NOT EXISTS opening_hours TEXT;

ALTER TABLE stampies_loyalty.memberships
  ADD COLUMN IF NOT EXISTS member_code VARCHAR(16),
  ADD COLUMN IF NOT EXISTS rewards_available INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS referred_by_membership_id UUID REFERENCES stampies_loyalty.memberships(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referral_awarded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unsubscribe_token_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS staff_notes TEXT,
  ADD COLUMN IF NOT EXISTS milestone_claimed_cycle INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_message TEXT;

ALTER TABLE stampies_loyalty.memberships
  DROP CONSTRAINT IF EXISTS memberships_rewards_available_check;
ALTER TABLE stampies_loyalty.memberships
  ADD CONSTRAINT memberships_rewards_available_check
  CHECK (rewards_available >= 0);

UPDATE stampies_loyalty.memberships
SET member_code = upper(substr(replace(pass_id, 'stp_', ''), 1, 6))
WHERE member_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS memberships_merchant_member_code_idx
  ON stampies_loyalty.memberships (merchant_id, member_code)
  WHERE member_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS memberships_unsubscribe_token_hash_idx
  ON stampies_loyalty.memberships (unsubscribe_token_hash)
  WHERE unsubscribe_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS memberships_card_token_idx
  ON stampies_loyalty.memberships (card_token)
  WHERE card_token IS NOT NULL;

-- Expand loyalty events for undo, bonus, milestone, and referral entries
ALTER TABLE stampies_loyalty.events
  DROP CONSTRAINT IF EXISTS events_event_type_check;
ALTER TABLE stampies_loyalty.events
  ADD CONSTRAINT events_event_type_check
  CHECK (event_type IN ('stamp', 'redeem', 'undo', 'bonus', 'milestone', 'referral'));

ALTER TABLE stampies_loyalty.events
  ADD COLUMN IF NOT EXISTS delta INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS reversed_event_id UUID REFERENCES stampies_loyalty.events(id) ON DELETE SET NULL;

-- Durable merchant media storage (logos and cover strips, max 512 KB each)
CREATE TABLE IF NOT EXISTS stampies_loyalty.media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('logo', 'strip')),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes BYTEA NOT NULL CHECK (octet_length(bytes) BETWEEN 16 AND 524288),
  sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE stampies_loyalty.media_assets FROM PUBLIC;
CREATE INDEX IF NOT EXISTS media_assets_merchant_kind_idx
  ON stampies_loyalty.media_assets (merchant_id, kind, created_at DESC);

-- Campaign delivery tracking + Google Wallet 3/24h push rate-limit index
ALTER TABLE stampies_loyalty.campaign_deliveries
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS provider_message_id TEXT,
  ADD COLUMN IF NOT EXISTS message TEXT;

CREATE INDEX IF NOT EXISTS campaign_deliveries_pending_idx
  ON stampies_loyalty.campaign_deliveries (status, channel, created_at ASC)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS campaign_deliveries_member_channel_created_idx
  ON stampies_loyalty.campaign_deliveries (membership_id, channel, created_at DESC);

-- Expand outbox event types to include undo and expiry_warning
ALTER TABLE stampies_loyalty.wallet_projection_outbox
  DROP CONSTRAINT IF EXISTS wallet_projection_outbox_event_type_check;
ALTER TABLE stampies_loyalty.wallet_projection_outbox
  ADD CONSTRAINT wallet_projection_outbox_event_type_check
  CHECK (event_type IN ('enroll', 'stamp', 'redeem', 'undo', 'void', 'campaign', 'program_update', 'expiry_warning'));

COMMIT;
