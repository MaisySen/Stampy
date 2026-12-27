// Production entrypoint for the unified Stampies API + Web + Wallet server.
// Reads secrets and configuration strictly from environment variables.
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createAppleSigner, createGoogleSigner } from '../wallet/signing.mjs';
import { createAppleWalletPushSender } from '../wallet/apple-push.mjs';
import { createPlatformServer } from './platform-server.mjs';

export function loadPlatformConfig(env = process.env) {
  const port = Number(env.PORT || env.STAMPIES_PORT || 3000);
  const host = env.HOST || env.STAMPIES_HOST || '0.0.0.0';
  const origin = env.STAMPIES_ORIGIN || `http://127.0.0.1:${port}`;
  const isProd = env.NODE_ENV === 'production';

  const db = env.DATABASE_URL
    ? {
        connectionString: env.DATABASE_URL,
        ssl: env.STAMPIES_PG_SSL === 'false' ? false : { rejectUnauthorized: true },
      }
    : {
        host: env.STAMPIES_PG_HOST || '127.0.0.1',
        port: Number(env.STAMPIES_PG_PORT || 5432),
        database: env.STAMPIES_PG_DATABASE || 'stampies',
        user: env.STAMPIES_PG_USER || 'stampies_platform_runtime',
        password: env.STAMPIES_PG_PASSWORD || '',
        ssl: env.STAMPIES_PG_SSL === 'true' ? { rejectUnauthorized: true } : false,
      };

  const oidc = {
    issuer: env.STAMPIES_OIDC_ISSUER || `${new URL(origin).origin}/`,
    audience: env.STAMPIES_OIDC_AUDIENCE || 'stampies-api',
    privateKeyPem: env.STAMPIES_OIDC_PRIVATE_KEY_PEM || '',
    keyId: env.STAMPIES_OIDC_KID || undefined,
    allowEphemeral: !isProd && env.STAMPIES_OIDC_ALLOW_EPHEMERAL !== 'false',
  };

  let apple = null;
  if (env.STAMPIES_WALLET_TEAM_ID && env.STAMPIES_WALLET_CERT_PATH &&
      env.STAMPIES_WALLET_KEY_PATH && env.STAMPIES_WALLET_INTERMEDIATE_PATH &&
      env.STAMPIES_WALLET_ROOT_PATH && env.STAMPIES_WALLET_ROOT_KEY) {
    const rootKey = Buffer.from(env.STAMPIES_WALLET_ROOT_KEY, 'base64url');
    const push = env.STAMPIES_WALLET_APNS_ENABLED === 'true'
      ? createAppleWalletPushSender({
          teamIdentifier: env.STAMPIES_WALLET_TEAM_ID,
          certificatePath: env.STAMPIES_WALLET_CERT_PATH,
          privateKeyPath: env.STAMPIES_WALLET_KEY_PATH,
          intermediatePath: env.STAMPIES_WALLET_INTERMEDIATE_PATH,
          rootPath: env.STAMPIES_WALLET_ROOT_PATH,
        })
      : undefined;
    apple = {
      rootKey,
      push,
      makeSigner: (appleUpdates) => createAppleSigner({
        teamIdentifier: env.STAMPIES_WALLET_TEAM_ID,
        certificatePath: env.STAMPIES_WALLET_CERT_PATH,
        privateKeyPath: env.STAMPIES_WALLET_KEY_PATH,
        intermediatePath: env.STAMPIES_WALLET_INTERMEDIATE_PATH,
        rootPath: env.STAMPIES_WALLET_ROOT_PATH,
        autoAssets: true,
        appleUpdates,
      }),
    };
  }

  let google = null;
  if (env.STAMPIES_GOOGLE_ISSUER_ID && env.STAMPIES_GOOGLE_CLASS_ID &&
      env.STAMPIES_GOOGLE_CLIENT_EMAIL && env.STAMPIES_GOOGLE_PRIVATE_KEY_PATH) {
    google = createGoogleSigner({
      issuerId: env.STAMPIES_GOOGLE_ISSUER_ID,
      classId: env.STAMPIES_GOOGLE_CLASS_ID,
      clientEmail: env.STAMPIES_GOOGLE_CLIENT_EMAIL,
      privateKeyPath: env.STAMPIES_GOOGLE_PRIVATE_KEY_PATH,
      origin: env.STAMPIES_WALLET_ORIGIN || origin,
    });
  }

  const stripe = {
    secretKey: env.STAMPIES_STRIPE_SECRET_KEY || '',
    webhookSecret: env.STAMPIES_STRIPE_WEBHOOK_SECRET || '',
  };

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
    },
    stripe,
    outboxIntervalMs: Number(env.STAMPIES_WALLET_OUTBOX_INTERVAL_MS || 5000),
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

  const app = await createPlatformServer({
    pool,
    origin: config.origin,
    oidc: config.oidc,
    wallet: config.wallet,
    stripe: config.stripe,
    log: (msg) => console.log(msg),
  });

  app.outboxWorker.start(config.outboxIntervalMs);
  await new Promise((resolve) => app.server.listen(config.port, config.host, resolve));
  console.log(`Stampies platform server listening on ${config.host}:${config.port} (${config.origin})`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await pool.end();
    console.log('Stampies platform server stopped.');
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Stampies platform server failed to start:', err.message);
    process.exit(1);
  });
}
