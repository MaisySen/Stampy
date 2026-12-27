-- Standalone Stampies identity, sessions, staff invites/PINs, billing profiles,
-- platform admins, and feature flags. Apply after 001-merchant-identities.sql.
CREATE SCHEMA IF NOT EXISTS stampies_identity;

CREATE TABLE IF NOT EXISTS stampies_identity.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE CHECK (length(trim(email)) BETWEEN 3 AND 320),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  password_hash TEXT NOT NULL CHECK (length(password_hash) >= 32),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'deleted')),
  accepted_terms_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS users_email_lower
  ON stampies_identity.users (lower(email));

CREATE TABLE IF NOT EXISTS stampies_identity.refresh_tokens (
  token_hash CHAR(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id UUID NOT NULL REFERENCES stampies_identity.users(id) ON DELETE CASCADE,
  family_id UUID NOT NULL DEFAULT gen_random_uuid(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_hash CHAR(64) CHECK (replaced_by_hash IS NULL OR replaced_by_hash ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refresh_tokens_user
  ON stampies_identity.refresh_tokens (user_id, expires_at);

CREATE TABLE IF NOT EXISTS stampies_identity.password_resets (
  token_hash CHAR(64) PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id UUID NOT NULL REFERENCES stampies_identity.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_resets_user
  ON stampies_identity.password_resets (user_id, expires_at);

CREATE TABLE IF NOT EXISTS stampies_identity.merchant_profiles (
  merchant_id UUID PRIMARY KEY REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'cafe' CHECK (length(trim(category)) BETWEEN 1 AND 80),
  abn TEXT CHECK (abn IS NULL OR length(trim(abn)) BETWEEN 1 AND 32),
  logo_url TEXT,
  website_url TEXT,
  support_email TEXT,
  plan TEXT NOT NULL DEFAULT 'trial'
    CHECK (plan IN ('trial', 'active', 'past_due', 'cancelled')),
  trial_ends_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
  location_quota INTEGER NOT NULL DEFAULT 1 CHECK (location_quota BETWEEN 1 AND 500),
  billing_interval TEXT NOT NULL DEFAULT 'month'
    CHECK (billing_interval IN ('month', 'year')),
  stripe_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stampies_identity.staff_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  email TEXT NOT NULL CHECK (length(trim(email)) BETWEEN 3 AND 320),
  name TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'manager', 'staff', 'viewer')),
  invited_by UUID REFERENCES stampies_identity.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_invites_merchant
  ON stampies_identity.staff_invites (merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stampies_identity.staff_pins (
  merchant_id UUID NOT NULL REFERENCES stampies_identity.merchants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES stampies_identity.users(id) ON DELETE CASCADE,
  pin_hash TEXT NOT NULL CHECK (length(pin_hash) >= 32),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, user_id)
);

CREATE TABLE IF NOT EXISTS stampies_identity.platform_admins (
  user_id UUID PRIMARY KEY REFERENCES stampies_identity.users(id) ON DELETE CASCADE,
  granted_by UUID REFERENCES stampies_identity.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stampies_identity.feature_flags (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9._-]{2,80}$'),
  enabled BOOLEAN NOT NULL DEFAULT false,
  description TEXT NOT NULL DEFAULT '',
  updated_by UUID REFERENCES stampies_identity.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON SCHEMA stampies_identity FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA stampies_identity FROM PUBLIC;
