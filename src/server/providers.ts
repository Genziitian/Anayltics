/**
 * Payment providers beyond Razorpay and Dodo: each one is a webhook signature check plus a parser that turns the
 * provider's event into a payment or refund. Webhooks arrive at POST /api/webhooks/<provider>/<siteId>.
 *
 * Storage is idempotent by payment id, so overlapping events (a checkout and its first invoice) count once.
 * Visitors are linked through metadata the tracker adds at checkout (gi_visitor_id), else by email / customer.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Site } from './env';
import { verifyStandardWebhook } from './lib/crypto';
import type { PaymentInput } from './payments';
import { currencyDecimals, str } from './payments';

export interface RefundInput {
  id: string;
  paymentId: string;
  provider: string;
  ts: number;
  amount: number;
  currency: string | null;
}

export type Parsed = { payment?: PaymentInput; refund?: RefundInput; ignored?: string };

export interface ProviderConfig {
  secret: string;
  /** Provider-specific extras, e.g. PayU's merchant key. */
  extra?: Record<string, string>;
}

export interface Provider {
  id: string;
  label: string;
  /** What to paste where, shown in Settings. */
  setup: string;
  /** What the secret field is called in the provider's dashboard. */
  secretLabel: string;
  extraFields?: { key: string; label: string }[];
  /** Events to tick when creating the webhook. */
  events: string[];
  /** Body format: most send JSON; Gumroad and PayU post a form. */
  form?: boolean;
  verify(cfg: ProviderConfig, h: (name: string) => string | undefined, raw: string, url: URL): boolean | Promise<boolean>;
  parse(site: Site, body: any, h: (name: string) => string | undefined): Parsed;
}

// ---------- helpers

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const hmac = (key: string, data: string, enc: 'hex' | 'base64') => createHmac('sha256', key).update(data).digest(enc);
/** Major units ("499.00") → minor units (49900) in that currency. */
const minor = (v: unknown, currency: string) => Math.round(Number(v) * 10 ** currencyDecimals(currency));
const ms = (v: unknown) => (typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(String(v ?? '')) || Date.now());
const lower = (v: unknown) => str(v)?.toLowerCase() ?? null;

/** Our visitor/session ids from a metadata object, under any of the names the tracker or older setups use. */
function giIds(meta: unknown) {
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
  const pick = (...keys: string[]) => keys.map((k) => str(m[k])).find(Boolean) ?? null;
  return { visitorId: pick('gi_visitor_id', 'gi_vid', 'visitor_id', 'ml_visitor_id'), sessionId: pick('gi_session_id', 'gi_sid', 'session_id', 'ml_session_id') };
}

// ---------- providers

