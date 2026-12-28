import test from 'node:test';
import assert from 'node:assert/strict';
import { createResendMailer, passwordResetEmail, staffInviteEmail } from '../server/api/email.mjs';

test('mailer without a key reports not configured and never calls fetch', async () => {
  let calls = 0;
  const mailer = createResendMailer({ apiKey: '', from: 'Stampies <no-reply@example.com>', fetchImpl: async () => { calls += 1; } });
  assert.equal(mailer.configured, false);
  const res = await mailer.send({ to: 'a@example.com', subject: 's', text: 't' });
  assert.deepEqual(res, { sent: false, reason: 'EMAIL_NOT_CONFIGURED' });
  assert.equal(calls, 0);
});

test('mailer posts to Resend with bearer key, from, reply_to and both bodies', async () => {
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

test('mailer returns sent=false on HTTP error and network error without throwing', async () => {
  const failing = createResendMailer({ apiKey: 'k', from: 'f@example.com', fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({}) }) });
  assert.deepEqual(await failing.send({ to: 'a@example.com', subject: 's', text: 't' }), { sent: false, reason: 'HTTP_422' });
  const offline = createResendMailer({ apiKey: 'k', from: 'f@example.com', fetchImpl: async () => { throw new Error('down'); } });
  assert.deepEqual(await offline.send({ to: 'a@example.com', subject: 's', text: 't' }), { sent: false, reason: 'NETWORK_ERROR' });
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
