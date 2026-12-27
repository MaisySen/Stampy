// End-to-end integration test for Stampies Milestones M2 + M3 against a real
// disposable PostgreSQL 16 cluster (socket-only, least-privilege runtime role).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { runMigrations, provisionPlatformRuntimeRole } from '../server/api/migrate.mjs';
import { createPlatformServer } from '../server/api/platform-server.mjs';
import { createStripeSignatureHeader } from '../server/api/billing.mjs';
import { createAppleSigner } from '../server/wallet/signing.mjs';
import { accessiblePassColors, generateDefaultPassAssets } from '../server/wallet/pass-assets.mjs';
import { PASS_TYPE_IDENTIFIER } from '../src/lib/pass.ts';

const bins = existsSync('/usr/lib/postgresql')
  ? readdirSync('/usr/lib/postgresql').map((x) => '/usr/lib/postgresql/' + x + '/bin')
  : [];
const pgBin = process.env.PG_BIN || bins.find((x) => existsSync(join(x, 'initdb')));
const pgExec = (name) => (pgBin ? join(pgBin, name) : name);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG')));

function runPg(name, args) {
  const res = spawnSync(pgExec(name), args, { encoding: 'utf8', env: cleanEnv, timeout: 30000 });
  assert.ifError(res.error);
  assert.equal(res.status, 0, `${name} failed:\n${res.stdout}\n${res.stderr}`);
  return res.stdout;
}