const stripe: Provider = {
  id: 'stripe',
  label: 'Stripe',
  secretLabel: 'Signing secret (whsec_…)',
  setup: 'Stripe → Developers → Webhooks → Add endpoint. Paste the URL, choose the events below, then copy the signing secret.',
  events: ['checkout.session.completed', 'invoice.paid', 'charge.refunded'],
  verify(cfg, h, raw) {
    const header = h('stripe-signature') ?? '';
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
    const t = Number(parts.t);
    if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
    const expected = hmac(cfg.secret, `${t}.${raw}`, 'hex');
    return header
      .split(',')
      .filter((p) => p.startsWith('v1='))
      .some((p) => safeEq(p.slice(3), expected));
  },
  parse(site, e) {
    const o = e.data?.object ?? {};
    const currency = String(o.currency ?? site.currency).toUpperCase();
    if (e.type === 'checkout.session.completed') {
      if (o.payment_status !== 'paid' && o.payment_status !== 'no_payment_required') return { ignored: 'not paid yet' };
      if (!o.amount_total) return { ignored: 'free checkout' };
      const ids = giIds(o.metadata);
      return {
        payment: {
          // A subscription's first invoice arrives again as invoice.paid: use the invoice id for both.
          id: str(o.invoice) ?? str(o.payment_intent) ?? String(o.id),
          provider: 'stripe',
          ts: ms(e.created),
          amount: Number(o.amount_total),
          kind: 'payment',
          currency,
          visitorId: ids.visitorId ?? str(o.client_reference_id),
          sessionId: ids.sessionId,
          customerId: str(o.customer),
          email: lower(o.customer_details?.email ?? o.customer_email),
          name: str(o.customer_details?.name),
          phone: str(o.customer_details?.phone),
          subscriptionId: str(o.subscription),
          method: str(o.payment_method_types?.[0]),
        },
      };
    }
    if (e.type === 'invoice.paid') {
      if (!o.amount_paid) return { ignored: 'nothing paid' };
      const ids = giIds(o.subscription_details?.metadata ?? o.parent?.subscription_details?.metadata ?? o.metadata);
      return {
        payment: {
          id: String(o.id),
          provider: 'stripe',
          ts: ms(o.status_transitions?.paid_at ?? e.created),
          amount: Number(o.amount_paid),
          kind: 'payment',
          currency,
          visitorId: ids.visitorId,
          sessionId: ids.sessionId,
          customerId: str(o.customer),
          email: lower(o.customer_email),
          name: str(o.customer_name),
          subscriptionId: str(o.subscription) ?? str(o.parent?.subscription_details?.subscription),
          renewal: o.billing_reason === 'subscription_cycle',
        },
      };
    }
    if (e.type === 'charge.refunded') {
      const r = o.refunds?.data?.[0];
      return {
        refund: {
          id: str(r?.id) ?? `refund_${o.id}_${o.amount_refunded}`,
          paymentId: str(o.invoice) ?? str(o.payment_intent) ?? String(o.id),
          provider: 'stripe',
          ts: ms(r?.created ?? e.created),
          amount: Number(r?.amount ?? o.amount_refunded),
          currency,
        },
      };
    }
    return { ignored: e.type };
  },
};

const lemonsqueezy: Provider = {
  id: 'lemonsqueezy',
  label: 'Lemon Squeezy',
  secretLabel: 'Signing secret',
  setup: 'Lemon Squeezy → Settings → Webhooks → +. Paste the URL, type a signing secret (any long random text) here and there, and tick the events below.',
  events: ['order_created', 'order_refunded', 'subscription_payment_success'],
  verify: (cfg, h, raw) => safeEq(h('x-signature') ?? '', hmac(cfg.secret, raw, 'hex')),
  parse(site, e) {
    const a = e.data?.attributes ?? {};
    const custom = e.meta?.custom_data;
    const ids = giIds(custom);
    const currency = String(a.currency ?? site.currency).toUpperCase();
    const event = e.meta?.event_name;
    if (event === 'order_created') {
      if (a.status !== 'paid' || !a.total) return { ignored: 'not paid' };
      return {
        payment: {
          id: `ls_order_${e.data.id}`,
          provider: 'lemonsqueezy',
          ts: ms(a.created_at),
          amount: Number(a.total),
          kind: 'payment',
          currency,
          ...ids,
          customerId: str(a.customer_id),
          email: lower(a.user_email),
          name: str(a.user_name),
          productId: str(a.first_order_item?.product_id),
        },
      };
    }
    if (event === 'subscription_payment_success') {
      // The first payment is also an order_created.
      if (a.billing_reason === 'initial') return { ignored: 'first payment comes as order_created' };
      return {
        payment: {
          id: `ls_invoice_${e.data.id}`,
          provider: 'lemonsqueezy',
          ts: ms(a.created_at),
          amount: Number(a.total),
          kind: 'payment',
          currency,
          ...ids,
          customerId: str(a.customer_id),
          email: lower(a.user_email),
          name: str(a.user_name),
          subscriptionId: str(a.subscription_id),
          renewal: true,
        },
      };
    }
    if (event === 'order_refunded') {
      return { refund: { id: `ls_refund_${e.data.id}_${a.refunded_amount}`, paymentId: `ls_order_${e.data.id}`, provider: 'lemonsqueezy', ts: ms(a.refunded_at ?? a.updated_at), amount: Number(a.refunded_amount ?? a.total), currency } };
    }
    return { ignored: event };
  },
};

