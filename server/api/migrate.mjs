// Idempotent versioned PostgreSQL migration runner for Stampies.
// Run by the privileged migration owner at deploy time or in tests.
// Never import or invoke from client bundles.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function resolvePgSsl(connectionString, env = process.env) {
  if (env.STAMPIES_PG_SSL === 'false') return false;
  if (env.STAMPIES_PG_SSL === 'no-verify') return { rejectUnauthorized: false };
  if (env.STAMPIES_PG_SSL === 'true') return { rejectUnauthorized: true };
  if (connectionString) {
    try {
      const host = new URL(connectionString).hostname;
      if (!host.includes('.') || host === 'localhost' || host === '127.0.0.1') {
        return false;
      }
      return { rejectUnauthorized: true };
    } catch {
      return { rejectUnauthorized: true };
    }
  }
  return false;
}

const MANAGED_TRANSACTIONAL_AUTHORITY_SQL = `
BEGIN;
CREATE OR REPLACE FUNCTION stampies_identity.lock_staff_authority(
  p_business text, p_issuer text, p_subject text, p_operation text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  v_merchant uuid;
  v_status text;
  v_member_status text;
  v_role text;
BEGIN
  SELECT m.id,m.status INTO v_merchant,v_status
    FROM stampies_identity.merchants AS m WHERE m.business_id=p_business FOR SHARE;
  IF NOT FOUND OR v_status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='FORBIDDEN';
  END IF;
  SELECT ms.status,ms.role INTO v_member_status,v_role
    FROM stampies_identity.merchant_memberships AS ms
    WHERE ms.merchant_id=v_merchant AND ms.issuer=p_issuer AND ms.subject=p_subject FOR SHARE;
  IF NOT FOUND OR v_member_status <> 'active' OR p_operation IS NULL OR NOT (
    (p_operation IN ('create_location','create_program') AND v_role IN ('owner','admin')) OR
    (p_operation IN ('grant','stamp','redeem','read_pass') AND v_role IN ('owner','admin','manager','staff'))
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='FORBIDDEN';
  END IF;
  RETURN v_merchant;
END $body$;
REVOKE ALL ON FUNCTION stampies_identity.lock_staff_authority(text,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION stampies_identity.lock_enrollment_merchant(p_merchant uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
DECLARE v_merchant uuid; v_status text;
BEGIN
  SELECT m.id,m.status INTO v_merchant,v_status
    FROM stampies_identity.merchants AS m WHERE m.id=p_merchant FOR SHARE;
  IF NOT FOUND OR v_status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='PROGRAM_UNAVAILABLE';
  END IF;
  RETURN v_merchant;
END $body$;
REVOKE ALL ON FUNCTION stampies_identity.lock_enrollment_merchant(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION stampies_loyalty.lock_program_lifecycle(p_merchant uuid,p_program uuid)
RETURNS SETOF stampies_loyalty.programs LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
  SELECT p.* FROM stampies_loyalty.programs AS p
    WHERE p.merchant_id=p_merchant AND p.id=p_program FOR SHARE;
$body$;
REVOKE ALL ON FUNCTION stampies_loyalty.lock_program_lifecycle(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION stampies_loyalty.lock_location_lifecycle(p_merchant uuid,p_location uuid)
RETURNS TABLE(id uuid,status text) LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
  SELECT l.id,l.status FROM stampies_loyalty.locations AS l
    WHERE l.merchant_id=p_merchant AND l.id=p_location FOR SHARE;
$body$;
REVOKE ALL ON FUNCTION stampies_loyalty.lock_location_lifecycle(uuid,uuid) FROM PUBLIC;
COMMIT;
`;

export const MIGRATIONS = Object.freeze([
  { version: 'auth-001-merchant-identities', path: '../auth/postgres/001-merchant-identities.sql' },
  { version: 'auth-002-users-sessions-invites-billing', path: '../auth/postgres/002-users-sessions-invites-billing.sql' },
  { version: 'loyalty-001-loyalty-ledger', path: '../loyalty/postgres/001-loyalty-ledger.sql' },
  { version: 'loyalty-provision-runtime', path: '../loyalty/postgres/provision-loyalty-runtime.sql' },
  { version: 'loyalty-002-transactional-authority', path: '../loyalty/postgres/002-transactional-authority.sql' },
  { version: 'loyalty-003-program-design-campaigns-audit', path: '../loyalty/postgres/003-program-design-campaigns-audit.sql' },
  { version: 'loyalty-004-program-wifi-expiry-portal', path: '../loyalty/postgres/004-program-wifi-expiry-portal.sql' },
  { version: 'loyalty-005-commercial-loyalty-engine', path: '../loyalty/postgres/005-commercial-loyalty-engine.sql' },
  { version: 'wallet-001-issue-grants', path: '../wallet/postgres/001-issue-grants.sql' },
  { version: 'wallet-002-apple-updates', path: '../wallet/postgres/002-apple-updates.sql' },
  { version: 'wallet-003-apple-wake-retries', path: '../wallet/postgres/003-apple-wake-retries.sql' },
  { version: 'wallet-004-stamp-intake', path: '../wallet/postgres/004-stamp-intake.sql' },
  { version: 'wallet-005-pass-id-length', path: '../wallet/postgres/005-pass-id-length.sql' },
  { version: 'wallet-provision-runtime', path: '../wallet/postgres/provision-runtime-role.sql' },
]);

