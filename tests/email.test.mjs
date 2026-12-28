import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCloudflareEmailMailer,
  createResendMailer,
  createTransactionalMailer,
  parseEmailAddress,
  passwordResetEmail,
  staffInviteEmail,
} from '../server/api/email.mjs';

test('parseEmailAddress extracts name and address for Cloudflare REST payloads', () => {
  assert.deepEqual(parseEmailAddress('Stampies <no-reply@stampies.multies.si>'), {
    name: 'Stampies',
    address: 'no-reply@stampies.multies.si',
  });
  assert.equal(parseEmailAddress('contact@fintex.au'), 'contact@fintex.au');
  assert.equal(parseEmailAddress(''), '');
});

test('Cloudflare mailer posts to account email sending endpoint with parsed from and reply_to', async () => {
  const seen = [];
  const mailer = createCloudflareEmailMailer({
    accountId: 'acc_123',
    apiToken: 'cf_tok_123',
    from: 'Stampies <no-reply@stampies.multies.si>',
    replyTo: 'contact@fintex.au',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            message_id: '<msg_1@stampies.multies.si>',
            delivered: ['owner@example.com'],
            queued: [],
            permanent_bounces: [],
            suppressed_recipients: [],
          },
        }),
      };
    },
  });
  assert.equal(mailer.configured, true);
  assert.equal(mailer.provider, 'cloudflare');
  const res = await mailer.send({ to: 'owner@example.com', subject: 'Hi', text: 'plain', html: '<p>html</p>' });
  assert.deepEqual(res, { sent: true, id: '<msg_1@stampies.multies.si>' });
  assert.equal(seen[0].url, 'https://api.cloudflare.com/client/v4/accounts/acc_123/email/sending/send');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer cf_tok_123');
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body.from, { name: 'Stampies', address: 'no-reply@stampies.multies.si' });
  assert.deepEqual(body.to, ['owner@example.com']);
  assert.equal(body.reply_to, 'contact@fintex.au');
});

test('Cloudflare mailer handles HTTP error, zero accepted recipients, and network error without throwing', async () => {
  const unconfigured = createCloudflareEmailMailer({ accountId: '', apiToken: '', from: '' });
  assert.equal(unconfigured.configured, false);
  assert.deepEqual(await unconfigured.send({ to: 'a@example.com', subject: 's', text: 't' }), {
    sent: false,
    reason: 'EMAIL_NOT_CONFIGURED',
  });

  const failing = createCloudflareEmailMailer({
    accountId: 'acc',
    apiToken: 'tok',
    from: 'no-reply@example.com',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ success: false }) }),
  });
  assert.deepEqual(await failing.send({ to: 'a@example.com', subject: 's', text: 't' }), {
    sent: false,
    reason: 'HTTP_403',
  });

  const bounced = createCloudflareEmailMailer({
    accountId: 'acc',
    apiToken: 'tok',
    from: 'no-reply@example.com',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: { delivered: [], queued: [], permanent_bounces: ['a@example.com'] } }),
    }),
  });
  assert.deepEqual(await bounced.send({ to: 'a@example.com', subject: 's', text: 't' }), {
    sent: false,
    reason: 'NO_RECIPIENT_ACCEPTED',
  });

  const offline = createCloudflareEmailMailer({
    accountId: 'acc',
    apiToken: 'tok',
    from: 'no-reply@example.com',
    fetchImpl: async () => {
      throw new Error('down');
    },
  });
  assert.deepEqual(await offline.send({ to: 'a@example.com', subject: 's', text: 't' }), {
    sent: false,
    reason: 'NETWORK_ERROR',
  });
});

test('createTransactionalMailer prefers Cloudflare when configured and falls back to Resend', () => {
  const cf = createTransactionalMailer({
    cloudflareAccountId: 'acc',
    cloudflareToken: 'tok',
    resendApiKey: 're_key',
    from: 'no-reply@example.com',
  });
  assert.equal(cf.provider, 'cloudflare');
  assert.equal(cf.configured, true);

  const rs = createTransactionalMailer({
    resendApiKey: 're_key',
    from: 'no-reply@example.com',
  });
  assert.equal(rs.provider, 'resend');
  assert.equal(rs.configured, true);
});

test('Resend mailer without a key reports not configured and never calls fetch', async () => {
  let calls = 0;
  const mailer = createResendMailer({ apiKey: '', from: 'Stampies <no-reply@example.com>', fetchImpl: async () => { calls += 1; } });
  assert.equal(mailer.configured, false);
  const res = await mailer.send({ to: 'a@example.com', subject: 's', text: 't' });
  assert.deepEqual(res, { sent: false, reason: 'EMAIL_NOT_CONFIGURED' });
  assert.equal(calls, 0);
});

test('Resend mailer posts to Resend with bearer key, from, reply_to and both bodies', async () => {
  const seen = [];
  const mailer = createResendMailer({
    apiKey: 're_test_key',
    from: 'Stampies <no-reply@example.com>',
    replyTo: 'contact@fintex.au',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ id: 'email_123' }) };
    },
  });
  assert.equal(mailer.configured, true);
  const res = await mailer.send({ to: 'owner@example.com', subject: 'Hi', text: 'plain', html: '<p>html</p>' });
  assert.deepEqual(res, { sent: true, id: 'email_123' });
  assert.equal(seen[0].url, 'https://api.resend.com/emails');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer re_test_key');
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body.to, ['owner@example.com']);
  assert.equal(body.from, 'Stampies <no-reply@example.com>');
  assert.equal(body.reply_to, 'contact@fintex.au');
  assert.equal(body.text, 'plain');
  assert.equal(body.html, '<p>html</p>');
});

test('password reset email links to the web reset page with the token and includes the raw token', () => {
  const msg = passwordResetEmail({ origin: 'https://stampies-api.onrender.com', token: 'abc_DEF-123', expiresAt: '2026-12-28T03:00:00Z' });
  assert.match(msg.text, /https:\/\/stampies-api\.onrender\.com\/app\/reset-password\?token=abc_DEF-123/);
  assert.match(msg.text, /\nabc_DEF-123\n/);
  assert.match(msg.html, /href="https:\/\/stampies-api\.onrender\.com\/app\/reset-password\?token=abc_DEF-123"/);
});

test('staff invite email escapes the business name in HTML', () => {
  const msg = staffInviteEmail({ businessName: '<Cafe & Co>', role: 'staff', inviteUrl: 'https://x.test/app/invite/tok', token: 'tok' });
  assert.match(msg.subject, /<Cafe & Co>/);
  assert.match(msg.html, /&lt;Cafe &amp; Co&gt;/);
  assert.doesNotMatch(msg.html, /<Cafe & Co>/);
  assert.match(msg.text, /https:\/\/x\.test\/app\/invite\/tok/);
});