const paddle: Provider = {
  id: 'paddle',
  label: 'Paddle',
  secretLabel: 'Secret key (pdl_ntfset_…)',
  setup: 'Paddle → Developer tools → Notifications → New destination. Paste the URL, tick the events below, then copy the secret key.',
  events: ['transaction.completed', 'adjustment.updated'],
  verify(cfg, h, raw) {
    const parts = Object.fromEntries((h('paddle-signature') ?? '').split(';').map((p) => p.split('=') as [string, string]));
    const ts = Number(parts.ts);
    if (!ts || Math.abs(Date.now() / 1000 - ts) > 300 || !parts.h1) return false;
    return safeEq(parts.h1, hmac(cfg.secret, `${ts}:${raw}`, 'hex'));
  },
  parse(site, e) {
    const d = e.data ?? {};
    const currency = String(d.currency_code ?? site.currency).toUpperCase();
    if (e.event_type === 'transaction.completed') {
      const total = Number(d.details?.totals?.grand_total ?? d.details?.totals?.total);
      if (!total) return { ignored: 'free' };
      const fee = Number(d.details?.totals?.fee);
      return {
        payment: {
          id: String(d.id),
          provider: 'paddle',
          ts: ms(d.billed_at ?? d.updated_at ?? e.occurred_at),
          amount: total,
          kind: 'payment',
          currency,
          fee: Number.isFinite(fee) ? fee : null,
          tax: Number(d.details?.totals?.tax) || null,
          ...giIds(d.custom_data),
          customerId: str(d.customer_id),
          subscriptionId: str(d.subscription_id),
          renewal: d.origin === 'subscription_recurring',
          method: str(d.payments?.[0]?.method_details?.type),
        },
      };
    }
    if ((e.event_type === 'adjustment.updated' || e.event_type === 'adjustment.created') && d.action === 'refund' && d.status === 'approved') {
      return { refund: { id: String(d.id), paymentId: String(d.transaction_id), provider: 'paddle', ts: ms(d.updated_at), amount: Number(d.totals?.total), currency: String(d.currency_code ?? currency) } };
    }
    return { ignored: e.event_type };
  },
};

const polar: Provider = {
  id: 'polar',
  label: 'Polar',
  secretLabel: 'Webhook secret',
  setup: 'Polar → Settings → Webhooks → Add endpoint. Paste the URL, format Raw, tick the events below, and copy the secret.',
  events: ['order.paid', 'order.refunded'],
  // Standard Webhooks; Polar's secret is used as-is (its SDK base64-encodes it first, which is what this does).
  verify: (cfg, h, raw) =>
    verifyStandardWebhook(
      cfg.secret.startsWith('whsec_') ? cfg.secret : Buffer.from(cfg.secret, 'utf8').toString('base64'),
      { id: h('webhook-id') ?? null, timestamp: h('webhook-timestamp') ?? null, signature: h('webhook-signature') ?? null },
      raw,
    ),
  parse(site, e) {
    const d = e.data ?? {};
    const currency = String(d.currency ?? site.currency).toUpperCase();
    if (e.type === 'order.paid') {
      const amount = Number(d.total_amount ?? d.amount);
      if (!amount) return { ignored: 'free' };
      return {
        payment: {
          id: `polar_${d.id}`,
          provider: 'polar',
          ts: ms(d.created_at),
          amount,
          kind: 'payment',
          currency,
          tax: Number(d.tax_amount) || null,
          ...giIds({ ...d.customer?.metadata, ...d.metadata }),
          customerId: str(d.customer_id),
          email: lower(d.customer?.email),
          name: str(d.customer?.name),
          subscriptionId: str(d.subscription_id),
          productId: str(d.product_id),
          renewal: d.billing_reason === 'subscription_cycle',
        },
      };
    }
    if (e.type === 'order.refunded') {
      return { refund: { id: `polar_refund_${d.id}_${d.refunded_amount}`, paymentId: `polar_${d.id}`, provider: 'polar', ts: ms(d.modified_at ?? d.created_at), amount: Number(d.refunded_amount), currency } };
    }
    return { ignored: e.type };
  },
};