export async function runMigrations({ pool, migrations = MIGRATIONS, log = () => {} } = {}) {
  if (typeof pool?.query !== 'function') {
    throw new Error('Migration runner requires a PostgreSQL pool.');
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stampies_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    REVOKE ALL ON TABLE stampies_migrations FROM PUBLIC;
  `);

  const existing = await pool.query('SELECT version FROM stampies_migrations');
  const appliedSet = new Set(existing.rows.map((r) => r.version));
  const newlyApplied = [];

  const roleCheck = await pool.query(
    'SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user',
  );
  const isSuperuser = Boolean(roleCheck.rows[0]?.rolsuper);

  for (const item of migrations) {
    if (appliedSet.has(item.version)) continue;
    if (!isSuperuser && (item.version === 'loyalty-provision-runtime' || item.version === 'wallet-provision-runtime')) {
      log(`Skipped ${item.version} (managed non-superuser Postgres role)`);
      await pool.query(
        'INSERT INTO stampies_migrations(version) VALUES($1) ON CONFLICT (version) DO NOTHING',
        [item.version],
      );
      newlyApplied.push(item.version);
      continue;
    }
    if (!isSuperuser && item.version === 'loyalty-002-transactional-authority') {
      await pool.query(MANAGED_TRANSACTIONAL_AUTHORITY_SQL);
      await pool.query(
        'INSERT INTO stampies_migrations(version) VALUES($1) ON CONFLICT (version) DO NOTHING',
        [item.version],
      );
      newlyApplied.push(item.version);
      log(`Applied migration ${item.version} (managed Postgres mode)`);
      continue;
    }
    const sql = readFileSync(new URL(item.path, import.meta.url), 'utf8');
    await pool.query(sql);
    await pool.query(
      'INSERT INTO stampies_migrations(version) VALUES($1) ON CONFLICT (version) DO NOTHING',
      [item.version],
    );
    newlyApplied.push(item.version);
    log(`Applied migration ${item.version}`);
  }

  return Object.freeze({
    applied: newlyApplied,
    total: appliedSet.size + newlyApplied.length,
  });
}

// Provisions a least-privilege NOLOGIN runtime role for the unified platform API
// without granting DDL, table ownership, or PUBLIC privileges.
export async function provisionPlatformRuntimeRole({ pool, roleName = 'stampies_platform_runtime' } = {}) {
  if (typeof pool?.query !== 'function') {
    throw new Error('A PostgreSQL pool is required.');
  }
  if (!/^[a-z_][a-z0-9_]{2,60}$/.test(roleName)) {
    throw new Error('Invalid runtime role name.');
  }
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN
        CREATE ROLE ${roleName} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA stampies_identity, stampies_loyalty, stampies_wallet TO ${roleName};

    GRANT SELECT, INSERT, UPDATE, DELETE ON
      stampies_identity.merchants,
      stampies_identity.merchant_memberships,
      stampies_identity.users,
      stampies_identity.refresh_tokens,
      stampies_identity.password_resets,
      stampies_identity.merchant_profiles,
      stampies_identity.staff_invites,
      stampies_identity.staff_pins,
      stampies_identity.platform_admins,
      stampies_identity.feature_flags
    TO ${roleName};

    GRANT SELECT, INSERT, UPDATE, DELETE ON
      stampies_loyalty.locations,
      stampies_loyalty.programs,
      stampies_loyalty.enrollment_grants,
      stampies_loyalty.memberships,
      stampies_loyalty.events,
      stampies_loyalty.campaigns,
      stampies_loyalty.campaign_deliveries,
      stampies_loyalty.dynamic_counter_codes,
      stampies_loyalty.audit_logs,
      stampies_loyalty.wallet_projection_outbox,
      stampies_loyalty.media_assets
    TO ${roleName};

    GRANT SELECT, INSERT, UPDATE, DELETE ON
      stampies_wallet.issue_grants,
      stampies_wallet.apple_clock,
      stampies_wallet.apple_pass,
      stampies_wallet.apple_registration,
      stampies_wallet.apple_wake,
      stampies_wallet.stamp_ledger
    TO ${roleName};
  `);
}

async function main() {
  const { default: pg } = await import('pg');
  const connectionString = process.env.STAMPIES_DATABASE_MIGRATION_URL || process.env.DATABASE_URL;
  const pool = connectionString
    ? new pg.Pool({ connectionString, ssl: resolvePgSsl(connectionString, process.env) })
    : new pg.Pool({
        host: process.env.STAMPIES_PG_HOST || '127.0.0.1',
        port: Number(process.env.STAMPIES_PG_PORT || 5432),
        database: process.env.STAMPIES_PG_DATABASE || 'stampies',
        user: process.env.STAMPIES_PG_MIGRATION_USER || process.env.STAMPIES_PG_USER || 'postgres',
        password: process.env.STAMPIES_PG_MIGRATION_PASSWORD || process.env.STAMPIES_PG_PASSWORD || '',
        ssl: resolvePgSsl(null, process.env),
      });
  try {
    const result = await runMigrations({ pool, log: (msg) => console.log(msg) });
    if (process.env.STAMPIES_PROVISION_PLATFORM_ROLE === 'true') {
      await provisionPlatformRuntimeRole({ pool });
    }
    console.log(`Migrations complete: ${result.applied.length} applied (${result.total} total).`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('Migration failed:', err.message);
    process.exit(1);
  });
}
