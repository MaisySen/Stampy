// Stampies AU billing pricing and Stripe webhook/API helpers.
// Pricing: A$39 ex GST first location + A$25 ex GST each additional location.
// Annual billing: 20% discount. AU GST: 10%.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const BASE_LOCATION_AUD_EX_GST = 39;
export const EXTRA_LOCATION_AUD_EX_GST = 25;
export const ANNUAL_DISCOUNT_RATE = 0.2;
export const AU_GST_RATE = 0.1;

export function calculateSubscriptionPricing({ locations = 1, interval = 'month' } = {}) {
  const safeLocations = Math.max(1, Math.min(500, Math.floor(Number(locations) || 1)));
  const monthlyAudExGst = BASE_LOCATION_AUD_EX_GST + (safeLocations - 1) * EXTRA_LOCATION_AUD_EX_GST;
  const monthlyAudIncGst = Number((monthlyAudExGst * (1 + AU_GST_RATE)).toFixed(2));
  const annualAudExGst = Number((monthlyAudExGst * 12 * (1 - ANNUAL_DISCOUNT_RATE)).toFixed(2));
  const annualAudIncGst = Number((annualAudExGst * (1 + AU_GST_RATE)).toFixed(2));
  const isAnnual = interval === 'year';
  const totalAudExGst = isAnnual ? annualAudExGst : monthlyAudExGst;
  const totalAudIncGst = isAnnual ? annualAudIncGst : monthlyAudIncGst;
  return Object.freeze({
    locations: safeLocations,
    interval: isAnnual ? 'year' : 'month',
    monthlyAudExGst,
    monthlyAudIncGst,
    annualAudExGst,
    annualAudIncGst,
    gstRate: AU_GST_RATE,
    totalAudExGst,
    totalAudIncGst,
    totalCentsIncGst: Math.round(totalAudIncGst * 100),
  });
}

// Verifies Stripe-Signature header ("t=<unix>,v1=<hex>") using HMAC-SHA256.
export function verifyStripeWebhookSignature({
  rawBody,
  signatureHeader,
  webhookSecret,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
} = {}) {
  if (typeof rawBody !== 'string' || typeof signatureHeader !== 'string' ||
      typeof webhookSecret !== 'string' || !webhookSecret) {
    return false;
  }
  const parts = signatureHeader.split(',').map((p) => p.trim());
  let timestamp = null;
  const signatures = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    if (key === 't' && /^[0-9]{9,12}$/.test(val)) {
      timestamp = Number(val);
    } else if (key === 'v1' && /^[a-f0-9]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const expected = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  return signatures.some((sig) => {
    const actualBuf = Buffer.from(sig, 'hex');
    return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
  });
}

export function createStripeSignatureHeader({ rawBody, webhookSecret, timestamp = Math.floor(Date.now() / 1000) }) {
  const sig = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

export async function createStripeCheckoutSession({
  secretKey,
  origin,
  businessId,
  merchantId,
  customerEmail,
  stripeCustomerId,
  interval = 'month',
  locations = 1,
  fetchImpl = globalThis.fetch,
}) {
  const pricing = calculateSubscriptionPricing({ locations, interval });
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  params.set('success_url', `${origin}/app/billing?status=success&businessId=${encodeURIComponent(businessId)}`);
  params.set('cancel_url', `${origin}/app/billing?status=cancelled&businessId=${encodeURIComponent(businessId)}`);
  params.set('client_reference_id', merchantId);
  params.set('metadata[merchantId]', merchantId);
  params.set('metadata[businessId]', businessId);
  params.set('metadata[locations]', String(pricing.locations));
  params.set('metadata[interval]', pricing.interval);
  if (stripeCustomerId) {
    params.set('customer', stripeCustomerId);
  } else if (customerEmail) {
    params.set('customer_email', customerEmail);
  }
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'aud');
  params.set('line_items[0][price_data][unit_amount]', String(pricing.totalCentsIncGst));
  params.set('line_items[0][price_data][recurring][interval]', pricing.interval);
  params.set(
    'line_items[0][price_data][product_data][name]',
    `Stampies Plan (${pricing.locations} location${pricing.locations === 1 ? '' : 's'}, inc GST)`,
  );

  const response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data?.url !== 'string') {
    throw new Error('Stripe checkout session creation failed.');
  }
  return { checkoutUrl: data.url, sessionId: data.id };
}

export async function createStripePortalSession({
  secretKey,
  origin,
  businessId,
  stripeCustomerId,
  fetchImpl = globalThis.fetch,
}) {
  const params = new URLSearchParams();
  params.set('customer', stripeCustomerId);
  params.set('return_url', `${origin}/app/billing?businessId=${encodeURIComponent(businessId)}`);

  const response = await fetchImpl('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data?.url !== 'string') {
    throw new Error('Stripe billing portal session creation failed.');
  }
  return { portalUrl: data.url };
}