const creem: Provider = {
  id: 'creem',
  label: 'Creem',
  secretLabel: 'Webhook secret',
  setup: 'Creem → Developers → Webhooks → Create. Paste the URL and copy the webhook secret.',
  events: ['checkout.completed', 'subscription.paid', 'refund.created'],
  verify: (cfg, h, raw) => safeEq(h('creem-signature') ?? '', hmac(cfg.secret, raw, 'hex')),
  parse(site, e) {
    const o = e.object ?? {};
    if (e.eventType === 'checkout.completed') {
      const order = o.order ?? {};
      if (!order.amount) return { ignored: 'free' };
      return {
        payment: {
          id: `creem_${order.id ?? o.id}`,
          provider: 'creem',
          ts: ms(order.created_at ?? e.created_at),
          amount: Number(order.amount),
          kind: 'payment',
          currency: String(order.currency ?? site.currency).toUpperCase(),
          ...giIds(o.metadata),
          customerId: str(o.customer?.id),
          email: lower(o.customer?.email),
          name: str(o.customer?.name),
          subscriptionId: str(o.subscription?.id),
          productId: str(o.product?.id),
        },
      };
    }
    if (e.eventType === 'subscription.paid') {
      const tx = o.last_transaction ?? {};
      const amount = Number(tx.amount ?? o.product?.price);
      if (!amount) return { ignored: 'no amount' };
      return {
        payment: {
          // The first period's payment is the checkout's order.
          id: tx.order ? `creem_${tx.order}` : `creem_tx_${tx.id ?? `${o.id}_${o.current_period_start_date}`}`,
          provider: 'creem',
          ts: ms(tx.created_at ?? e.created_at),
          amount,
          kind: 'payment',
          currency: String(tx.currency ?? o.product?.currency ?? site.currency).toUpperCase(),
          ...giIds(o.metadata),
          customerId: str(o.customer?.id),
          email: lower(o.customer?.email),
          subscriptionId: str(o.id),
          renewal: true,
        },
      };
    }
    if (e.eventType === 'refund.created') {
      const orderId = o.order?.id ?? o.transaction?.order;
      if (!orderId) return { ignored: 'refund without order' };
      return { refund: { id: `creem_refund_${o.id}`, paymentId: `creem_${orderId}`, provider: 'creem', ts: ms(o.created_at ?? e.created_at), amount: Number(o.refund_amount), currency: str(o.refund_currency)?.toUpperCase() ?? null } };
    }
    return { ignored: e.eventType };
  },
};

const gumroad: Provider = {
  id: 'gumroad',
  label: 'Gumroad',
  secretLabel: 'Ping token (any random text; it goes in the URL)',
  setup: 'Gumroad → Settings → Advanced → Ping. Paste the URL including ?token=… (Gumroad pings aren’t signed, so the token proves they’re from you).',
  events: ['Sale ping'],
  form: true,
  verify: (cfg, _h, _raw, url) => !!cfg.secret && safeEq(url.searchParams.get('token') ?? '', cfg.secret),
  parse(site, b) {
    const currency = String(b.currency ?? 'usd').toUpperCase();
    const id = `gumroad_${b.sale_id}`;
    if (b.refunded === 'true') return { refund: { id: `${id}_refund`, paymentId: id, provider: 'gumroad', ts: Date.now(), amount: Number(b.price), currency } };
    if (b.test === 'true') return { ignored: 'test ping' };
    return {
      payment: {
        id,
        provider: 'gumroad',
        ts: ms(b.sale_timestamp),
        amount: Number(b.price),
        kind: 'payment',
        currency,
        // Gumroad passes the product link's query parameters back: the tracker adds gi_visitor_id to them.
        ...giIds({ gi_visitor_id: b['url_params[gi_visitor_id]'], gi_session_id: b['url_params[gi_session_id]'] }),
        email: lower(b.email),
        name: str(b.full_name),
        productId: str(b.product_id),
        subscriptionId: str(b.subscription_id),
        renewal: b.is_recurring_charge === 'true',
      },
    };
  },
};

