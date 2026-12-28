import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generateDefaultPassAssets, STAMP_ICONS } from '../server/wallet/pass-assets.mjs';
import { googleLoyaltyObject } from '../server/wallet/signing.mjs';
import { campaignEmail } from '../server/api/email.mjs';
import { createWalletOutboxWorker } from '../server/wallet/outbox-worker.mjs';

test('generateDefaultPassAssets renders all 10 stamp icons, rewards badge, and custom logo', () => {
  assert.equal(STAMP_ICONS.length, 10);
  // Use a real >64-byte PNG buffer as a custom merchant logo.
  const baseAssets = generateDefaultPassAssets({ brandColor: '#222222', stamps: 1, target: 6 });
  const customLogo = baseAssets['icon.png'];
  assert.ok(customLogo.length > 64);

  for (const icon of STAMP_ICONS) {
    const assets = generateDefaultPassAssets({
      brandColor: '#154734',
      stamps: 3,
      target: 8,
      stampIcon: icon,
      rewardsAvailable: 2,
      customLogoPng: customLogo,
    });
    assert.ok(Buffer.isBuffer(assets['strip.png']) && assets['strip.png'].length > 100, `strip.png for ${icon}`);
    assert.ok(Buffer.isBuffer(assets['strip@2x.png']) && assets['strip@2x.png'].length > 100);
    assert.ok(Buffer.isBuffer(assets['strip@3x.png']) && assets['strip@3x.png'].length > 100);
    assert.deepEqual(assets['logo.png'], customLogo, 'custom logo should be preserved in pkpass assets');
  }
});

test('googleLoyaltyObject uses /card/:cardToken and includes secondaryLoyaltyPoints when banked rewards exist', () => {
  const obj = googleLoyaltyObject(
    {
      issuerId: '3388000000000000001',
      classId: '3388000000000000001.stampies_test',
      origin: 'https://stampies.fintex.au',
    },
    {
      passId: 'stp_test_123',
      program: {
        businessName: 'Brew House',
        reward: 'Free Flat White',
        target: 8,
        brandColor: '#154734',
        cover: 'classic',
        barcodeValue: 'stp_test_123',
      },
      stamps: 2,
      timeZone: 'Australia/Sydney',
      rewardsAvailable: 2,
      cardToken: 'tok_real_card_abc',
      memberCode: 'A7K9P2',
    },
  );
  assert.equal(obj.linksModuleData.uris[0].uri, 'https://stampies.fintex.au/card/tok_real_card_abc');
  assert.ok(obj.secondaryLoyaltyPoints);
  assert.equal(obj.secondaryLoyaltyPoints.balance.int, 2);
});

test('campaignEmail includes Spam Act 2003 1-click List-Unsubscribe headers and footer link', () => {
  const email = campaignEmail({
    businessName: 'Sunrise Roasters',
    customerName: 'Sam',
    message: 'Double stamps all Tuesday morning!',
    cardUrl: 'https://stampies.fintex.au/card/tok123',
    unsubscribeUrl: 'https://stampies.fintex.au/u/unsub_token_123456',
  });
  assert.equal(email.headers['List-Unsubscribe'], '<https://stampies.fintex.au/u/unsub_token_123456>');
  assert.equal(email.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(email.html, /unsubscribe/i);
  assert.match(email.html, /Double stamps all Tuesday morning!/);
  assert.match(email.text, /unsub_token_123456/);
});

test('outbox-worker dispatches queued email campaign deliveries and marks them sent', async () => {
  const updates = [];
  const sentEmails = [];
  let emailBatchServed = false;
  const queryImpl = async (sql, params) => {
    if (sql.includes('FROM stampies_loyalty.wallet_projection_outbox')) {
      return { rows: [] };
    }
    if (sql.includes('FROM stampies_loyalty.campaign_deliveries')) {
      if (emailBatchServed) return { rows: [] };
      emailBatchServed = true;
      return {
        rows: [{
          id: 'deliv-1',
          campaign_id: 'camp-1',
          membership_id: 'mem-1',
          message: 'We miss you! Come in for a free upgrade.',
          email: 'customer@example.com',
          customer_name: 'Jordan',
          card_token: 'tok_jordan_123',
          marketing_opt_in: true,
          business_name: 'Laneway Coffee',
        }],
      };
    }
    updates.push({ sql, params });
    return { rows: [] };
  };
  const fakePool = {
    query: queryImpl,
    async connect() {
      return { query: queryImpl, release() {} };
    },
  };
  const fakeMailer = {
    configured: true,
    async send(payload) {
      sentEmails.push(payload);
      return { sent: true, id: 'cf-msg-999' };
    },
  };

  const worker = createWalletOutboxWorker({
    pool: fakePool,
    wallet: {},
    mailer: fakeMailer,
    origin: 'https://stampies.fintex.au',
    loadPassRecordByPassId: async () => null,
  });

  const stats = await worker.processOnce();
  assert.equal(stats.emailsSent, 1);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'customer@example.com');
  assert.ok(sentEmails[0].headers['List-Unsubscribe'].includes('https://stampies.fintex.au/u/'));
  assert.ok(updates.some((u) => u.sql.includes('unsubscribe_token_hash')));
  assert.ok(updates.some((u) => u.sql.includes("status = 'sent'") && u.params[1] === 'cf-msg-999'));
});

test('migration 005 and render.yaml contain required commercial loyalty schema and env vars', () => {
  const sql = readFileSync(new URL('../server/loyalty/postgres/005-commercial-loyalty-engine.sql', import.meta.url), 'utf8');
  assert.match(sql, /stamp_icon/);
  assert.match(sql, /rewards_available/);
  assert.match(sql, /member_code/);
  assert.match(sql, /media_assets/);
  assert.match(sql, /unsubscribe_token_hash/);

  const renderYaml = readFileSync(new URL('../render.yaml', import.meta.url), 'utf8');
  assert.match(renderYaml, /DATABASE_URL/);
  assert.match(renderYaml, /STAMPIES_WALLET_APNS_ENABLED/);
  assert.match(renderYaml, /STAMPIES_CF_EMAIL_TOKEN/);
});
