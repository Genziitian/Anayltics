import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Site } from '../src/server/env';
import { providerById } from '../src/server/providers';

const site = { id: 's1', domain: 'shop.in', currency: 'INR', timezone: 'Asia/Kolkata' } as Site;
const hdr = (m: Record<string, string>) => (n: string) => m[n.toLowerCase()];
const url = new URL('https://x/api/webhooks/p/s1');
const p = (id: string) => providerById.get(id)!;

describe('Stripe', () => {
  const secret = 'whsec_test123456';
  const sign = (body: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  it('checks the signature and its age', () => {
    const body = '{"type":"x"}';
    expect(p('stripe').verify({ secret }, hdr({ 'stripe-signature': sign(body) }), body, url)).toBe(true);
    expect(p('stripe').verify({ secret }, hdr({ 'stripe-signature': sign(body) }), body + ' ', url)).toBe(false);
    expect(p('stripe').verify({ secret }, hdr({ 'stripe-signature': sign(body, 1_700_000_000) }), body, url)).toBe(false);
  });
  it('a subscription checkout and its first invoice are one payment', () => {
    const checkout = p('stripe').parse(site, { type: 'checkout.session.completed', created: 1_790_000_000, data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 99900, currency: 'inr', invoice: 'in_1', subscription: 'sub_1', client_reference_id: 'vid-1', customer_details: { email: 'A@B.in' } } } }, hdr({}));
    const invoice = p('stripe').parse(site, { type: 'invoice.paid', created: 1_790_000_000, data: { object: { id: 'in_1', amount_paid: 99900, currency: 'inr', billing_reason: 'subscription_create' } } }, hdr({}));
    expect(checkout.payment).toMatchObject({ id: 'in_1', amount: 99900, currency: 'INR', visitorId: 'vid-1', email: 'a@b.in', subscriptionId: 'sub_1' });
    expect(invoice.payment?.id).toBe('in_1');
    expect(invoice.payment?.renewal).toBe(false);
  });
});

describe('Lemon Squeezy, Paddle, Shopify, WooCommerce, Cashfree', () => {
  it('Lemon Squeezy: hex HMAC; renewal invoices, not the first one', () => {
    const body = '{"a":1}';
    expect(p('lemonsqueezy').verify({ secret: 'lssecret1' }, hdr({ 'x-signature': createHmac('sha256', 'lssecret1').update(body).digest('hex') }), body, url)).toBe(true);
    const first = p('lemonsqueezy').parse(site, { meta: { event_name: 'subscription_payment_success' }, data: { id: '9', attributes: { billing_reason: 'initial', total: 500 } } }, hdr({}));
    expect(first.ignored).toBeTruthy();
    const order = p('lemonsqueezy').parse(site, { meta: { event_name: 'order_created', custom_data: { gi_visitor_id: 'v1' } }, data: { id: '7', attributes: { status: 'paid', total: 1999, currency: 'USD', user_email: 'x@y.com' } } }, hdr({}));
    expect(order.payment).toMatchObject({ id: 'ls_order_7', amount: 1999, currency: 'USD', visitorId: 'v1' });
  });
  it('Paddle: ts;h1 signature', () => {
    const body = '{"b":2}';
    const ts = Math.floor(Date.now() / 1000);
    const h1 = createHmac('sha256', 'pdl_secret').update(`${ts}:${body}`).digest('hex');
    expect(p('paddle').verify({ secret: 'pdl_secret' }, hdr({ 'paddle-signature': `ts=${ts};h1=${h1}` }), body, url)).toBe(true);
  });
  it('Shopify: base64 HMAC, total in major units, visitor from cart attributes', () => {
    const body = '{}';
    expect(p('shopify').verify({ secret: 'shpss_1' }, hdr({ 'x-shopify-hmac-sha256': createHmac('sha256', 'shpss_1').update(body).digest('base64') }), body, url)).toBe(true);
    const r = p('shopify').parse(site, { id: 55, total_price: '1499.50', currency: 'INR', email: 'q@r.in', note_attributes: [{ name: 'gi_visitor_id', value: 'v9' }] }, hdr({ 'x-shopify-topic': 'orders/paid' }));
    expect(r.payment).toMatchObject({ id: 'shopify_55', amount: 149950, visitorId: 'v9' });
  });
  it('WooCommerce: only paid orders count', () => {
    expect(p('woocommerce').parse(site, { id: 3, status: 'pending', total: '10' }, hdr({})).ignored).toBeTruthy();
    expect(p('woocommerce').parse(site, { id: 3, status: 'processing', total: '10.00', currency: 'INR', date_paid_gmt: '2026-12-01T10:00:00' }, hdr({})).payment?.amount).toBe(1000);
  });
  it('Cashfree: base64 HMAC of timestamp + body, rupees to paise', () => {
    const body = '{"c":3}';
    const ts = '1700000000';
    expect(p('cashfree').verify({ secret: 'cfsk_1' }, hdr({ 'x-webhook-timestamp': ts, 'x-webhook-signature': createHmac('sha256', 'cfsk_1').update(ts + body).digest('base64') }), body, url)).toBe(true);
    const r = p('cashfree').parse(site, { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'o1', order_tags: { gi_visitor_id: 'v2' } }, payment: { cf_payment_id: 42, payment_status: 'SUCCESS', payment_amount: 499, payment_currency: 'INR' } } }, hdr({}));
    expect(r.payment).toMatchObject({ id: 'cf_42', amount: 49900, visitorId: 'v2' });
  });
});