const cashfree: Provider = {
  id: 'cashfree',
  label: 'Cashfree',
  secretLabel: 'Client secret (API secret key)',
  setup: 'Cashfree → Payment Gateway → Developers → Webhooks → Add. Paste the URL and tick the events below. Signatures use your API secret key.',
  events: ['PAYMENT_SUCCESS_WEBHOOK', 'REFUND_STATUS_WEBHOOK'],
  verify(cfg, h, raw) {
    const ts = h('x-webhook-timestamp') ?? '';
    const sig = h('x-webhook-signature') ?? '';
    return !!ts && safeEq(sig, hmac(cfg.secret, ts + raw, 'base64'));
  },
  parse(site, e) {
    const d = e.data ?? {};
    if (e.type === 'PAYMENT_SUCCESS_WEBHOOK' && d.payment?.payment_status === 'SUCCESS') {
      const currency = String(d.payment?.payment_currency ?? d.order?.order_currency ?? 'INR').toUpperCase();
      return {
        payment: {
          id: `cf_${d.payment.cf_payment_id}`,
          provider: 'cashfree',
          ts: ms(d.payment.payment_time ?? e.event_time),
          amount: minor(d.payment.payment_amount ?? d.order?.order_amount, currency),
          kind: 'payment',
          currency,
          ...giIds(d.order?.order_tags),
          orderId: str(d.order?.order_id),
          customerId: str(d.customer_details?.customer_id),
          email: lower(d.customer_details?.customer_email),
          phone: str(d.customer_details?.customer_phone),
          name: str(d.customer_details?.customer_name),
          method: str(d.payment?.payment_group),
        },
      };
    }
    if (e.type === 'REFUND_STATUS_WEBHOOK' && d.refund?.refund_status === 'SUCCESS') {
      const currency = String(d.refund.refund_currency ?? 'INR').toUpperCase();
      return { refund: { id: `cf_refund_${d.refund.cf_refund_id}`, paymentId: `cf_${d.refund.cf_payment_id}`, provider: 'cashfree', ts: ms(d.refund.processed_at ?? e.event_time), amount: minor(d.refund.refund_amount, currency), currency } };
    }
    return { ignored: e.type };
  },
};

const phonepe: Provider = {
  id: 'phonepe',
  label: 'PhonePe',
  secretLabel: 'Webhook password',
  extraFields: [{ key: 'username', label: 'Webhook username' }],
  setup: 'PhonePe Business → Developer settings → Webhooks → Create. Paste the URL, choose a username and password (enter both here), and tick the events below.',
  events: ['checkout.order.completed', 'pg.refund.completed'],
  verify(cfg, h) {
    const expected = createHash('sha256').update(`${cfg.extra?.username ?? ''}:${cfg.secret}`).digest('hex');
    return safeEq((h('authorization') ?? '').replace(/^SHA256\s*/i, '').toLowerCase(), expected);
  },
  parse(_site, e) {
    const p = e.payload ?? {};
    if (e.event === 'checkout.order.completed' && p.state === 'COMPLETED') {
      const meta = p.metaInfo ?? {};
      return {
        payment: {
          id: `phonepe_${p.orderId}`,
          provider: 'phonepe',
          ts: ms(p.paymentDetails?.[0]?.timestamp ?? Date.now()),
          amount: Number(p.amount),
          kind: 'payment',
          currency: 'INR',
          // The tracker can't reach PhonePe's checkout, so the site passes them in metaInfo (udf1 / udf2).
          ...giIds({ gi_visitor_id: meta.udf1, gi_session_id: meta.udf2 }),
          orderId: str(p.merchantOrderId),
          method: str(p.paymentDetails?.[0]?.paymentMode),
        },
      };
    }
    if (e.event === 'pg.refund.completed' && p.state === 'COMPLETED') {
      return { refund: { id: `phonepe_refund_${p.refundId ?? p.merchantRefundId}`, paymentId: `phonepe_${p.originalOrderId ?? p.orderId}`, provider: 'phonepe', ts: ms(p.timestamp ?? Date.now()), amount: Number(p.amount), currency: 'INR' } };
    }
    return { ignored: e.event };
  },
};

