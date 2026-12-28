/**
 * Stampies transactional email (password resets, staff invites).
 * Sends through the Resend HTTP API with a Stampies-owned API key.
 * When no key is configured the mailer reports `configured: false`
 * and every send resolves to { sent: false } without throwing, so the
 * API can still answer requests (password reset stays enumeration-safe).
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createResendMailer({
  apiKey = '',
  from = '',
  replyTo = '',
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  const configured = Boolean(apiKey && from && typeof fetchImpl === 'function');

  async function send({ to, subject, text, html }) {
    if (!configured) {
      return { sent: false, reason: 'EMAIL_NOT_CONFIGURED' };
    }
    const payload = { from, to: Array.isArray(to) ? to : [to], subject, text };
    if (html) payload.html = html;
    if (replyTo) payload.reply_to = replyTo;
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

  return Object.freeze({ configured, send });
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