describe('PayU, PhonePe, Gumroad, RevenueCat', () => {
  it('PayU: reverse SHA-512 hash', () => {
    const f = { key: 'mk', txnid: 't1', amount: '100.00', productinfo: 'p', firstname: 'A', email: 'a@b.in', udf1: 'v3', status: 'success', mihpayid: '999' };
    const hash = createHash('sha512').update(['salt1', f.status, '', '', '', '', '', '', '', '', '', f.udf1, f.email, f.firstname, f.productinfo, f.amount, f.txnid, f.key].join('|')).digest('hex');
    const raw = new URLSearchParams({ ...f, hash }).toString();
    expect(p('payu').verify({ secret: 'salt1', extra: { key: 'mk' } }, hdr({}), raw, url)).toBe(true);
    expect(p('payu').verify({ secret: 'salt2', extra: { key: 'mk' } }, hdr({}), raw, url)).toBe(false);
    expect(p('payu').parse(site, { ...f, hash }, hdr({})).payment).toMatchObject({ id: 'payu_999', amount: 10000, visitorId: 'v3' });
  });
  it('PhonePe: SHA256(username:password)', () => {
    const auth = createHash('sha256').update('user1:pass1234').digest('hex');
    expect(p('phonepe').verify({ secret: 'pass1234', extra: { username: 'user1' } }, hdr({ authorization: `SHA256 ${auth}` }), '{}', url)).toBe(true);
    expect(p('phonepe').verify({ secret: 'wrongpass', extra: { username: 'user1' } }, hdr({ authorization: `SHA256 ${auth}` }), '{}', url)).toBe(false);
  });
  it('Gumroad: token in the URL; the visitor comes back in url_params', () => {
    expect(p('gumroad').verify({ secret: 'tok12345' }, hdr({}), '', new URL('https://x/?token=tok12345'))).toBe(true);
    expect(p('gumroad').verify({ secret: 'tok12345' }, hdr({}), '', new URL('https://x/?token=nope'))).toBe(false);
    const r = p('gumroad').parse(site, { sale_id: 'S1', price: '500', currency: 'usd', 'url_params[gi_visitor_id]': 'v4', email: 'g@h.com' }, hdr({}));
    expect(r.payment).toMatchObject({ id: 'gumroad_S1', amount: 500, currency: 'USD', visitorId: 'v4' });
  });
  it('RevenueCat: purchases count, sandbox and refunds handled', () => {
    expect(p('revenuecat').verify({ secret: 'rc_token_1' }, hdr({ authorization: 'Bearer rc_token_1' }), '{}', url)).toBe(true);
    const buy = p('revenuecat').parse(site, { event: { type: 'INITIAL_PURCHASE', id: 'e1', transaction_id: 'GPA.1', price_in_purchased_currency: 299, currency: 'INR', app_user_id: 'u1', store: 'PLAY_STORE', subscriber_attributes: { gi_visitor_id: { value: 'v5' } } } }, hdr({}));
    expect(buy.payment).toMatchObject({ id: 'rc_GPA.1', amount: 29900, visitorId: 'v5', customerId: 'u1' });
    expect(p('revenuecat').parse(site, { event: { type: 'INITIAL_PURCHASE', environment: 'SANDBOX' } }, hdr({})).ignored).toBe('sandbox');
    expect(p('revenuecat').parse(site, { event: { type: 'CANCELLATION', id: 'e2', transaction_id: 'GPA.1', price_in_purchased_currency: -299, currency: 'INR' } }, hdr({})).refund).toMatchObject({ paymentId: 'rc_GPA.1', amount: 29900 });
  });
});