function makeTestAppleCertChain(dir, teamId) {
  const openssl = (args) => execFileSync('openssl', args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  writeFileSync(join(dir, 'ca.cnf'), '[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(join(dir, 'leaf.cnf'), '[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n');
  openssl(['genrsa', '-out', 'root.key', '2048']);
  openssl(['req', '-x509', '-new', '-key', 'root.key', '-sha256', '-days', '30', '-subj', '/CN=Stampies Test Root', '-extensions', 'ca', '-config', 'ca.cnf', '-out', 'root.crt']);
  openssl(['genrsa', '-out', 'inter.key', '2048']);
  openssl(['req', '-new', '-key', 'inter.key', '-subj', '/CN=Stampies Test WWDR', '-out', 'inter.csr']);
  openssl(['x509', '-req', '-in', 'inter.csr', '-CA', 'root.crt', '-CAkey', 'root.key', '-CAcreateserial', '-sha256', '-days', '30', '-extensions', 'ca', '-extfile', 'ca.cnf', '-out', 'inter.crt']);
  openssl(['genrsa', '-out', 'pass.key', '2048']);
  openssl(['req', '-new', '-key', 'pass.key', '-subj', `/UID=${PASS_TYPE_IDENTIFIER}/OU=${teamId}/CN=Stampies Pass`, '-out', 'pass.csr']);
  openssl(['x509', '-req', '-in', 'pass.csr', '-CA', 'inter.crt', '-CAkey', 'inter.key', '-CAcreateserial', '-sha256', '-days', '30', '-extensions', 'leaf', '-extfile', 'leaf.cnf', '-out', 'pass.crt']);
  return {
    teamIdentifier: teamId,
    rootPath: join(dir, 'root.crt'),
    intermediatePath: join(dir, 'inter.crt'),
    certificatePath: join(dir, 'pass.crt'),
    privateKeyPath: join(dir, 'pass.key'),
  };
}

function readZipEntries(buf) {
  // Minimal ZIP local-file-header reader for stored entries created by passZip.
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    entries.set(name, buf.subarray(dataStart, dataStart + compSize));
    offset = dataStart + compSize;
  }
  return entries;
}

test('WCAG auto-contrast and pure-Node @1x/@2x/@3x PNG asset generator', () => {
  const light = accessiblePassColors('#F5F3FF');
  assert.equal(light.foregroundHex, '#17171E');
  assert.equal(light.labelHex, '#17171E');
  assert.ok(light.contrast >= 12);

  const dark = accessiblePassColors('#1F2937');
  assert.equal(dark.foregroundHex, '#FFFFFF');
  assert.equal(dark.labelHex, '#FFFFFF');
  assert.ok(dark.contrast >= 12);

  const assets = generateDefaultPassAssets({ brandColor: '#F5F3FF' });
  const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex');
  for (const name of ['icon.png', 'icon@2x.png', 'icon@3x.png', 'logo.png', 'logo@2x.png', 'logo@3x.png', 'strip.png', 'strip@2x.png', 'strip@3x.png']) {
    assert.ok(Buffer.isBuffer(assets[name]), `${name} must be a Buffer`);
    assert.ok(assets[name].length > 40, `${name} must be non-trivial PNG`);
    assert.ok(pngMagic.equals(assets[name].subarray(0, 8)), `${name} must start with PNG magic bytes`);
  }
});

test('Full Stampies M2 + M3 platform E2E against disposable PostgreSQL 16', { timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stampies-platform-pg-'));
  const dataDir = join(dir, 'data');
  const socketDir = join(dir, 'socket');
  const certDir = join(dir, 'certs');
  mkdirSync(socketDir, { mode: 0o700 });
  mkdirSync(certDir, { mode: 0o700 });

  let adminPool;
  let runtimePool;
  let app;
  let started = false;

  try {
    runPg('initdb', ['-D', dataDir, '-U', 'platform_migrator', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    runPg('pg_ctl', ['-D', dataDir, '-l', join(dir, 'pg.log'), '-o', `-h "" -k ${socketDir} -c max_connections=24 -c shared_buffers=16MB`, '-w', 'start']);
    started = true;

    const basePg = { host: socketDir, database: 'postgres', port: 5432, max: 8, connectionTimeoutMillis: 3000, idleTimeoutMillis: 1000 };
    adminPool = new pg.Pool({ ...basePg, user: 'platform_migrator' });

    const mig1 = await runMigrations({ pool: adminPool });
    assert.equal(mig1.applied.length, 12);
    const mig2 = await runMigrations({ pool: adminPool });
    assert.equal(mig2.applied.length, 0);

    await provisionPlatformRuntimeRole({ pool: adminPool });
    await adminPool.query('CREATE ROLE platform_test_runtime LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS');
    await adminPool.query('GRANT stampies_platform_runtime TO platform_test_runtime');

    runtimePool = new pg.Pool({ ...basePg, user: 'platform_test_runtime' });

    const certConfig = makeTestAppleCertChain(certDir, 'TESTTEAM01');
    const walletRootKey = randomBytes(32);
    const wakesSent = [];
    const fakePushSender = {
      async sendWake(pushToken) {
        wakesSent.push(pushToken);
        return 'accepted';
      },
      close() {},
    };

    let currentMs = Date.now();
    const clock = () => currentMs;
    const now = () => new Date(currentMs);
    const origin = 'https://stampies.test';
    const webhookSecret = 'whsec_test_local_secret_1234567890';
    const resetTokens = [];

    app = await createPlatformServer({
      pool: runtimePool,
      origin,
      oidc: { allowEphemeral: true, audience: 'stampies-api' },
      wallet: {
        origin,
        apple: {
          rootKey: walletRootKey,
          push: fakePushSender,
          makeSigner: (appleUpdates) => createAppleSigner({
            ...certConfig,
            autoAssets: true,
            appleUpdates,
          }),
        },
      },
      stripe: {
        secretKey: 'stripe_test_mock_key',
        webhookSecret,
      },
      clock,
      now,
      onPasswordReset: (payload) => { resetTokens.push(payload); },
    });

    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const { port } = app.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    async function api(path, { method = 'GET', token, headers = {}, body, rawBody } = {}) {
      const reqHeaders = { ...headers };
      if (token) reqHeaders.Authorization = `Bearer ${token}`;
      let payload;
      if (rawBody !== undefined) {
        payload = rawBody;
      } else if (body !== undefined) {
        reqHeaders['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await fetch(`${baseUrl}${path}`, { method, headers: reqHeaders, body: payload });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? await res.json()
        : contentType.includes('application/vnd.apple.pkpass')
          ? Buffer.from(await res.arrayBuffer())
          : await res.text();
      return { status: res.status, headers: res.headers, data };
    }

    let ownerToken;
    let ownerRefresh;
    let ownerUser;
    let businessId;
    let locationId;
    let programId;
    let publicCode;
    let customerPassId;
    let customerPassToken;
    let customerMembershipId;
    let appleGrantToken;

    await t.test('1. Health, Readiness, OIDC discovery, and Web Router mount', async () => {
      const h = await api('/health');
      assert.equal(h.status, 200);
      assert.equal(h.data.ok, true);

      const r = await api('/ready');
      assert.equal(r.status, 200);
      assert.equal(r.data.db, 'ok');
      assert.equal(r.data.appleWallet, true);

      const oidc = await api('/.well-known/openid-configuration');
      assert.equal(oidc.status, 200);
      assert.deepEqual(oidc.data.id_token_signing_alg_values_supported, ['RS256']);

      const jwks = await api('/.well-known/jwks.json');
      assert.equal(jwks.status, 200);
      assert.equal(jwks.data.keys.length, 1);
      assert.equal(jwks.data.keys[0].alg, 'RS256');

      const home = await api('/');
      assert.equal(home.status, 200);
      assert.ok(String(home.data).includes('Stampies'));
    });

    await t.test('2. Signup, Login, Refresh rotation, and /me', async () => {
      const signup = await api('/api/v1/auth/signup', {
        method: 'POST',
        body: { name: 'Avery Owner', email: 'avery@cornercafe.au', password: 'StrongPassword123!', acceptedTerms: true },
      });
      assert.equal(signup.status, 201);
      assert.ok(signup.data.accessToken);
      assert.ok(signup.data.refreshToken);
      ownerUser = signup.data.user;

      const login = await api('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'avery@cornercafe.au', password: 'StrongPassword123!' },
      });
      assert.equal(login.status, 200);
      ownerToken = login.data.accessToken;
      ownerRefresh = login.data.refreshToken;

      const rotated = await api('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refreshToken: ownerRefresh },
      });
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.data.refreshToken, ownerRefresh);
      // Replay of old refresh token must fail AND revoke the compromised family
      const replay = await api('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refreshToken: ownerRefresh },
      });
      assert.equal(replay.status, 401);
      // Compromised rotated token is also revoked
      const revokedRotated = await api('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refreshToken: rotated.data.refreshToken },
      });
      assert.equal(revokedRotated.status, 401);

      // Fresh login for subsequent tests
      const login2 = await api('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'avery@cornercafe.au', password: 'StrongPassword123!' },
      });
      assert.equal(login2.status, 200);
      ownerToken = login2.data.accessToken;
      ownerRefresh = login2.data.refreshToken;

      const me = await api('/api/v1/me', { token: ownerToken });
      assert.equal(me.status, 200);
      assert.equal(me.data.user.email, 'avery@cornercafe.au');
      assert.equal(me.data.isPlatformAdmin, false);
    });

    await t.test('3. Onboarding, Program Design, Publish, and Counter QR', async () => {
      const onboard = await api('/api/v1/merchants', {
        method: 'POST',
        token: ownerToken,
        body: {
          name: 'Corner Cafe',
          category: 'cafe',
          abn: '12 345 678 901',
          location: { name: 'Surry Hills', address: '42 Crown St', lat: -33.884, lng: 151.211, timeZone: 'Australia/Sydney' },
          program: { rewardText: 'Free Flat White', target: 4, dailyLimit: 2, cooldownSeconds: 60, brandColor: '#F5F3FF', coverStyle: 'minimal' },
        },
      });
      assert.equal(onboard.status, 201);
      businessId = onboard.data.merchant.businessId;
      locationId = onboard.data.location.id;
      programId = onboard.data.program.id;
      publicCode = onboard.data.program.publicCode;
      assert.equal(onboard.data.program.status, 'draft');

      // Unpublished program must not be publicly enrollable
      const pubDraft = await api(`/api/v1/public/programs/${publicCode}`);
      assert.equal(pubDraft.status, 404);

      const patchProg = await api(`/api/v1/merchants/${businessId}/programs/${programId}`, {
        method: 'PATCH',
        token: ownerToken,
        body: {
          menuUrl: 'https://cornercafe.au/menu',
          feedbackUrl: 'https://cornercafe.au/feedback',
          customLinkLabel: 'Order Ahead',
          customLinkUrl: 'https://cornercafe.au/order',
          geofenceEnabled: true,
        },
      });
      assert.equal(patchProg.status, 200);
      assert.equal(patchProg.data.program.menuUrl, 'https://cornercafe.au/menu');

      const pub = await api(`/api/v1/merchants/${businessId}/programs/${programId}/publish`, {
        method: 'POST',
        token: ownerToken,
      });
      assert.equal(pub.status, 200);
      assert.equal(pub.data.program.status, 'active');
      assert.ok(pub.data.shareUrl.includes(publicCode));

      const qr = await api(`/api/v1/merchants/${businessId}/counter-qr`, {
        method: 'POST',
        token: ownerToken,
        body: { locationId, programId, kind: 'enroll' },
      });
      assert.equal(qr.status, 200);
      assert.ok(qr.data.code);
    });

    await t.test('4. Anonymous enroll, Preferences, .pkpass download (WCAG + @3x + links), and PassKit /v1 register', async () => {
      const pub = await api(`/api/v1/public/programs/${publicCode}`);
      assert.equal(pub.status, 200);
      assert.equal(pub.data.business.name, 'Corner Cafe');

      const enroll = await api(`/api/v1/public/programs/${publicCode}/enroll`, {
        method: 'POST',
        body: { customerName: 'Sam', birthdayMonth: 5, birthdayDay: 14, email: 'sam@example.au', marketingOptIn: true },
      });
      assert.equal(enroll.status, 201);
      customerPassId = enroll.data.passId;
      customerPassToken = enroll.data.passToken;
      customerMembershipId = enroll.data.card.membershipId;
      appleGrantToken = enroll.data.appleGrant.token;

      // Download signed .pkpass using 90s grant token
      const pkpassRes = await api('/wallet/apple', {
        method: 'POST',
        headers: { Authorization: `Bearer ${appleGrantToken}` },
      });
      assert.equal(pkpassRes.status, 200);
      assert.ok(Buffer.isBuffer(pkpassRes.data));
      const entries = readZipEntries(pkpassRes.data);
      assert.ok(entries.has('pass.json'));
      assert.ok(entries.has('manifest.json'));
      assert.ok(entries.has('signature'));
      assert.ok(entries.has('icon.png'));
      assert.ok(entries.has('icon@2x.png'));
      assert.ok(entries.has('icon@3x.png'));
      assert.ok(entries.has('logo@3x.png'));
      assert.ok(entries.has('strip@3x.png'));

      const passJson = JSON.parse(entries.get('pass.json').toString('utf8'));
      // Light background #F5F3FF must auto-select dark ink #17171E -> rgb(23, 23, 30)
      assert.equal(passJson.foregroundColor, 'rgb(23, 23, 30)');
      assert.equal(passJson.labelColor, 'rgb(23, 23, 30)');
      assert.ok(passJson.storeCard.primaryFields[0].changeMessage.includes('%@'));
      const backKeys = new Set(passJson.storeCard.backFields.map((f) => f.key));
      assert.ok(backKeys.has('menu'));
      assert.ok(backKeys.has('feedback'));
      assert.ok(backKeys.has('customLink'));
      assert.ok(backKeys.has('preferences'));

      // Register device via Apple PassKit /v1 protocol using pass authenticationToken
      const deviceId = 'device-lib-000001';
      const regRes = await api(`/v1/devices/${deviceId}/registrations/${PASS_TYPE_IDENTIFIER}/${customerPassId}`, {
        method: 'POST',
        headers: { Authorization: `ApplePass ${passJson.authenticationToken}` },
        body: { pushToken: 'a'.repeat(64) },
      });
      assert.equal(regRes.status, 201);

      // Customer preferences GET / PATCH
      const prefGet = await api(`/api/v1/public/cards/${customerPassToken}/preferences`);
      assert.equal(prefGet.status, 200);
      assert.equal(prefGet.data.marketingOptIn, true);
      const prefPatch = await api(`/api/v1/public/cards/${customerPassToken}/preferences`, {
        method: 'PATCH',
        body: { customerName: 'Sammy', marketingOptIn: true },
      });
      assert.equal(prefPatch.status, 200);
    });

    await t.test('5. Stamp + idempotency replay + cooldown + daily limit + reward redemption + outbox worker', async () => {
      const s1 = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000001' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'QR' },
      });
      assert.equal(s1.status, 200);
      assert.equal(s1.data.transaction.balance, 1);
      assert.equal(s1.data.transaction.duplicate, false);
      assert.equal(s1.data.transaction.walletQueued, true);

      // Idempotency replay
      const s1Replay = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000001' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'QR' },
      });
      assert.equal(s1Replay.status, 200);
      assert.equal(s1Replay.data.transaction.duplicate, true);
      assert.equal(s1Replay.data.transaction.balance, 1);

      // Cooldown enforced (60s)
      const cooldownHit = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000002' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'Staff' },
      });
      assert.equal(cooldownHit.status, 429);
      assert.equal(cooldownHit.data.error.code, 'COOLDOWN');

      // Advance clock 65s -> 2nd stamp succeeds
      currentMs += 65 * 1000;
      const s2 = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000002' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'Staff' },
      });
      assert.equal(s2.status, 200);
      assert.equal(s2.data.transaction.balance, 2);

      // Advance clock 65s -> Daily limit (2) reached!
      currentMs += 65 * 1000;
      const dailyHit = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000003' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'NFC' },
      });
      assert.equal(dailyHit.status, 429);
      assert.equal(dailyHit.data.error.code, 'DAILY_LIMIT');

      // Advance 25 hours -> next local day -> refresh expired 15m JWT -> stamp 2 more to reach target=4
      currentMs += 25 * 60 * 60 * 1000;
      const refreshedAfterDay = await api('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refreshToken: ownerRefresh },
      });
      assert.equal(refreshedAfterDay.status, 200);
      ownerToken = refreshedAfterDay.data.accessToken;
      ownerRefresh = refreshedAfterDay.data.refreshToken;

      const s3 = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'stamp-key-00000003' },
        body: { businessId, membershipId: customerMembershipId, locationId, method: 'NFC', count: 2 },
      });
      assert.equal(s3.status, 200);
      assert.equal(s3.data.transaction.balance, 4);
      assert.equal(s3.data.transaction.rewardAvailable, true);
      assert.equal(s3.data.transaction.state, 'reward-earned');

      // Drain outbox worker -> updates Apple Wallet pass & dispatches APNs wake!
      const outboxRes = await app.outboxWorker.processOnce();
      assert.ok(outboxRes.processed >= 1);
      assert.ok(outboxRes.wakesSent >= 1);
      assert.ok(wakesSent.length >= 1);

      // Redeem reward
      const redeem = await api('/api/v1/loyalty/redemptions', {
        method: 'POST',
        token: ownerToken,
        headers: { 'Idempotency-Key': 'redeem-key-0000001' },
        body: { businessId, membershipId: customerMembershipId, locationId, kind: 'reward' },
      });
      assert.equal(redeem.status, 200);
      assert.equal(redeem.data.transaction.balance, 0);
      assert.equal(redeem.data.transaction.state, 'active');

      // Real SQL analytics
      const analytics = await api(`/api/v1/merchants/${businessId}/analytics?range=30d`, { token: ownerToken });
      assert.equal(analytics.status, 200);
      assert.equal(analytics.data.stampsGiven, 4);
      assert.equal(analytics.data.redemptionCount, 1);
      assert.equal(analytics.data.activePasses, 1);
      assert.equal(analytics.data.split.QR, 1);
      assert.equal(analytics.data.split.Staff, 1);
      assert.equal(analytics.data.split.NFC, 1);
    });

    await t.test('6. Opt-in vs opt-out campaign enforcement + max 1 nudge/day', async () => {
      // Enroll a second customer who explicitly opts OUT
      const optOutEnroll = await api(`/api/v1/public/programs/${publicCode}/enroll`, {
        method: 'POST',
        body: { customerName: 'NoSpam', email: 'nospam@example.au', marketingOptIn: false },
      });
      assert.equal(optOutEnroll.status, 201);

      const camp1 = await api(`/api/v1/merchants/${businessId}/campaigns/winback`, {
        method: 'POST',
        token: ownerToken,
        body: { message: 'We miss you! Grab a coffee today.' },
      });
      assert.equal(camp1.status, 200);
      assert.equal(camp1.data.queued, 1);
      assert.equal(camp1.data.skippedOptOut, 1);
      assert.equal(camp1.data.skippedRateLimit, 0);

      // Sending again on the same day must rate-limit the opted-in customer
      const camp2 = await api(`/api/v1/merchants/${businessId}/campaigns/winback`, {
        method: 'POST',
        token: ownerToken,
        body: { message: 'Second nudge same day.' },
      });
      assert.equal(camp2.status, 200);
      assert.equal(camp2.data.queued, 0);
      assert.equal(camp2.data.skippedOptOut, 1);
      assert.equal(camp2.data.skippedRateLimit, 1);
    });

    await t.test('7. Staff invite, PIN verify + 5-attempt/60s lockout, and revocation 403', async () => {
      const inv = await api(`/api/v1/merchants/${businessId}/team/invites`, {
        method: 'POST',
        token: ownerToken,
        body: { email: 'barista@cornercafe.au', name: 'Jordan Barista', role: 'staff' },
      });
      assert.equal(inv.status, 201);
      const inviteToken = inv.data.inviteToken;

      const accepted = await api(`/api/v1/invites/${inviteToken}/accept`, {
        method: 'POST',
        body: { name: 'Jordan Barista', email: 'barista@cornercafe.au', password: 'BaristaPassword123!', pin: '4829' },
      });
      assert.equal(accepted.status, 200);
      const staffToken = accepted.data.accessToken;
      assert.ok(staffToken);

      // Valid PIN
      const pinOk = await api(`/api/v1/merchants/${businessId}/team/pin-verify`, {
        method: 'POST',
        token: staffToken,
        body: { pin: '4829' },
      });
      assert.equal(pinOk.status, 200);
      assert.equal(pinOk.data.verified, true);
      const staffUserId = pinOk.data.member.id;

      // 4 wrong PINs -> 401, 5th wrong PIN -> 429 PIN_LOCKED
      for (let i = 1; i <= 4; i++) {
        const bad = await api(`/api/v1/merchants/${businessId}/team/pin-verify`, {
          method: 'POST',
          token: staffToken,
          body: { pin: '0000' },
        });
        assert.equal(bad.status, 401);
      }
      const locked = await api(`/api/v1/merchants/${businessId}/team/pin-verify`, {
        method: 'POST',
        token: staffToken,
        body: { pin: '0000' },
      });
      assert.equal(locked.status, 429);
      assert.equal(locked.data.error.code, 'PIN_LOCKED');

      // Even correct PIN is rejected while locked
      const stillLocked = await api(`/api/v1/merchants/${businessId}/team/pin-verify`, {
        method: 'POST',
        token: staffToken,
        body: { pin: '4829' },
      });
      assert.equal(stillLocked.status, 429);

      // Advance 61 seconds -> lockout clears
      currentMs += 61 * 1000;
      const unlocked = await api(`/api/v1/merchants/${businessId}/team/pin-verify`, {
        method: 'POST',
        token: staffToken,
        body: { pin: '4829' },
      });
      assert.equal(unlocked.status, 200);

      // Owner revokes staff -> staff immediately gets 403 on stamp!
      const revoke = await api(`/api/v1/merchants/${businessId}/team/${staffUserId}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      assert.equal(revoke.status, 200);

      const deniedStamp = await api('/api/v1/loyalty/stamps', {
        method: 'POST',
        token: staffToken,
        headers: { 'Idempotency-Key': 'revoked-staff-key-01' },
        body: { businessId, membershipId: customerMembershipId, locationId },
      });
      assert.equal(deniedStamp.status, 403);
    });

    await t.test('8. Stripe billing summary + HMAC webhook verification', async () => {
      const bill = await api(`/api/v1/merchants/${businessId}/billing`, { token: ownerToken });
      assert.equal(bill.status, 200);
      assert.equal(bill.data.plan, 'trial');
      assert.equal(bill.data.monthlyAudExGst, 39);
      assert.equal(bill.data.gstRate, 0.1);
      assert.equal(bill.data.stripeConfigured, true);

      const mDetail = await api(`/api/v1/merchants/${businessId}`, { token: ownerToken });
      const merchantUuid = mDetail.data.merchant.id;

      const eventPayload = JSON.stringify({
        id: 'evt_test_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            client_reference_id: merchantUuid,
            customer: 'cus_test_1',
            subscription: 'sub_test_1',
            metadata: { locations: '3', interval: 'year' },
          },
        },
      });

      // Bad signature -> 400
      const badHook = await api('/api/v1/webhooks/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1234567890,v1=' + '0'.repeat(64) },
        rawBody: eventPayload,
      });
      assert.equal(badHook.status, 400);

      // Valid HMAC-SHA256 signature -> 200 and updates plan to active + quota 3
      const goodSig = createStripeSignatureHeader({
        rawBody: eventPayload,
        webhookSecret,
        timestamp: Math.floor(clock() / 1000),
      });
      const goodHook = await api('/api/v1/webhooks/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': goodSig },
        rawBody: eventPayload,
      });
      assert.equal(goodHook.status, 200);

      const billAfter = await api(`/api/v1/merchants/${businessId}/billing`, { token: ownerToken });
      assert.equal(billAfter.data.plan, 'active');
      assert.equal(billAfter.data.locationQuota, 3);
      assert.equal(billAfter.data.monthlyAudExGst, 89); // 39 + 2 * 25
    });

    await t.test('9. Platform Super-Admin overview, suspend/unsuspend, wallet health, feature flags', async () => {
      // Non-admin gets 403
      const nonAdmin = await api('/api/v1/admin/overview', { token: ownerToken });
      assert.equal(nonAdmin.status, 403);

      // Promote owner to platform admin via privileged DB pool
      await adminPool.query('INSERT INTO stampies_identity.platform_admins (user_id) VALUES ($1)', [ownerUser.id]);

      const overview = await api('/api/v1/admin/overview', { token: ownerToken });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.merchantsTotal, 1);
      assert.equal(overview.data.stampsTotal, 3);

      const suspend = await api(`/api/v1/admin/merchants/${businessId}/suspend`, {
        method: 'POST',
        token: ownerToken,
        body: { reason: 'Compliance review' },
      });
      assert.equal(suspend.status, 200);
      assert.equal(suspend.data.status, 'suspended');

      // Suspended merchant blocked on loyalty operations
      const blockedWhileSuspended = await api(`/api/v1/merchants/${businessId}`, { token: ownerToken });
      assert.equal(blockedWhileSuspended.status, 403);

      const unsuspend = await api(`/api/v1/admin/merchants/${businessId}/unsuspend`, {
        method: 'POST',
        token: ownerToken,
        body: { reason: 'Review passed' },
      });
      assert.equal(unsuspend.status, 200);

      const flagSet = await api('/api/v1/admin/feature-flags/google.wallet.v2', {
        method: 'PATCH',
        token: ownerToken,
        body: { enabled: true, reason: 'Enable rollout' },
      });
      assert.equal(flagSet.status, 200);
      assert.equal(flagSet.data.flag.enabled, true);

      const health = await api('/api/v1/admin/wallet-health', { token: ownerToken });
      assert.equal(health.status, 200);
      assert.ok(health.data.applePasses >= 1);

      const cleanup = await api('/api/v1/admin/wallet/cleanup-dead-wakes', {
        method: 'POST',
        token: ownerToken,
        body: { dryRun: true },
      });
      assert.equal(cleanup.status, 200);
    });

    await t.test('10. Apple Guideline 5.1.1(v) Account Export & Deletion', async () => {
      const exp = await api('/api/v1/account/export', { method: 'POST', token: ownerToken });
      assert.equal(exp.status, 200);
      assert.equal(exp.data.user.email, 'avery@cornercafe.au');

      const del = await api('/api/v1/account', {
        method: 'DELETE',
        token: ownerToken,
        body: { password: 'StrongPassword123!', confirmText: 'DELETE', deleteOwnedBusinesses: true },
      });
      assert.equal(del.status, 200);
      assert.equal(del.data.deleted, true);

      // Deleted user's JWT is immediately rejected
      const afterDel = await api('/api/v1/me', { token: ownerToken });
      assert.equal(afterDel.status, 401);
    });
  } finally {
    if (app) await app.close();
    if (runtimePool) await runtimePool.end();
    if (adminPool) await adminPool.end();
    if (started) runPg('pg_ctl', ['-D', dataDir, '-m', 'immediate', '-w', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  }
});
