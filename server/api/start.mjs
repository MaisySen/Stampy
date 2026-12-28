// Production entrypoint for the unified Stampies API + Web + Wallet server.
// Reads secrets and configuration strictly from environment variables.
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createAppleSigner, createGoogleSigner } from '../wallet/signing.mjs';
import { createGoogleWalletUpdater } from '../wallet/google-updates.mjs';
import { createAppleWalletPushSender } from '../wallet/apple-push.mjs';
import { resolvePgSsl, runMigrations } from './migrate.mjs';
import { createPlatformServer } from './platform-server.mjs';
import { createTransactionalMailer } from './email.mjs';

function normalizePem(value) {
  if (!value || typeof value !== 'string') return '';
  return value.includes('\\n') ? value.replace(/\\n/g, '\n') : value;
}

function materializePemFiles(env) {
  const entries = [
    { pathKey: 'STAMPIES_WALLET_CERT_PATH', pemKey: 'STAMPIES_WALLET_CERT_PEM', file: 'pass-cert.pem' },
    { pathKey: 'STAMPIES_WALLET_KEY_PATH', pemKey: 'STAMPIES_WALLET_KEY_PEM', file: 'pass-key.pem' },
    { pathKey: 'STAMPIES_WALLET_INTERMEDIATE_PATH', pemKey: 'STAMPIES_WALLET_INTERMEDIATE_PEM', file: 'wwdr.pem' },
    { pathKey: 'STAMPIES_WALLET_ROOT_PATH', pemKey: 'STAMPIES_WALLET_ROOT_PEM', file: 'root.pem' },
    { pathKey: 'STAMPIES_GOOGLE_PRIVATE_KEY_PATH', pemKey: 'STAMPIES_GOOGLE_PRIVATE_KEY_PEM', file: 'google-key.pem' },
  ];

  const resolved = {};
  let tempDir = null;

  for (const entry of entries) {
    if (env[entry.pathKey]) {
      resolved[entry.pathKey] = env[entry.pathKey];
      continue;
    }
    const pem = normalizePem(env[entry.pemKey]);
    if (pem.trim()) {
      if (!tempDir) {
        tempDir = mkdtempSync(join(tmpdir(), 'stampies-wallet-'));
      }
      const target = join(tempDir, entry.file);
      writeFileSync(target, pem.endsWith('\n') ? pem : `${pem}\n`, { mode: 0o600 });
      resolved[entry.pathKey] = target;
    }
  }

  return {
    paths: resolved,
    cleanup() {
      if (tempDir) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of temp PEM directory.
        }
        tempDir = null;
      }
    },
  };
}