const payu: Provider = {
  id: 'payu',
  label: 'PayU',
  secretLabel: 'Salt',
  extraFields: [{ key: 'key', label: 'Merchant key' }],
  setup: 'PayU Dashboard → Developers → Webhooks → Create. Paste the URL for "Payment success". Enter your merchant key and salt here to check each webhook’s hash.',
  events: ['Successful payments'],
  form: true,
  verify(cfg, _h, raw) {
    const b = Object.fromEntries(new URLSearchParams(raw));
    // Reverse hash: sha512(salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
    const fields = [cfg.secret, b.status, '', '', '', '', '', b.udf5, b.udf4, b.udf3, b.udf2, b.udf1, b.email, b.firstname, b.productinfo, b.amount, b.txnid, b.key ?? cfg.extra?.key];
    if (b.additionalCharges) fields.unshift(b.additionalCharges);
    const expected = createHash('sha512').update(fields.map((f) => f ?? '').join('|')).digest('hex');
    return !!b.hash && safeEq(b.hash.toLowerCase(), expected) && (!cfg.extra?.key || b.key === cfg.extra.key);
  },
  parse(_site, b) {
    if (b.status !== 'success') return { ignored: `status ${b.status}` };
    return {
      payment: {
        id: `payu_${b.mihpayid}`,
        provider: 'payu',
        ts: ms(b.addedon ? b.addedon.replace(' ', 'T') + '+05:30' : Date.now()),
        amount: minor(b.amount, 'INR'),
        kind: 'payment',
        currency: 'INR',
        ...giIds({ gi_visitor_id: b.udf1, gi_session_id: b.udf2 }),
        orderId: str(b.txnid),
        email: lower(b.email),
        phone: str(b.phone),
        name: str(b.firstname),
        method: str(b.mode),
      },
    };
  },
};

const revenuecat: Provider = {
  id: 'revenuecat',
  label: 'RevenueCat (App Store & Google Play)',
  secretLabel: 'Authorization header value',
  setup: 'RevenueCat → Project → Integrations → Webhooks → Add. Paste the URL and set the Authorization header to the same value as here. Covers App Store and Google Play purchases.',
  events: ['All events'],
  verify: (cfg, h) => !!cfg.secret && safeEq((h('authorization') ?? '').replace(/^Bearer\s+/i, ''), cfg.secret.replace(/^Bearer\s+/i, '')),
  parse(_site, b) {
    const e = b.event ?? {};
    if (e.environment === 'SANDBOX') return { ignored: 'sandbox' };
    const currency = String(e.currency ?? 'USD').toUpperCase();
    const price = Number(e.price_in_purchased_currency ?? e.price);
    const attrs = e.subscriber_attributes ?? {};
    const attr = (k: string) => str(attrs[k]?.value);
    if (['INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE'].includes(e.type) && price > 0) {
      return {
        payment: {
          id: `rc_${e.transaction_id ?? e.id}`,
          provider: 'revenuecat',
          ts: ms(e.purchased_at_ms ?? e.event_timestamp_ms),
          amount: minor(price, currency),
          kind: 'payment',
          currency,
          // The mobile SDKs set gi_visitor_id as a subscriber attribute.
          visitorId: attr('gi_visitor_id'),
          customerId: str(e.app_user_id),
          email: lower(attr('$email')),
          name: attr('$displayName'),
          productId: str(e.product_id),
          renewal: e.type === 'RENEWAL',
          method: str(e.store)?.toLowerCase().replace('_', ' ') ?? null,
        },
      };
    }
    // Refunds arrive as a cancellation with a negative price.
    if (e.type === 'CANCELLATION' && price < 0) {
      return { refund: { id: `rc_refund_${e.id}`, paymentId: `rc_${e.transaction_id}`, provider: 'revenuecat', ts: ms(e.event_timestamp_ms), amount: minor(-price, currency), currency } };
    }
    return { ignored: e.type };
  },
};

