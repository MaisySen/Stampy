/**
 * Stampies transactional email (password resets, staff invites).
 * Supports Cloudflare Email Sending REST API (primary, Fintex-owned) and
 * Resend HTTP API (optional fallback). When no provider is configured,
 * the mailer reports `configured: false` and every send resolves to
 * { sent: false } without throwing so password reset stays enumeration-safe.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function parseEmailAddress(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = /^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>$/.exec(raw);
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, '');
    const address = match[2].trim();
    return name ? { address, name } : address;
  }
  return raw;
}

export function createCloudflareEmailMailer({
  accountId = '',
  apiToken = '',
  from = '',
  replyTo = '',
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  const cleanAccount = String(accountId || '').trim();
  const cleanToken = String(apiToken || '').trim();
  const cleanFrom = parseEmailAddress(from);
  const cleanReplyTo = parseEmailAddress(replyTo);
  const configured = Boolean(cleanAccount && cleanToken && cleanFrom && typeof fetchImpl === 'function');

  async function send({ to, subject, text, html, headers }) {
    if (!configured) {
      return { sent: false, reason: 'EMAIL_NOT_CONFIGURED' };
    }
    const payload = {
      from: cleanFrom,
      to: Array.isArray(to) ? to : [to],
      subject,
      text,
    };
    if (html) payload.html = html;
    if (cleanReplyTo) payload.reply_to = cleanReplyTo;
    if (headers && typeof headers === 'object' && Object.keys(headers).length > 0) {
      payload.headers = headers;
    }

    const url = `${CF_API_BASE}/accounts/${encodeURIComponent(cleanAccount)}/email/sending/send`;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body?.success !== true) {
        log(`Cloudflare email send failed with HTTP ${res.status}.`);
        return { sent: false, reason: `HTTP_${res.status}` };
      }
      const delivered = Array.isArray(body?.result?.delivered) ? body.result.delivered.length : 0;
      const queued = Array.isArray(body?.result?.queued) ? body.result.queued.length : 0;
      if (delivered + queued === 0) {
        log('Cloudflare email send returned zero accepted recipients.');
        return { sent: false, reason: 'NO_RECIPIENT_ACCEPTED' };
      }
      return { sent: true, id: body?.result?.message_id ?? null };
    } catch {
      log('Cloudflare email send failed: network error.');
      return { sent: false, reason: 'NETWORK_ERROR' };
    }
  }

  return Object.freeze({ configured, provider: 'cloudflare', send });
}

export function createResendMailer({
  apiKey = '',
  from = '',
  replyTo = '',
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  const configured = Boolean(apiKey && from && typeof fetchImpl === 'function');

  async function send({ to, subject, text, html, headers }) {
    if (!configured) {
      return { sent: false, reason: 'EMAIL_NOT_CONFIGURED' };
    }
    const payload = { from, to: Array.isArray(to) ? to : [to], subject, text };
    if (html) payload.html = html;
    if (replyTo) payload.reply_to = replyTo;
    if (headers && typeof headers === 'object' && Object.keys(headers).length > 0) {
      payload.headers = headers;
    }
    try {
      const res = await fetchImpl(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        log(`Email send failed with HTTP ${res.status}.`);
        return { sent: false, reason: `HTTP_${res.status}` };
      }
      const body = await res.json().catch(() => ({}));
      return { sent: true, id: body?.id ?? null };
    } catch {
      log('Email send failed: network error.');
      return { sent: false, reason: 'NETWORK_ERROR' };
    }
  }

  return Object.freeze({ configured, provider: 'resend', send });
}

export function createTransactionalMailer({
  cloudflareAccountId = '',
  cloudflareToken = '',
  resendApiKey = '',
  from = '',
  replyTo = '',
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  if (cloudflareAccountId && cloudflareToken && from) {
    return createCloudflareEmailMailer({
      accountId: cloudflareAccountId,
      apiToken: cloudflareToken,
      from,
      replyTo,
      fetchImpl,
      log,
    });
  }
  return createResendMailer({
    apiKey: resendApiKey,
    from,
    replyTo,
    fetchImpl,
    log,
  });
}

export function passwordResetEmail({ origin, token, expiresAt }) {
  const link = `${origin}/app/reset-password?token=${encodeURIComponent(token)}`;
  const expires = new Date(expiresAt).toUTCString();
  const subject = 'Reset your Stampies password';
  const text = [
    'Someone asked to reset the password for your Stampies merchant account.',
    '',
    `Reset it here: ${link}`,
    '',
    'Or, in the Stampies app, tap "Forgot password?" and enter this reset token:',
    token,
    '',
    `This link and token expire at ${expires}.`,
    'If you did not ask for this, you can ignore this email. Your password stays the same.',
    '',
    'Stampies by Fintex Australia Pty Ltd',
  ].join('\n');
  const html = `<p>Someone asked to reset the password for your Stampies merchant account.</p>
<p><a href="${escapeHtml(link)}">Reset your password</a></p>
<p>Or, in the Stampies app, tap <strong>Forgot password?</strong> and enter this reset token:</p>
<p style="font-family:monospace;font-size:15px">${escapeHtml(token)}</p>
<p>This link and token expire at ${escapeHtml(expires)}.</p>
<p>If you did not ask for this, you can ignore this email. Your password stays the same.</p>
<p style="color:#57534E">Stampies by Fintex Australia Pty Ltd</p>`;
  return { subject, text, html };
}

export function staffInviteEmail({ businessName, role, inviteUrl, token }) {
  const subject = `You're invited to join ${businessName} on Stampies`;
  const text = [
    `You've been invited to join ${businessName} on Stampies as ${role}.`,
    '',
    `Accept the invite here: ${inviteUrl}`,
    '',
    'Or, in the Stampies app, choose "Staff Invite" and paste this code:',
    token,
    '',
    'Stampies by Fintex Australia Pty Ltd',
  ].join('\n');
  const html = `<p>You've been invited to join <strong>${escapeHtml(businessName)}</strong> on Stampies as ${escapeHtml(role)}.</p>
<p><a href="${escapeHtml(inviteUrl)}">Accept the invite</a></p>
<p>Or, in the Stampies app, choose <strong>Staff Invite</strong> and paste this code:</p>
<p style="font-family:monospace;font-size:15px">${escapeHtml(token)}</p>
<p style="color:#57534E">Stampies by Fintex Australia Pty Ltd</p>`;
  return { subject, text, html };
}

export function campaignEmail({ businessName, customerName, message, cardUrl, unsubscribeUrl }) {
  const greeting = customerName ? `Hi ${customerName},` : 'Hi there,';
  const subject = `A note from ${businessName}`;
  const text = [
    greeting,
    '',
    message,
    '',
    cardUrl ? `View your loyalty card: ${cardUrl}` : '',
    '',
    'You received this message because you opted in to loyalty offers.',
    unsubscribeUrl ? `Unsubscribe with one click (no login needed): ${unsubscribeUrl}` : '',
    '',
    `${businessName} via Stampies (Fintex Australia Pty Ltd, ABN 60 688 406 108)`,
  ].filter(Boolean).join('\n');
  const html = `<p>${escapeHtml(greeting)}</p>
<p>${escapeHtml(message)}</p>
${cardUrl ? `<p><a href="${escapeHtml(cardUrl)}">View your digital loyalty card</a></p>` : ''}
<hr style="border:none;border-top:1px solid #E5E7EB;margin:20px 0"/>
<p style="font-size:12px;color:#57534E">You received this message because you opted in to loyalty offers from ${escapeHtml(businessName)}.${unsubscribeUrl ? ` <a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe in one click</a>.` : ''}</p>
<p style="font-size:12px;color:#78716C">Sent via Stampies by Fintex Australia Pty Ltd (ABN 60 688 406 108)</p>`;
  const headers = unsubscribeUrl
    ? {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      }
    : undefined;
  return { subject, text, html, headers };
}