export function loadPlatformConfig(env = process.env) {
  const port = Number(env.PORT || env.STAMPIES_PORT || 3000);
  const host = env.HOST || env.STAMPIES_HOST || '0.0.0.0';
  const origin = env.STAMPIES_ORIGIN || env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${port}`;
  const isProd = env.NODE_ENV === 'production';

  const db = env.DATABASE_URL
    ? {
        connectionString: env.DATABASE_URL,
        ssl: resolvePgSsl(env.DATABASE_URL, env),
      }
    : {
        host: env.STAMPIES_PG_HOST || '127.0.0.1',
        port: Number(env.STAMPIES_PG_PORT || 5432),
        database: env.STAMPIES_PG_DATABASE || 'stampies',
        user: env.STAMPIES_PG_USER || 'stampies_platform_runtime',
        password: env.STAMPIES_PG_PASSWORD || '',
        ssl: resolvePgSsl(null, env),
      };

  const oidc = {
    issuer: env.STAMPIES_OIDC_ISSUER || `${new URL(origin).origin}/`,
    audience: env.STAMPIES_OIDC_AUDIENCE || 'stampies-api',
    privateKeyPem: normalizePem(env.STAMPIES_OIDC_PRIVATE_KEY_PEM || ''),
    keyId: env.STAMPIES_OIDC_KID || undefined,
    allowEphemeral: !isProd && env.STAMPIES_OIDC_ALLOW_EPHEMERAL !== 'false',
  };

  const pemFiles = materializePemFiles(env);
  const teamId = env.STAMPIES_WALLET_TEAM_ID || env.STAMPIES_APPLE_TEAM_ID || '';
  const certPath = pemFiles.paths.STAMPIES_WALLET_CERT_PATH;
  const keyPath = pemFiles.paths.STAMPIES_WALLET_KEY_PATH;
  const intermediatePath = pemFiles.paths.STAMPIES_WALLET_INTERMEDIATE_PATH;
  const rootPath = pemFiles.paths.STAMPIES_WALLET_ROOT_PATH;

  let apple = null;
  let appleCertSerial = null;
  let appleCertExpiresAt = null;
  const apnsEnabled = env.STAMPIES_WALLET_APNS_ENABLED === 'true';
  if (teamId && certPath && keyPath && intermediatePath && rootPath && env.STAMPIES_WALLET_ROOT_KEY) {
    try {
      const certObj = new X509Certificate(readFileSync(certPath));
      appleCertSerial = certObj.serialNumber || null;
      appleCertExpiresAt = certObj.validTo ? new Date(certObj.validTo).toISOString() : null;
    } catch {
      // Cert validation will surface in createAppleSigner if invalid.
    }
    const rootKey = Buffer.from(env.STAMPIES_WALLET_ROOT_KEY, 'base64url');
    const push = apnsEnabled
      ? createAppleWalletPushSender({
          teamIdentifier: teamId,
          certificatePath: certPath,
          privateKeyPath: keyPath,
          intermediatePath,
          rootPath,
        })
      : undefined;
    apple = {
      rootKey,
      push,
      certSerial: appleCertSerial,
      certExpiresAt: appleCertExpiresAt,
      apnsEnabled,
      makeSigner: (appleUpdates) => createAppleSigner({
        teamIdentifier: teamId,
        certificatePath: certPath,
        privateKeyPath: keyPath,
        intermediatePath,
        rootPath,
        autoAssets: true,
        appleUpdates,
      }),
    };
  }

  let google = null;
  let googleUpdates = null;
  const googleKeyPath = pemFiles.paths.STAMPIES_GOOGLE_PRIVATE_KEY_PATH;
  if (env.STAMPIES_GOOGLE_ISSUER_ID && env.STAMPIES_GOOGLE_CLASS_ID &&
      env.STAMPIES_GOOGLE_CLIENT_EMAIL && googleKeyPath) {
    const googleConfig = {
      issuerId: env.STAMPIES_GOOGLE_ISSUER_ID,
      classId: env.STAMPIES_GOOGLE_CLASS_ID,
      clientEmail: env.STAMPIES_GOOGLE_CLIENT_EMAIL,
      privateKeyPath: googleKeyPath,
      origin: env.STAMPIES_WALLET_ORIGIN || origin,
    };
    google = createGoogleSigner(googleConfig);
    googleUpdates = createGoogleWalletUpdater(googleConfig);
  }

  const stripe = {
    secretKey: env.STAMPIES_STRIPE_SECRET_KEY || '',
    webhookSecret: env.STAMPIES_STRIPE_WEBHOOK_SECRET || '',
  };

  const adminEmails = String(env.STAMPIES_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return Object.freeze({
    port,
    host,
    origin,
    walletOrigin: env.STAMPIES_WALLET_ORIGIN || undefined,
    db,
    oidc,
    wallet: {
      origin: env.STAMPIES_WALLET_ORIGIN || undefined,
      apple: apple || undefined,
      google: google || undefined,
      googleUpdates: googleUpdates || undefined,
    },
    stripe,
    adminEmails,
    email: {
      cloudflareAccountId: env.STAMPIES_CF_ACCOUNT_ID || '',
      cloudflareToken: env.STAMPIES_CF_EMAIL_TOKEN || '',
      resendApiKey: env.STAMPIES_RESEND_API_KEY || '',
      from: env.STAMPIES_EMAIL_FROM || '',
      replyTo: env.STAMPIES_EMAIL_REPLY_TO || 'contact@fintex.au',
    },
    autoMigrate: env.STAMPIES_AUTO_MIGRATE === 'true',
    outboxIntervalMs: Number(env.STAMPIES_WALLET_OUTBOX_INTERVAL_MS || 5000),
    cleanup: pemFiles.cleanup,
  });
}

async function main() {
  const config = loadPlatformConfig(process.env);
  const pool = new pg.Pool({
    ...config.db,
    max: 16,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  });
  pool.on('error', () => {
    console.error('Unexpected Postgres pool error.');
  });

  if (config.autoMigrate) {
    const mig = await runMigrations({ pool, log: (msg) => console.log(msg) });
    console.log(`Auto-migrate complete: ${mig.applied.length} applied (${mig.total} total).`);
  }

  const app = await createPlatformServer({
    pool,
    origin: config.origin,
    oidc: config.oidc,
    wallet: config.wallet,
    stripe: config.stripe,
    adminEmails: config.adminEmails,
    mailer: createTransactionalMailer({ ...config.email, log: (msg) => console.log(msg) }),
    log: (msg) => console.log(msg),
  });

  app.outboxWorker.start(config.outboxIntervalMs);
  await new Promise((done) => app.server.listen(config.port, config.host, done));
  console.log(`Stampies platform server listening on ${config.host}:${config.port} (${config.origin})`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await pool.end();
    config.cleanup();
    console.log('Stampies platform server stopped.');
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('exit', () => { config.cleanup(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('Stampies platform server failed to start:', err.message);
    process.exit(1);
  });
}