const shopify: Provider = {
  id: 'shopify',
  label: 'Shopify',
  secretLabel: 'Webhook signing secret',
  setup: 'Shopify admin → Settings → Notifications → Webhooks → Create webhook (JSON). Add "Order payment" and "Refund create" with this URL, then copy the signing secret shown under the list.',
  events: ['orders/paid', 'refunds/create'],
  verify: (cfg, h, raw) => safeEq(h('x-shopify-hmac-sha256') ?? '', hmac(cfg.secret, raw, 'base64')),
  parse(site, o, h) {
    const topic = h('x-shopify-topic');
    const currency = String(o.currency ?? o.presentment_currency ?? site.currency).toUpperCase();
    if (topic === 'orders/paid') {
      const attrs = Object.fromEntries((o.note_attributes ?? []).map((a: any) => [a.name, a.value]));
      return {
        payment: {
          id: `shopify_${o.id}`,
          provider: 'shopify',
          ts: ms(o.processed_at ?? o.created_at),
          amount: minor(o.total_price, currency),
          kind: 'payment',
          currency,
          tax: minor(o.total_tax ?? 0, currency) || null,
          ...giIds(attrs),
          orderId: str(o.name),
          customerId: str(o.customer?.id),
          email: lower(o.email ?? o.customer?.email),
          phone: str(o.phone ?? o.customer?.phone),
          name: [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(' ') || null,
          method: str(o.payment_gateway_names?.[0]),
        },
      };
    }
    if (topic === 'refunds/create') {
      const amount = (o.transactions ?? []).filter((t: any) => t.kind === 'refund' && t.status === 'success').reduce((s: number, t: any) => s + minor(t.amount, String(t.currency ?? currency)), 0);
      if (!amount) return { ignored: 'no money refunded' };
      return { refund: { id: `shopify_refund_${o.id}`, paymentId: `shopify_${o.order_id}`, provider: 'shopify', ts: ms(o.created_at), amount, currency: null } };
    }
    return { ignored: topic ?? 'unknown topic' };
  },
};

const woocommerce: Provider = {
  id: 'woocommerce',
  label: 'WooCommerce',
  secretLabel: 'Webhook secret',
  setup: 'WordPress → WooCommerce → Settings → Advanced → Webhooks → Add. Topic "Order updated", this URL, API version WP REST API v3, and a secret (enter it here too).',
  events: ['Order updated'],
  verify: (cfg, h, raw) => safeEq(h('x-wc-webhook-signature') ?? '', hmac(cfg.secret, raw, 'base64')),
  parse(site, o) {
    if (!o?.id) return { ignored: 'ping' };
    const currency = String(o.currency ?? site.currency).toUpperCase();
    const id = `woo_${o.id}`;
    if (o.status === 'refunded') return { refund: { id: `${id}_refund`, paymentId: id, provider: 'woocommerce', ts: ms(o.date_modified_gmt ? o.date_modified_gmt + 'Z' : Date.now()), amount: minor(o.total, currency), currency } };
    if (!['processing', 'completed'].includes(o.status) || !o.date_paid_gmt) return { ignored: `status ${o.status}` };
    const meta = Object.fromEntries((o.meta_data ?? []).map((m: any) => [m.key, m.value]));
    return {
      payment: {
        id,
        provider: 'woocommerce',
        ts: ms(o.date_paid_gmt + 'Z'),
        amount: minor(o.total, currency),
        kind: 'payment',
        currency,
        tax: minor(o.total_tax ?? 0, currency) || null,
        ...giIds({ gi_visitor_id: meta._gi_visitor_id ?? meta.gi_visitor_id, gi_session_id: meta._gi_session_id ?? meta.gi_session_id }),
        orderId: str(o.number),
        customerId: o.customer_id ? String(o.customer_id) : null,
        email: lower(o.billing?.email),
        phone: str(o.billing?.phone),
        name: [o.billing?.first_name, o.billing?.last_name].filter(Boolean).join(' ') || null,
        method: str(o.payment_method_title),
      },
    };
  },
};

export const PROVIDERS: Provider[] = [stripe, cashfree, phonepe, payu, lemonsqueezy, paddle, polar, creem, gumroad, shopify, woocommerce, revenuecat];
export const providerById = new Map(PROVIDERS.map((p) => [p.id, p]));
