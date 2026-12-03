// End-to-end smoke test against a running GI Tracker (default http://localhost:8787).
//   Terminal 1: RAZORPAY_API_BASE=http://localhost:8799 FX_API_BASE=http://localhost:8799/fx \
//               EMAIL_API_BASE=http://localhost:8799/email RESEND_API_KEY=re_smoke EMAIL_FROM='GI <gi@smoke.test>' \
//               ANTHROPIC_API_KEY=sk-ant-smoke ANTHROPIC_BASE_URL=http://localhost:8799/anthropic npm run dev:api
//   Terminal 2: npm run smoke          (signs in with ADMIN_EMAIL / ADMIN_PASSWORD from .env)
// It starts a fake Razorpay API, a fake exchange-rate API (1 USD = 90 INR), a fake email API (Resend) and a webhook
// receiver for alerts on :8799.
import crypto from 'node:crypto';
import http from 'node:http';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const EMAIL = process.env.ADMIN_EMAIL ?? 'you@example.com';
const PASSWORD = process.env.ADMIN_PASSWORD ?? 'change-me';
// The dashboard is used from this browser, so its visits must not be counted.
const OWNER_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0';
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const assert = (cond, msg) => {
  if (!cond) throw new Error('FAIL: ' + msg);
  console.log('ok -', msg);
};

async function call(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'content-type': 'application/json', origin: BASE, 'user-agent': OWNER_UA, cookie: cookieHeader(), ...(opts.headers ?? {}) },
  });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const [k, v] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
    if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || v === '') jar.delete(k);
    else jar.set(k, v);
  }
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
const event = (siteId, payload) =>
  fetch(BASE + '/api/event', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua }, body: JSON.stringify({ w: siteId, ...payload }) });
const customer = async (siteId) => (await call(`/api/sites/${siteId}/customers?period=today`)).body;

const login = (body, headers = {}) => call('/api/auth/login', { method: 'POST', body: JSON.stringify(body), headers });
assert((await call('/api/sites')).status === 401, 'dashboard API needs login');
const wrong = await login({ email: EMAIL, password: 'nope' });
assert(wrong.status === 401 && /Wrong email or password\. \d tries left/.test(wrong.body.error), `wrong password rejected: "${wrong.body.error}"`);
assert((await login({ email: 'someone@else.com', password: PASSWORD })).status === 401, 'right password with the wrong email rejected');
assert((await login({ email: EMAIL, password: PASSWORD }, { origin: 'https://evil.example' })).status === 403, 'sign-in from another site rejected');
const t0 = Date.now();
assert((await login({ email: EMAIL.toUpperCase(), password: PASSWORD })).status === 200, 'login (email is case-insensitive)');
assert(Date.now() - t0 >= 850, 'sign-in answers take a fixed minimum time');
const sessionName = [...jar.keys()].find((k) => k.endsWith('gi_session'));
assert(sessionName && [...jar.keys()].some((k) => k.endsWith('gi_device')), 'session and device cookies set');
assert((await call('/api/auth/me')).body.loggedIn === true, 'signed in');
const apiHeaders = await fetch(BASE + '/api/sites', { headers: { cookie: cookieHeader(), 'user-agent': OWNER_UA } });
assert(apiHeaders.headers.get('cache-control') === 'no-store', 'API responses are never cached');
const pageHeaders = (await fetch(BASE + '/')).headers;
assert(pageHeaders.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(pageHeaders.get('content-security-policy') ?? ''), 'dashboard cannot be framed');

// Remove leftovers from an interrupted earlier run (payment ids would collide).
for (const old of (await call('/api/sites')).body) if (old.domain === 'smoke-test.in') await call(`/api/sites/${old.id}`, { method: 'DELETE' });

const site = (await call('/api/sites', { method: 'POST', body: JSON.stringify({ domain: 'https://www.smoke-test.in/', name: 'Smoke', timezone: 'Asia/Kolkata' }) })).body;
assert(site.domain === 'smoke-test.in' && site.currency === 'INR', 'domain is normalised, currency defaults to INR');

const tracker = await fetch(BASE + '/js/gi.js');
assert(tracker.status === 200 && tracker.headers.get('access-control-allow-origin') === '*', 'tracker served with CORS');
assert((await fetch(BASE + '/site/abc')).headers.get('content-type')?.includes('text/html'), 'dashboard routes fall back to index.html');

const vid = crypto.randomUUID(), sid = crypto.randomUUID();
let r = await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?utm_campaign=diwali-reel', r: 'https://l.instagram.com/', vid, sid, sw: 1440 });
assert(r.status === 202, 'pageview accepted');
r = await event(site.id, { t: 'pageview', u: 'https://evil.com/', r: '', vid, sid });
assert(r.status === 403, 'other domains rejected');
r = await fetch(BASE + '/api/event', { method: 'POST', headers: { 'user-agent': 'Googlebot/2.1' }, body: JSON.stringify({ w: site.id, t: 'pageview', u: 'https://smoke-test.in/', vid, sid }) });
assert(r.status === 202, 'bots silently dropped');
await event(site.id, { t: 'pageview', u: 'https://app.smoke-test.in/pricing/', r: 'https://smoke-test.in/', vid, sid });
await event(site.id, { t: 'goal', u: 'https://app.smoke-test.in/pricing', n: 'razorpay_checkout_open', p: { plan: 'pro' }, vid, sid });
await event(site.id, { t: 'ping', u: 'https://app.smoke-test.in/pricing', d: 42000, vid, sid });
await event(site.id, { t: 'identify', u: 'https://app.smoke-test.in/pricing', p: { email: 'Priya@Acme.in', name: 'Priya Sharma' }, vid, sid });

// A second, bouncing visitor from Google
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/blog/gst-guide', r: 'https://www.google.co.in/', vid: crypto.randomUUID(), sid: crypto.randomUUID() });

// ---- Razorpay webhooks: hex HMAC-SHA256 of the raw body with the webhook secret
const secret = 'whs-' + crypto.randomBytes(12).toString('hex');
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ razorpay_webhook_secret: secret }) });
assert((await call(`/api/sites/${site.id}`)).body.razorpay_webhook_secret === '••••••••', 'webhook secret is never sent back');

async function rzp(name, payload, { sign = true, eventId = 'evt_' + crypto.randomUUID().slice(0, 14) } = {}) {
  const body = JSON.stringify({ entity: 'event', account_id: 'acc_smoke', event: name, contains: Object.keys(payload), payload, created_at: Math.floor(Date.now() / 1000) });
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const res = await fetch(`${BASE}/api/webhooks/razorpay/${site.id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign ? sig : 'bad', 'x-razorpay-event-id': eventId },
    body,
  });
  return { status: res.status, body: await res.json() };
}
const payment = (id, extra = {}) => ({
  id, entity: 'payment', amount: 49900, currency: 'INR', status: 'captured', captured: true, method: 'upi',
  order_id: null, email: 'priya@acme.in', contact: '+919876543210', customer_id: 'cust_1', fee: 1178, tax: 180,
  notes: [], created_at: Math.floor(Date.now() / 1000), ...extra,
});
const captured = (p, more = {}) => rzp('payment.captured', { payment: { entity: p }, ...more });

// 1. Checkout with notes (what the tracker adds automatically)
const p1 = payment('pay_Smoke00000001', { notes: { gi_visitor_id: vid, gi_session_id: sid } });
assert((await rzp('payment.captured', { payment: { entity: p1 } }, { sign: false })).status === 401, 'bad webhook signature rejected');
const dupId = 'evt_dup_' + Date.now();
assert((await rzp('payment.captured', { payment: { entity: p1 } }, { eventId: dupId })).body.ok, 'webhook accepted');
assert((await rzp('payment.captured', { payment: { entity: p1 } }, { eventId: dupId })).body.duplicate === true, 'repeat delivery of the same event is skipped');
await rzp('order.paid', { payment: { entity: { ...p1, order_id: 'order_Smoke0000001' } }, order: { entity: { id: 'order_Smoke0000001', notes: [] } } });

// 2. Subscription renewal with no notes: linked through the customer, marked as renewal
await rzp('subscription.charged', {
  payment: { entity: payment('pay_Smoke00000002') },
  subscription: { entity: { id: 'sub_Smoke0000001', customer_id: 'cust_1', paid_count: 2, notes: [] } },
});
// 3. Refund of the renewal
await rzp('refund.processed', {
  refund: { entity: { id: 'rfnd_Smoke000001', payment_id: 'pay_Smoke00000002', amount: 49900, currency: 'INR', status: 'processed', created_at: Math.floor(Date.now() / 1000) } },
  payment: { entity: payment('pay_Smoke00000002') },
});

const o = (await call(`/api/sites/${site.id}/overview?period=today`)).body;
assert(o.current.visitors === 2, `2 visitors (got ${o.current.visitors})`);
assert(o.current.pageviews === 3, `3 pageviews (got ${o.current.pageviews})`);
assert(o.current.revenue === 49900, `revenue ₹499 after refund, order.paid not double counted (got ${o.current.revenue})`);
assert(o.current.fees === 2356 && o.current.netRevenue === 49900 - 2356, `Razorpay fees ${o.current.fees}, net ${o.current.netRevenue}`);
assert(o.current.customers === 1, 'one customer (renewal not double counted)');
assert(Math.abs(o.current.bounceRate - 0.5) < 1e-9, 'bounce rate 50%');
assert(o.current.avgDuration === 21000, `avg session time 21s (got ${o.current.avgDuration})`);
assert(o.online === 2, 'two online');

const src = (await call(`/api/sites/${site.id}/breakdown?period=today&dim=source`)).body;
const ig = src.find((s) => s.label === 'Instagram');
assert(ig && ig.revenue === 49900 && ig.customers === 1, 'revenue credited to Instagram');
assert(src.some((s) => s.label === 'Google' && s.revenue === 0), 'Google visit, no revenue');
const camp = (await call(`/api/sites/${site.id}/breakdown?period=today&dim=campaign`)).body;
assert(camp.some((c) => c.label === 'diwali-reel' && c.revenue === 49900), 'campaign "diwali-reel" made the money');
const pages = (await call(`/api/sites/${site.id}/breakdown?period=today&dim=page`)).body;
assert(pages.some((p) => p.label === '/pricing'), 'trailing slash normalised (/pricing)');
const goals = (await call(`/api/sites/${site.id}/breakdown?period=today&dim=goal`)).body;
assert(goals[0]?.label === 'razorpay_checkout_open' && goals[0].revenue === 49900, 'goal with revenue');
for (const dim of ['channel', 'country', 'browser', 'entry_page', 'exit_link', 'hostname']) {
  assert((await call(`/api/sites/${site.id}/breakdown?period=today&dim=${dim}`)).status === 200, `breakdown by ${dim}`);
}

const filtered = (await call(`/api/sites/${site.id}/overview?period=today&filters=${encodeURIComponent(JSON.stringify({ source: 'Google' }))}`)).body;
assert(filtered.current.visitors === 1 && filtered.current.revenue === 0, 'filter by referrer');
const byPage = (await call(`/api/sites/${site.id}/overview?period=today&filters=${encodeURIComponent(JSON.stringify({ page: '/pricing' }))}`)).body;
assert(byPage.current.visitors === 1, 'filter by visited page');

let cust = await customer(site.id);
assert(cust.length === 2 && cust.some((c) => c.renewal === 1 && c.matched_by === 'customer'), 'journey lists payment + renewal (matched by customer)');
assert(cust.find((c) => c.id === 'pay_Smoke00000001').matched_by === 'metadata', 'checkout payment matched by notes');
const prof = (await call(`/api/sites/${site.id}/visitors/${vid}`)).body;
assert(prof.visitor.email === 'priya@acme.in' && prof.visitor.phone === '9876543210' && prof.events.length === 3 && prof.payments.length === 3, 'visitor profile');
const vis = (await call(`/api/sites/${site.id}/visitors?period=today`)).body;
assert(vis.length === 2 && vis.some((v) => v.source === 'Instagram' && v.spent === 49900), 'visitors list');

const f = (await call(`/api/sites/${site.id}/funnels`, { method: 'POST', body: JSON.stringify({ name: 'Buy', steps: [{ type: 'page', value: '/' }, { type: 'page', value: '/pric*' }, { type: 'goal', value: 'razorpay_checkout_open' }] }) })).body;
const fs = (await call(`/api/sites/${site.id}/funnels/${f.id}/stats?period=today`)).body;
assert(fs.map((s) => s.visitors).join(',') === '1,1,1', `funnel 1,1,1 (got ${fs.map((s) => s.visitors)})`);

const apiPay = await fetch(BASE + '/api/v1/payments', { method: 'POST', headers: { authorization: `Bearer ${site.api_key}`, 'content-type': 'application/json' }, body: JSON.stringify({ transaction_id: 't1', amount: 10.5, visitor_id: vid }) });
assert((await apiPay.json()).attributed === true, 'generic payments API attributes');

// ---- Payments that arrive WITHOUT notes
const fresh = () => ({ v: crypto.randomUUID(), s: crypto.randomUUID() });
// A different buyer each time: unique email, phone and customer id.
const phoneFor = (id) => '+917' + BigInt('0x' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 12)).toString().slice(0, 9).padEnd(9, '0');
const noNotes = (id, extra = {}) => payment(id, { email: `${id}@example.com`, contact: phoneFor(id), customer_id: 'cust_' + id, ...extra });

// 4. Return page: webhook first, then the buyer lands on /thanks?razorpay_payment_id=...
const a = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: 'https://chatgpt.com/', vid: a.v, sid: a.s });
await captured(noNotes('pay_Return000001'));
let c1 = (await customer(site.id)).find((c) => c.id === 'pay_Return000001');
assert(c1 && !c1.visitor_id, 'payment without notes starts unlinked');
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/thanks?razorpay_payment_id=pay_Return000001&razorpay_payment_link_status=paid&razorpay_signature=abc', r: 'https://rzp.io/', vid: a.v, sid: a.s });
c1 = (await customer(site.id)).find((c) => c.id === 'pay_Return000001');
assert(c1.visitor_id === a.v && c1.source === 'ChatGPT' && c1.matched_by === 'return_page', 'callback page links it and credits ChatGPT');

// 5. Checkout handler claim BEFORE the webhook arrives (order id)
const b = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: 'https://web.whatsapp.com/', vid: b.v, sid: b.s });
await event(site.id, { t: 'claim', u: 'https://smoke-test.in/', p: { payment_id: 'pay_Claim0000001', order_id: 'order_Claim000001' }, vid: b.v, sid: b.s });
await rzp('order.paid', { payment: { entity: noNotes('pay_Claim0000002', { order_id: 'order_Claim000001' }) }, order: { entity: { id: 'order_Claim000001', notes: [] } } });
const c2 = (await customer(site.id)).find((c) => c.id === 'pay_Claim0000002');
assert(c2.visitor_id === b.v && c2.source === 'WhatsApp' && c2.matched_by === 'return_page', 'checkout handler claim (by order id) seen before webhook still links');

// 6. Phone match: an identify()'d visitor pays without notes
const ph = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?ref=yt-review', r: '', vid: ph.v, sid: ph.s });
await event(site.id, { t: 'identify', u: 'https://smoke-test.in/', p: { phone: '98111 22334' }, vid: ph.v, sid: ph.s });
await captured(noNotes('pay_Phone0000001', { contact: '+919811122334', email: 'other@example.com' }));
const c3 = (await customer(site.id)).find((c) => c.id === 'pay_Phone0000001');
assert(c3.visitor_id === ph.v && c3.matched_by === 'phone' && c3.ref === 'yt-review', 'matched by phone number');

// 7. Timing: exactly one visitor clicked a Razorpay payment link shortly before the payment
const t = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?ref=medium-article', r: '', vid: t.v, sid: t.s });
await event(site.id, { t: 'outbound', u: 'https://smoke-test.in/', n: 'https://rzp.io/l/smoke', vid: t.v, sid: t.s });
await captured(noNotes('pay_Timing000001'));
const c4 = (await customer(site.id)).find((c) => c.id === 'pay_Timing000001');
assert(c4.visitor_id === t.v && c4.matched_by === 'timing' && c4.ref === 'medium-article', 'timing match credits the medium-article ref');

// 8. A timing guess is replaced when order.paid later brings notes naming someone else
const guess = fresh(), real = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: '', vid: guess.v, sid: guess.s });
await event(site.id, { t: 'outbound', u: 'https://smoke-test.in/', n: 'https://rzp.io/l/smoke', vid: guess.v, sid: guess.s });
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: 'https://www.reddit.com/', vid: real.v, sid: real.s });
const p8 = noNotes('pay_Upgrade00001', { order_id: 'order_Upgrade0001' });
await captured(p8);
assert((await customer(site.id)).find((c) => c.id === 'pay_Upgrade00001').matched_by === 'timing', 'first delivery: matched by timing');
await rzp('order.paid', { payment: { entity: p8 }, order: { entity: { id: 'order_Upgrade0001', notes: { gi_visitor_id: real.v, gi_session_id: real.s } } } });
const c8 = (await customer(site.id)).find((c) => c.id === 'pay_Upgrade00001');
assert(c8.visitor_id === real.v && c8.matched_by === 'metadata' && c8.source === 'Reddit', 'order notes upgrade the timing guess');

// 9. Two clickers who both came back: too close to call, stays unlinked with a reason
const clicker = async () => {
  const x = fresh();
  await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: '', vid: x.v, sid: x.s });
  await event(site.id, { t: 'outbound', u: 'https://smoke-test.in/', n: 'https://rzp.io/l/smoke', vid: x.v, sid: x.s });
  await new Promise((ok) => setTimeout(ok, 20)); // coming back happens after the click, never in the same millisecond
  await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/thanks', r: '', vid: x.v, sid: x.s });
};
await clicker(); await clicker();
await captured(noNotes('pay_Ambiguous001'));
const c9 = (await customer(site.id)).find((c) => c.id === 'pay_Ambiguous001');
assert(!c9.visitor_id, 'ambiguous timing is not guessed');
const rm = (await call(`/api/sites/${site.id}/rematch`, { method: 'POST' })).body;
assert(rm.checked === 1 && rm.matched === 0 && /too close to call/.test(rm.details[0].reason), `rematch explains: "${rm.details?.[0]?.reason}"`);

// 10. Ignored events are acknowledged; failed payments are not revenue
assert((await rzp('payment.failed', { payment: { entity: payment('pay_Failed000001', { status: 'failed', captured: false }) } })).body.result === 'ignored', 'payment.failed ignored');

// ---- Import with API keys, against a fake Razorpay API
const imported = payment('pay_Imported0001', { notes: { gi_visitor_id: vid }, created_at: Math.floor(Date.now() / 1000) - 3600 });
const emails = [];
const hooks = [];
const claudeReqs = [];
const fake = http.createServer(async (req, res) => {
  if (req.url.startsWith('/anthropic/v1/messages')) {
    // A stand-in for Claude: first asks for get_stats, then answers with the number it got back.
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    claudeReqs.push({ headers: req.headers, body, raw });
    const last = body.messages.at(-1);
    const toolResult = Array.isArray(last.content) && last.content.find((b) => b.type === 'tool_result');
    const msg = (content, stop_reason) => ({ id: 'msg_' + crypto.randomUUID().slice(0, 8), type: 'message', role: 'assistant', model: body.model, content, stop_reason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
    let out;
    if (toolResult) {
      const data = JSON.parse(typeof toolResult.content === 'string' ? toolResult.content : toolResult.content[0].text);
      out = msg([{ type: 'thinking', thinking: '', signature: 'sig_' + claudeReqs.length }, { type: 'text', text: `**${data.current.visitors} visitors** today.\n\n| Metric | Value |\n|---|---|\n| Visitors | ${data.current.visitors} |` }], 'end_turn');
    } else {
      out = msg([{ type: 'thinking', thinking: '', signature: 'sig_' + claudeReqs.length }, { type: 'tool_use', id: 'toolu_' + claudeReqs.length, name: 'get_stats', input: { period: 'today' } }], 'tool_use');
    }
    return res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_fake' }).end(JSON.stringify(out));
  }
  if (req.url === '/email/emails' || req.url === '/hook') {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/hook') hooks.push({ headers: req.headers, body, json: JSON.parse(body) });
    else emails.push({ auth: req.headers.authorization, ...JSON.parse(body) });
    return res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"em_1"}');
  }
  if (req.url.startsWith('/fx/')) return res.end(JSON.stringify({ amount: 1, base: 'USD', rates: { INR: 90 } }));
  const ok = req.headers.authorization === 'Basic ' + Buffer.from('rzp_test_smoke:sekret').toString('base64');
  res.setHeader('content-type', 'application/json');
  if (!ok) return res.writeHead(401).end('{"error":{"description":"auth"}}');
  const u = new URL(req.url, 'http://x');
  const skip = Number(u.searchParams.get('skip'));
  if (u.pathname.endsWith('/payments')) return res.end(JSON.stringify({ entity: 'collection', items: skip ? [] : [imported, p1, payment('pay_Failed000002', { status: 'failed', captured: false })] }));
  if (u.pathname.endsWith('/refunds')) return res.end(JSON.stringify({ entity: 'collection', items: [] }));
  res.writeHead(404).end('{}');
});
await new Promise((ok) => fake.listen(8799, ok));
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ razorpay_key_id: 'rzp_test_smoke', razorpay_key_secret: 'wrong' }) });
const bad = await call(`/api/sites/${site.id}/razorpay/sync`, { method: 'POST', body: JSON.stringify({ days: 7 }) });
assert(bad.status === 400 && /rejected the API key/.test(bad.body.error), `wrong API key explained (got ${JSON.stringify(bad.body)}; is the server running with RAZORPAY_API_BASE=http://localhost:8799?)`);
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ razorpay_key_secret: 'sekret' }) });
const sync = await call(`/api/sites/${site.id}/razorpay/sync`, { method: 'POST', body: JSON.stringify({ days: 7 }) });
assert(sync.status === 200 && sync.body.imported === 1 && sync.body.payments === 3, `import: 1 new of 3 listed (got ${JSON.stringify(sync.body)})`);
assert((await customer(site.id)).some((c) => c.id === 'pay_Imported0001' && c.visitor_id === vid), 'imported payment attributed from its notes');

// ---- Dodo Payments: USD sales, converted to INR at the day's rate (the fake rate API says 90)
const dodoKey = crypto.randomBytes(24);
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ dodo_webhook_secret: 'whsec_' + dodoKey.toString('base64') }) });
assert((await call(`/api/sites/${site.id}`)).body.dodo_webhook_secret === '••••••••', 'Dodo secret is never sent back');
async function dodo(type, data, { sign = true, id = 'msg_' + crypto.randomUUID() } = {}) {
  const body = JSON.stringify({ business_id: 'bus_1', type, timestamp: new Date().toISOString(), data });
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.createHmac('sha256', dodoKey).update(`${id}.${ts}.${body}`).digest('base64');
  const res = await fetch(`${BASE}/api/webhooks/dodo/${site.id}`, {
    method: 'POST',
    headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': sign ? `v1,${sig}` : 'v1,bad' },
    body,
  });
  return { status: res.status, body: await res.json() };
}
const usd = (id, extra = {}) => ({
  payload_type: 'Payment', payment_id: id, total_amount: 1100, currency: 'USD', settlement_amount: 1100, settlement_currency: 'USD',
  created_at: new Date().toISOString(), customer: { customer_id: 'cus_' + id, email: `${id}@example.com`, name: 'Intl Buyer' },
  metadata: {}, product_cart: [{ product_id: 'pdt_mac', quantity: 1 }], ...extra,
});
const dv = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?utm_source=producthunt', r: '', vid: dv.v, sid: dv.s });
const withMeta = usd('pay_DodoUsd0001', { metadata: { gi_visitor_id: dv.v, gi_session_id: dv.s } });
assert((await dodo('payment.succeeded', withMeta, { sign: false })).status === 401, 'bad Dodo signature rejected');
const dodoDup = 'msg_dup_' + Date.now();
assert((await dodo('payment.succeeded', withMeta, { id: dodoDup })).body.result === 'payment', 'Dodo webhook accepted');
assert((await dodo('payment.succeeded', withMeta, { id: dodoDup })).body.duplicate === true, 'repeat Dodo delivery skipped');
const dodoPays = async (v) => (await call(`/api/sites/${site.id}/visitors/${v}`)).body.payments;
const dp = (await dodoPays(dv.v)).find((x) => x.id === 'pay_DodoUsd0001');
assert(
  dp && dp.amount === 99000 && dp.currency === 'INR' && dp.orig_amount === 1100 && dp.orig_currency === 'USD' && dp.provider === 'dodo',
  `$11 stored as ₹990, original kept (got ${dp?.amount} ${dp?.currency}, paid ${dp?.orig_amount} ${dp?.orig_currency})`,
);
const dpc = (await customer(site.id)).find((x) => x.id === 'pay_DodoUsd0001');
assert(dpc.matched_by === 'metadata' && dpc.source === 'Product Hunt', 'Dodo payment credited to Product Hunt through its metadata');

// No metadata (a JavaScript redirect that wasn't tagged): the return page still links it
const dr = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/', r: 'https://www.reddit.com/', vid: dr.v, sid: dr.s });
await dodo('payment.succeeded', usd('pay_DodoReturn01'));
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?paid=1&payment_id=pay_DodoReturn01&status=succeeded', r: 'https://checkout.dodopayments.com/', vid: dr.v, sid: dr.s });
const dc = (await customer(site.id)).find((x) => x.id === 'pay_DodoReturn01');
assert(dc.visitor_id === dr.v && dc.matched_by === 'return_page' && dc.source === 'Reddit', 'Dodo return page (?payment_id=) links the payment');

// A USD refund uses the payment's own rate
await dodo('refund.succeeded', { payment_id: 'pay_DodoUsd0001', refund_id: 'ref_Dodo0001', amount: 1100, currency: 'USD', created_at: new Date().toISOString() });
const rf = (await dodoPays(dv.v)).find((x) => x.id === 'ref_Dodo0001');
assert(rf && rf.amount === -99000 && rf.orig_amount === -1100 && rf.kind === 'refund', `Dodo USD refund: ${rf?.amount} (${rf?.orig_amount} USD)`);
assert((await dodo('refund.succeeded', { payment_id: 'pay_NeverSeen01', refund_id: 'ref_x', amount: 500, currency: 'USD' })).body.result === 'ignored: unknown payment', 'refund of an unknown payment ignored');

// One Dodo account, several products: only this site's count
const prod = (await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ dodo_product_ids: 'pdt_other, not-a-product' }) })).body;
assert(prod.dodo_product_ids === 'pdt_other', 'product ids cleaned');
assert((await dodo('payment.succeeded', usd('pay_DodoOther01'))).body.result === 'ignored: another product', "another product's payment is ignored");
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ dodo_product_ids: '' }) });

for (const p of ['today', 'yesterday', '24h', '48h', '7d', '30d', '90d', '12m', 'all']) {
  const res = await call(`/api/sites/${site.id}/overview?period=${p}`);
  assert(res.status === 200 && res.body.series.length > 0, `period ${p} (${res.body.series.length} buckets, ${res.body.range.granularity})`);
}
for (const g of ['hour', 'day', 'week', 'month']) {
  const res = await call(`/api/sites/${site.id}/overview?period=30d&granularity=${g}`);
  assert(res.status === 200, `granularity ${g} -> ${res.body.range.granularity}`);
}

// ---- Phase A: engagement, events, client revenue, hash routes, retention, export
const ea = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/guide', r: '', vid: ea.v, sid: ea.s });
await event(site.id, { t: 'ping', u: 'https://smoke-test.in/guide', d: 30000, s: 40, vid: ea.v, sid: ea.s });
await event(site.id, { t: 'ping', u: 'https://smoke-test.in/guide', d: 15000, s: 85, vid: ea.v, sid: ea.s });
const guide = (await call(`/api/sites/${site.id}/breakdown?period=today&dim=page`)).body.find((x) => x.label === '/guide');
assert(guide && guide.time === 45000 && guide.scroll === 85, `time on page 45s and scroll 85% (got ${guide?.time}, ${guide?.scroll})`);
await event(site.id, { t: 'goal', u: 'https://smoke-test.in/guide', n: 'signup', p: { plan: 'pro', seats: 3, junk: { x: 1 }, long: 'y'.repeat(900) }, vid: ea.v, sid: ea.s });
await event(site.id, { t: 'goal', u: 'https://smoke-test.in/guide', n: 'signup', p: { plan: 'free' }, vid: fresh().v, sid: fresh().s });
const ev = (await call(`/api/sites/${site.id}/event?period=today&name=signup`)).body;
assert(ev.props.plan?.length === 2 && ev.props.seats?.[0]?.value === '3' && !ev.props.junk && ev.props.long?.[0]?.value.length === 500, 'event properties broken down by value (nested dropped, long cut)');
assert(ev.series.reduce((n, b) => n + b.completions, 0) === 2, 'event completions over time');
await event(site.id, { t: 'revenue', u: 'https://smoke-test.in/thanks', n: 'INR', p: { amount: 29900, id: 'web_order_1' }, vid: ea.v, sid: ea.s });
await event(site.id, { t: 'revenue', u: 'https://smoke-test.in/thanks', n: 'INR', p: { amount: 29900, id: 'web_order_1' }, vid: ea.v, sid: ea.s });
await event(site.id, { t: 'revenue', u: 'https://smoke-test.in/thanks', n: 'INR', p: { amount: -5 }, vid: ea.v, sid: ea.s });
const clientPays = (await call(`/api/sites/${site.id}/visitors/${ea.v}`)).body.payments;
assert(clientPays.length === 1 && clientPays[0].amount === 29900 && clientPays[0].verified === false && clientPays[0].provider === 'client', 'browser-reported revenue stored once, marked unverified');
const hv = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/app/#/billing', hp: '#/billing', r: '', vid: hv.v, sid: hv.s });
assert((await call(`/api/sites/${site.id}/breakdown?period=today&dim=page`)).body.some((x) => x.label === '/app#/billing'), 'hash routes are pages');
const ret = (await call(`/api/sites/${site.id}/retention?period=30d&unit=week`)).body;
assert(ret.cohorts.length >= 1 && ret.cohorts[0].size > 0 && ret.cohorts[0].retained[0] === ret.cohorts[0].size, `retention cohorts (${ret.cohorts[0]?.size} in the first)`);
const csv = await fetch(`${BASE}/api/sites/${site.id}/export?type=payments&period=today`, { headers: { cookie: cookieHeader(), 'user-agent': OWNER_UA } });
const csvText = await csv.text();
assert(csv.headers.get('content-type')?.startsWith('text/csv') && csvText.startsWith('ts,id,provider') && csvText.includes('client:web_order_1'), 'payments CSV export');
assert((await fetch(`${BASE}/api/sites/${site.id}/export?type=events&period=today`)).status === 401, 'export needs sign-in');
for (const path of ['events', 'retention', 'ai']) assert((await fetch(`${BASE}/site/${site.id}/${path}`)).status === 200, `/site/…/${path} page`);

// ---- Phase B: web vitals, errors, uptime and status page
const vv = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/fast', r: '', vid: vv.v, sid: vv.s });
for (const [lcp, cls] of [[1200, 0.02], [2000, 0.05], [5000, 0.4], [2400, 0.08]]) {
  await event(site.id, { t: 'vitals', u: 'https://smoke-test.in/fast', p: { lcp, cls, inp: 120, fcp: 800, ttfb: 300 }, vid: vv.v, sid: vv.s });
}
const vit = (await call(`/api/sites/${site.id}/vitals?period=today`)).body;
assert(vit.samples === 4 && vit.p75.lcp === 3050 && vit.bands.lcp.good === 3 && vit.bands.lcp.poor === 1 && vit.pages[0].path === '/fast', `vitals p75 LCP ${vit.p75.lcp} ms, 3 good / 1 poor`);
const err = (stack) => event(site.id, { t: 'error', u: 'https://smoke-test.in/app', n: "Cannot read properties of undefined (reading 'plan')", p: { stack }, vid: vv.v, sid: vv.s });
await err('TypeError\n    at f (https://smoke-test.in/assets/index-AAAA1111.js:10:5)');
await err('TypeError\n    at f (https://smoke-test.in/assets/index-BBBB2222.js:12:9)');
let errs = (await call(`/api/sites/${site.id}/errors?period=today`)).body;
assert(errs.total === 2 && errs.groups.length === 1 && errs.groups[0].n === 2, 'errors from two deploys are one group');
const gid = errs.groups[0].id;
assert((await call(`/api/sites/${site.id}/errors/${gid}?period=today`)).body.samples[0].stack.includes('BBBB2222'), 'error detail with the latest stack');
await call(`/api/sites/${site.id}/errors/${gid}/resolve`, { method: 'POST', body: JSON.stringify({ resolved: true }) });
assert((await call(`/api/sites/${site.id}/errors?period=today`)).body.groups[0].resolved_at > 0, 'error marked resolved');
await err('TypeError\n    at f (https://smoke-test.in/assets/index-CCCC3333.js:1:1)');
assert((await call(`/api/sites/${site.id}/errors?period=today`)).body.groups[0].resolved_at === null, 'a resolved error that happens again reopens');

let upStatus = 200;
const target = http.createServer((req, res) => res.writeHead(upStatus, { 'content-type': 'text/html' }).end(upStatus === 200 ? '<h1>Pricing</h1>' : 'oops'));
await new Promise((ok) => target.listen(8798, ok));
const mon = (await call(`/api/sites/${site.id}/monitors`, { method: 'POST', body: JSON.stringify({ name: 'Smoke home', url: 'http://localhost:8798/', keyword: 'Pricing' }) })).body;
assert(mon.id && mon.interval_s === 60, 'monitor created');
const checkNow = () => call(`/api/sites/${site.id}/monitors/${mon.id}/check`, { method: 'POST' });
assert((await checkNow()).body.ok === true, 'first check: up');
upStatus = 500;
assert((await checkNow()).body.error === 'HTTP 500', 'failed check reports why');
let summary = (await call(`/api/sites/${site.id}/monitors`)).body;
assert(summary.monitors[0].status === 'up', 'one failed check is not an outage yet');
await checkNow();
summary = (await call(`/api/sites/${site.id}/monitors`)).body;
assert(summary.monitors[0].status === 'down' && summary.incidents[0]?.ended_at === null, 'two failed checks: down, incident open');
upStatus = 200;
await checkNow();
summary = (await call(`/api/sites/${site.id}/monitors`)).body;
assert(summary.monitors[0].status === 'up' && summary.incidents[0].ended_at > 0, 'back up: incident closed');
assert(summary.monitors[0].days.length === 90 && summary.monitors[0].days[89].total === 4 && summary.monitors[0].days[89].failed === 2, 'today in the 90-day bars: 4 checks, 2 failed');
assert((await fetch(`${BASE}/api/public/status/${site.id}`)).status === 404, 'status page off by default');
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ status_page: true }) });
const pubStatus = await (await fetch(`${BASE}/api/public/status/${site.id}`)).json();
assert(pubStatus.monitors[0].name === 'Smoke home' && pubStatus.monitors[0].url === undefined && pubStatus.incidents[0].cause === undefined, 'public status page: names and history, no URLs or causes');
assert((await fetch(`${BASE}/status/${site.id}`)).status === 200, '/status/… page');

// ---- Phase C: alerts and email reports
const settle = () => new Promise((ok) => setTimeout(ok, 700));
let al = (await call(`/api/sites/${site.id}/alerts`)).body;
assert(al.rules.find((r) => r.kind === 'payment').enabled && !al.rules.find((r) => r.kind === 'drop').enabled, 'alert rules start with sensible defaults');
assert(al.email_configured, 'email set up (is the server running with EMAIL_API_BASE, RESEND_API_KEY and EMAIL_FROM?)');
assert((await call(`/api/sites/${site.id}/alerts/channels`, { method: 'POST', body: JSON.stringify({ kind: 'slack', config: { url: 'https://example.com/x' } }) })).status === 400, 'a Slack channel needs a Slack webhook URL');
const hookSecret = 'hooksecret123';
const ch = (await call(`/api/sites/${site.id}/alerts/channels`, { method: 'POST', body: JSON.stringify({ kind: 'webhook', name: 'Ops', config: { url: 'http://localhost:8799/hook', secret: hookSecret } }) })).body;
assert(ch.id && ch.config.secret === '••••••••', 'webhook channel added, secret hidden');
const mail = (await call(`/api/sites/${site.id}/alerts/channels`, { method: 'POST', body: JSON.stringify({ kind: 'email', config: { to: 'owner@smoke.test' } }) })).body;
assert(mail.id, 'email channel added');
const test = await call(`/api/sites/${site.id}/alerts/channels/${ch.id}/test`, { method: 'POST' });
assert(test.body.ok && hooks.at(-1).json.event === 'test', 'test alert delivered');
const h0 = hooks.at(-1);
assert(h0.headers['x-gi-signature'] === crypto.createHmac('sha256', hookSecret).update(h0.body).digest('hex'), 'webhook alerts are signed');

hooks.length = 0;
emails.length = 0;
const av = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?utm_campaign=alerts-test', r: 'https://www.youtube.com/', vid: av.v, sid: av.s });
await rzp('payment.captured', { payment: { entity: payment('pay_Alert0000001', { amount: 129900, notes: { gi_visitor_id: av.v, gi_session_id: av.s }, email: 'meera@x.in' }) } });
await settle();
const payHook = hooks.find((h) => h.json.event === 'payment');
assert(payHook && /Payment received: ₹1,299/.test(payHook.json.title) && /YouTube/.test(payHook.json.text) && /alerts-test/.test(payHook.json.text), `payment alert with source and campaign: "${payHook?.json.title} / ${payHook?.json.text}"`);
assert(emails.some((e) => e.auth === 'Bearer re_smoke' && /Payment received/.test(e.subject) && e.to.includes('owner@smoke.test')), 'payment alert emailed');
await rzp('payment.captured', { payment: { entity: payment('pay_Alert0000001', { amount: 129900 }) } }, { eventId: 'evt_other_id_1' });
await settle();
assert(hooks.filter((h) => h.json.event === 'payment').length === 1, 'the same payment arriving again does not alert twice');
await call(`/api/sites/${site.id}/alerts/rules/payment`, { method: 'PATCH', body: JSON.stringify({ threshold: 2000 }) });
await rzp('payment.captured', { payment: { entity: payment('pay_Alert0000002', { amount: 49900 }) } });
await settle();
assert(hooks.filter((h) => h.json.event === 'payment').length === 1, 'payments under the threshold do not alert');
await rzp('payment.captured', { payment: { entity: payment('pay_Alert0000003') } }, { sign: false });
await settle();
assert(hooks.some((h) => h.json.event === 'webhook' && /Razorpay webhook rejected/.test(h.json.title)), 'rejected webhook alerts');
await rzp('payment.captured', { payment: { entity: payment('pay_Alert0000004') } }, { sign: false });
await settle();
assert(hooks.filter((h) => h.json.event === 'webhook').length === 1, 'cooldown: a second rejection does not alert again');
await event(site.id, { t: 'error', u: 'https://smoke-test.in/checkout', n: 'ReferenceError: Razorpay is not defined', p: { stack: 'ReferenceError\n    at pay (https://smoke-test.in/assets/app.js:3:1)' }, vid: av.v, sid: av.s });
await settle();
assert(hooks.some((h) => h.json.event === 'error' && /Razorpay is not defined/.test(h.json.text)), 'new JavaScript error alerts');
upStatus = 500;
await checkNow();
await checkNow();
await settle();
assert(hooks.some((h) => h.json.event === 'down' && /Smoke home is down/.test(h.json.title) && /HTTP 500/.test(h.json.text)), 'downtime alerts with the cause');
upStatus = 200;
await checkNow();
await settle();
assert(hooks.some((h) => h.json.event === 'down' && /back up/.test(h.json.title)), 'recovery alerts');
al = (await call(`/api/sites/${site.id}/alerts`)).body;
assert(al.log.length >= 5 && al.log.every((l) => l.delivered.every((d) => d.ok)), `alert history logged (${al.log.length})`);
await call(`/api/sites/${site.id}/alerts/channels/${ch.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) });
hooks.length = 0;
await event(site.id, { t: 'error', u: 'https://smoke-test.in/checkout', n: 'TypeError: another one', p: { stack: 'TypeError\n    at x (https://smoke-test.in/assets/app.js:9:1)' }, vid: av.v, sid: av.s });
await settle();
assert(hooks.length === 0, 'a switched-off channel gets nothing');

assert((await call(`/api/sites/${site.id}/reports`, { method: 'POST', body: JSON.stringify({ email: 'nope', frequency: 'weekly' }) })).status === 400, 'report subscription needs an email');
await call(`/api/sites/${site.id}/reports`, { method: 'POST', body: JSON.stringify({ email: 'Owner@Smoke.test', frequency: 'weekly' }) });
assert((await call(`/api/sites/${site.id}/alerts`)).body.reports[0].email === 'owner@smoke.test', 'weekly report subscription');
emails.length = 0;
const pre = await call(`/api/sites/${site.id}/reports/preview`, { method: 'POST', body: JSON.stringify({ email: 'owner@smoke.test', frequency: 'monthly' }) });
assert(pre.status === 200 && /\[Preview\] smoke-test\.in: \w+ \d{4}$/.test(emails[0]?.subject) && /Visitors/.test(emails[0].html) && /Revenue: /.test(emails[0].text), `report preview emailed: "${emails[0]?.subject}"`);
await call(`/api/sites/${site.id}/reports?email=owner@smoke.test&frequency=weekly`, { method: 'DELETE' });
assert((await call(`/api/sites/${site.id}/alerts`)).body.reports.length === 0, 'unsubscribed');
target.close();

// ---- Phase D: read API, MCP server, Ask AI
assert((await fetch(`${BASE}/api/v1/sites`)).status === 401, 'read API needs a key');
const keyRes = (await call('/api/keys', { method: 'POST', body: JSON.stringify({ name: 'Smoke', site_id: site.id }) })).body;
assert(/^gi_[\w-]{30,}$/.test(keyRes.key), 'API key created');
assert(!JSON.stringify((await call('/api/keys')).body).includes(keyRes.key), 'the key itself is never listed again');
const v1 = (path, init = {}) => fetch(`${BASE}/api/v1${path}`, { ...init, headers: { authorization: `Bearer ${keyRes.key}`, ...(init.headers ?? {}) } });
const v1sites = await (await v1('/sites')).json();
assert(v1sites.length === 1 && v1sites[0].domain === 'smoke-test.in', 'a key for one site sees only that site');
const v1stats = await (await v1('/sites/smoke-test.in/stats?period=today')).json();
const dashStats = (await call(`/api/sites/${site.id}/overview?period=today`)).body;
assert(v1stats.current.visitors === dashStats.current.visitors && v1stats.current.revenue === dashStats.current.revenue / 100, `API stats match the dashboard, money in rupees (${v1stats.current.revenue})`);
const v1src = await (await v1(`/sites/${site.id}/breakdown?dimension=source&period=today&limit=3`)).json();
assert(v1src.rows.length > 0 && v1src.rows.length <= 3, 'API breakdown by source');
assert((await v1('/sites/smoke-test.in/breakdown')).status === 400, 'missing parameters explained');
assert((await v1('/sites/someone-else.com/stats')).status === 404, 'other sites are out of reach');

const rpc = async (method, params, id = 1) => (await fetch(`${BASE}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${keyRes.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json();
const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
assert(init.result.protocolVersion === '2025-06-18' && init.result.capabilities.tools, 'MCP initialize');
const notif = await fetch(`${BASE}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${keyRes.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
assert(notif.status === 202, 'MCP notifications accepted');
const tl = await rpc('tools/list', {});
assert(tl.result.tools.some((t) => t.name === 'get_stats' && t.inputSchema.required.includes('site')) && tl.result.tools.some((t) => t.name === 'list_sites'), `MCP lists ${tl.result.tools.length} tools`);
const mcpStats = await rpc('tools/call', { name: 'get_stats', arguments: { site: 'smoke-test.in', period: 'today' } });
assert(JSON.parse(mcpStats.result.content[0].text).current.visitors === dashStats.current.visitors, 'MCP get_stats answers from real data');
const mcpBad = await rpc('tools/call', { name: 'get_stats', arguments: { site: 'other.com' } });
assert(mcpBad.result.isError === true, 'MCP refuses sites outside the key');

const askStatus = (await call(`/api/sites/${site.id}/ask`)).body;
assert(askStatus.configured, 'Ask AI set up (is the server running with ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL=http://localhost:8799/anthropic?)');
const a1 = await call(`/api/sites/${site.id}/ask`, { method: 'POST', body: JSON.stringify({ question: 'How many visitors today?' }) });
assert(a1.status === 200 && a1.body.answer.includes(`${dashStats.current.visitors} visitors`), `Ask AI answers with a tool call: "${a1.body.answer?.split('\n')[0]}"`);
const first = claudeReqs.at(-2).body;
assert(first.model === 'claude-opus-5-5' && first.thinking.type === 'adaptive' && first.output_config.effort === 'medium' && first.fallbacks === 'default', 'Opus 5.5, adaptive thinking, medium effort, refusal fallback');
assert(String(claudeReqs.at(-2).headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'), 'fallback beta header sent');
assert(first.system[0].cache_control && !JSON.stringify(first.system).includes('smoke-test.in'), 'system prompt is fixed and cached; the site goes with the question');
assert(!JSON.stringify(claudeReqs.at(-1).body).includes('Priya'), 'no visitor names reach the model');
const before2 = claudeReqs.length;
const a2 = await call(`/api/sites/${site.id}/ask`, { method: 'POST', body: JSON.stringify({ question: 'And yesterday?', conversation: a1.body.conversation }) });
assert(a2.status === 200 && a2.body.conversation === a1.body.conversation, 'follow-up question in the same conversation');
const prevTurn = claudeReqs[before2 - 1].body.messages;
const followMsgs = claudeReqs[before2].body.messages;
assert(JSON.stringify(followMsgs.slice(0, prevTurn.length)) === JSON.stringify(prevTurn) && followMsgs[prevTurn.length].role === 'assistant' && followMsgs[prevTurn.length].content[0].signature, 'earlier turns sent back unchanged, thinking blocks included');
const conv = (await call(`/api/sites/${site.id}/ask/${a1.body.conversation}`)).body;
assert(conv.messages.length === 4 && conv.messages[0].text === 'How many visitors today?', 'conversation shown as questions and answers');
await call(`/api/keys/${keyRes.id}`, { method: 'DELETE' });
assert((await v1('/sites')).status === 401, 'deleted key stops working');

// ---- Phase E: other payment providers (Stripe end to end)
const stripeSecret = 'whsec_' + crypto.randomBytes(16).toString('hex');
assert((await call(`/api/sites/${site.id}/providers/stripe`, { method: 'PUT', body: JSON.stringify({ secret: stripeSecret }) })).status === 200, 'Stripe connected');
const provs = (await call(`/api/sites/${site.id}/providers`)).body;
assert(provs.length >= 12 && provs.find((x) => x.id === 'stripe').connected && !JSON.stringify(provs).includes(stripeSecret), 'providers listed; the secret never comes back');
const sv = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?utm_campaign=stripe-test', r: 'https://news.ycombinator.com/', vid: sv.v, sid: sv.s });
const stripeHook = async (evt, sign = true) => {
  const body = JSON.stringify(evt);
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', sign ? stripeSecret : 'whsec_wrong').update(`${t}.${body}`).digest('hex');
  const res = await fetch(`${BASE}/api/webhooks/stripe/${site.id}`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` }, body });
  return { status: res.status, body: await res.json() };
};
const checkoutEvt = { id: 'evt_1', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000), data: { object: { id: 'cs_smoke_1', object: 'checkout.session', payment_status: 'paid', amount_total: 2000, currency: 'usd', payment_intent: 'pi_smoke_1', client_reference_id: sv.v, customer_details: { email: 'stripe@buyer.com', name: 'Stripe Buyer' }, payment_method_types: ['card'] } } };
assert((await stripeHook(checkoutEvt, false)).status === 401, 'Stripe webhook with a bad signature rejected');
const sh = await stripeHook(checkoutEvt);
assert(sh.status === 200 && sh.body.result === 'payment', 'Stripe checkout recorded');
const stripePay = (await customer(site.id)).find((c) => c.id === 'pi_smoke_1');
assert(stripePay && stripePay.visitor_id === sv.v && stripePay.matched_by === 'metadata' && stripePay.orig_currency === 'USD' && stripePay.amount === 180000 && stripePay.source === 'Hacker News', `Stripe payment linked to its visit and converted ($20 → ₹${stripePay?.amount / 100}, from ${stripePay?.source})`);
await stripeHook({ id: 'evt_2', type: 'charge.refunded', created: Math.floor(Date.now() / 1000), data: { object: { id: 'ch_1', payment_intent: 'pi_smoke_1', currency: 'usd', amount_refunded: 2000, refunds: { data: [{ id: 're_1', amount: 2000, created: Math.floor(Date.now() / 1000) }] } } } });
assert((await dodoPays(sv.v)).some((c) => c.id === 're_1' && c.amount === -180000), 'Stripe refund recorded at the payment’s rate');
fake.close();

// ---- Features merged from Open Analytics
const who = (await call('/api/auth/me')).body;
assert(who.loggedIn && who.user.admin && who.user.email === EMAIL.toLowerCase() && who.hosted === false, 'auth/me describes the owner');
const act = (await call('/api/auth/activity')).body;
assert(act.attempts[0]?.ok === true && act.limits.maxFailures === 5 && /x\.x$|…$/.test(act.attempts[0].network), 'sign-in activity, with masked networks');
const spark = (await call('/api/sites-overview?period=24h')).body.find((x) => x.id === site.id);
assert(spark && spark.series.length === 24 && spark.visitors > 0 && spark.revenue > 0, `sparkline for the websites page (${spark?.visitors} visitors)`);

// Live globe: a visitor from Mumbai shows up with city-level coordinates
const live = crypto.randomUUID();
await fetch(BASE + '/api/event', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua, 'x-forwarded-for': '49.36.0.1' }, body: JSON.stringify({ w: site.id, t: 'pageview', u: 'https://smoke-test.in/live', vid: live, sid: live }) });
const rt = (await call(`/api/sites/${site.id}/realtime`)).body;
const dot = rt.visitors.find((v) => v.visitor_id === live);
assert(dot && dot.country === 'IN' && typeof dot.lat === 'number' && Math.abs(dot.lat - 19) < 1, `live map: visitor at ${dot?.city} (${dot?.lat}, ${dot?.lon})`);
assert(rt.feed.some((f) => f.type === 'payment') && rt.feed.some((f) => f.type === 'pageview'), 'live feed has pageviews and payments');

// AI crawlers: reported by the site's server, or seen by the script (crawlers that run JavaScript)
const crawl = (body) => fetch(BASE + '/api/v1/crawls', { method: 'POST', headers: { authorization: `Bearer ${site.api_key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
assert((await crawl({ user_agent: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)', path: '/pricing' })).crawler === 'OpenAI', 'GPTBot crawl recorded');
assert((await crawl({ user_agent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0)', url: 'https://smoke-test.in/blog?x=1' })).kind === 'answers', 'ChatGPT answer fetch recorded');
assert((await crawl({ user_agent: ua, path: '/' })).recorded === false, 'ordinary browsers are not crawls');
const visitorsBefore = (await call(`/api/sites/${site.id}/overview?period=today`)).body.current.visitors;
await fetch(BASE + '/api/event', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }, body: JSON.stringify({ w: site.id, t: 'pageview', u: 'https://smoke-test.in/features', vid: crypto.randomUUID(), sid: crypto.randomUUID() }) });
await new Promise((ok) => setTimeout(ok, 200));
const cr = (await call(`/api/sites/${site.id}/crawls?period=today&kind=answers`)).body;
// indexing: this Googlebot, plus the one from "bots silently dropped" at the start
assert(cr.totals.training === 1 && cr.totals.answers === 1 && cr.totals.indexing === 2 && cr.pages[0]?.path === '/blog', `crawler panel: ${JSON.stringify(cr.totals)}`);
assert((await call(`/api/sites/${site.id}/overview?period=today`)).body.current.visitors === visitorsBefore, 'Googlebot running the script is a crawl, not a visitor');

// Public read-only dashboard
assert((await fetch(`${BASE}/api/public/sites/${site.id}/overview?period=today`)).status === 404, 'private site is not public');
assert((await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ public: 1 }) })).body.public === 1, 'site made public');
const ownerView = (await call(`/api/sites/${site.id}/overview?period=today`)).body.current;
const pub = await fetch(`${BASE}/api/public/sites/${site.id}/overview?period=today`);
assert(pub.status === 200 && (await pub.json()).current.revenue === ownerView.revenue, 'public overview works without login');
const pubLive = await (await fetch(`${BASE}/api/public/sites/${site.id}/realtime`)).json();
assert(pubLive.visitors.every((v) => v.name === undefined && v.email === undefined && v.spent === undefined) && pubLive.feed.every((f) => f.type !== 'payment'), 'public live map hides names and payments');
assert((await fetch(`${BASE}/api/public/sites/${site.id}/customers?period=today`)).status === 404, 'no customer list in public');
assert((await (await fetch(`${BASE}/api/public/sites`)).json()).some((x) => x.id === site.id && x.api_key === undefined), 'public site list (no keys)');

// ---- Privacy options (Phase G)
// Masking: what's stored is masked, and a later payment still matches the identify()'d visitor by email.
assert((await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ mask_pii: true }) })).body.mask_pii === true, 'mask buyer emails and phones');
const maskedRows = await customer(site.id);
assert(maskedRows.length > 3 && maskedRows.every((c) => [c.email, c.pay_email].every((e) => !e || / ·[0-9a-f]{10}$/.test(e))), 'stored emails are masked');
const mk = fresh();
await event(site.id, { t: 'pageview', u: 'https://smoke-test.in/?ref=masked-test', r: '', vid: mk.v, sid: mk.s });
await event(site.id, { t: 'identify', u: 'https://smoke-test.in/', p: { email: 'Masked.Buyer@Example.com', phone: '98765 00001' }, vid: mk.v, sid: mk.s });
await captured(noNotes('pay_Masked000001', { email: 'masked.buyer@example.com' }));
const cm = (await customer(site.id)).find((c) => c.id === 'pay_Masked000001');
assert(cm.visitor_id === mk.v && cm.matched_by === 'email' && /^m\*\*\*@e\*\*\*\.com ·[0-9a-f]{10}$/.test(cm.pay_email) && cm.email === cm.pay_email, 'masked email still matches the buyer');
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ mask_pii: false }) });

// Cookieless: two page loads with different browser ids, same IP and browser, are one visitor and one visit.
assert((await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ cookieless: true }) })).body.cookieless === true, 'cookieless mode on');
const clUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.58 Safari/537.36';
const clEvent = (p) => fetch(BASE + '/api/event', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': clUa }, body: JSON.stringify({ w: site.id, vid: crypto.randomUUID(), sid: crypto.randomUUID(), ...p }) });
const ov0 = (await call(`/api/sites/${site.id}/overview?period=today`)).body.current;
assert((await clEvent({ t: 'pageview', u: 'https://smoke-test.in/a', r: 'https://news.ycombinator.com/' })).status === 202, 'cookieless pageview accepted');
await clEvent({ t: 'pageview', u: 'https://smoke-test.in/b' });
await clEvent({ t: 'ping', u: 'https://smoke-test.in/b', d: 4000 });
const ov1 = (await call(`/api/sites/${site.id}/overview?period=today`)).body.current;
assert(ov1.visitors === ov0.visitors + 1 && ov1.sessions === ov0.sessions + 1 && ov1.pageviews === ov0.pageviews + 2, `cookieless: one visitor, one visit, two pageviews (got +${ov1.visitors - ov0.visitors}, +${ov1.sessions - ov0.sessions}, +${ov1.pageviews - ov0.pageviews})`);
await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ cookieless: false }) });
assert((await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ retention_months: 7 }) })).body.retention_months == null, 'only listed retention periods are accepted');
assert((await call(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ retention_months: 24 }) })).body.retention_months === 24, 'retention set to 2 years');

// ---- Import history from Plausible (Phase G)
const plausible = [
  { name: 'imported_visitors_20200101_20200102.csv', text: 'date,visitors,pageviews,bounces,visits,visit_duration\n2020-01-01,10,30,4,10,1200\n2020-01-02,5,5,5,5,0\n' },
  { name: 'imported_sources_20200101_20200102.csv', text: 'date,source,referrer,utm_source,utm_medium,utm_campaign,utm_content,utm_term,visitors,visits\n2020-01-01,Google,google.com,,,,,,5,6\n2020-01-01,Newsletter,,newsletter,email,jan-launch,,,3,3\n2020-01-01,Direct / None,,,,,,,1,1\n2020-01-02,Twitter,t.co,,,,,,5,5\n' },
  { name: 'imported_pages_20200101_20200102.csv', text: 'date,hostname,page,visits,visitors,pageviews\n2020-01-01,smoke-test.in,/,8,7,18\n2020-01-01,smoke-test.in,/pricing,4,4,12\n2020-01-02,smoke-test.in,/,5,5,5\n' },
  { name: 'imported_entry_pages_20200101_20200102.csv', text: 'date,entry_page,visitors,entrances\n2020-01-01,/,7,8\n2020-01-01,/pricing,2,2\n2020-01-02,/,5,5\n' },
  { name: 'imported_locations_20200101_20200102.csv', text: 'date,country,region,city,visitors,visits\n2020-01-01,IN,IN-DL,Delhi,7,7\n2020-01-01,US,,,3,3\n2020-01-02,IN,,,5,5\n' },
  { name: 'imported_devices_20200101_20200102.csv', text: 'date,device,visitors,visits\n2020-01-01,Mobile,6,6\n2020-01-01,Desktop,4,4\n' },
  { name: 'imported_custom_events_20200101_20200102.csv', text: 'date,name,link_url,path,visitors,events\n2020-01-01,Signup,,,2,2\n' },
];
const imp = await call(`/api/sites/${site.id}/imports`, { method: 'POST', body: JSON.stringify({ files: plausible }) });
assert(imp.status === 200 && imp.body.source === 'plausible' && imp.body.visits === 15 && imp.body.pageviews === 35, `Plausible import: 15 visits, 35 pageviews (got ${JSON.stringify(imp.body)})`);
const range = 'period=custom&from=2020-01-01&to=2020-01-02';
const io = (await call(`/api/sites/${site.id}/overview?${range}`)).body;
assert(io.current.sessions === 15 && io.current.pageviews === 35 && io.current.visitors === 15 && Math.abs(io.current.bounceRate - 9 / 15) < 0.001, `imported totals: 15 visits, 35 pageviews, 15 visitors, 9 bounces (got ${JSON.stringify(io.current)})`);
const bySource = Object.fromEntries((await call(`/api/sites/${site.id}/breakdown?dim=source&${range}`)).body.map((r) => [r.label, r.visitors]));
assert(bySource.Google === 6 && bySource.Newsletter === 3 && bySource.X === 5 && bySource['Direct/None'] === 1, `imported sources (got ${JSON.stringify(bySource)})`);
const byChannel = Object.fromEntries((await call(`/api/sites/${site.id}/breakdown?dim=channel&${range}`)).body.map((r) => [r.label, r.visitors]));
assert(byChannel['Organic Search'] === 6 && byChannel.Email === 3, `imported channels (got ${JSON.stringify(byChannel)})`);
const impPage = Object.fromEntries((await call(`/api/sites/${site.id}/breakdown?dim=page&${range}`)).body.map((r) => [r.label, r.pageviews]));
assert(impPage['/'] + impPage['/pricing'] === 35 && impPage['/pricing'] >= 10, `imported pages (got ${JSON.stringify(impPage)})`);
const byCountry = Object.fromEntries((await call(`/api/sites/${site.id}/breakdown?dim=country&${range}`)).body.map((r) => [r.label, r.visitors]));
assert(byCountry.IN === 12 && byCountry.US === 3, `imported countries (got ${JSON.stringify(byCountry)})`);
const again = await call(`/api/sites/${site.id}/imports`, { method: 'POST', body: JSON.stringify({ files: plausible }) });
assert(again.status === 400 && /already/.test(again.body.error), 'importing the same days twice is refused');
const ga4 = await call(`/api/sites/${site.id}/imports`, {
  method: 'POST',
  body: JSON.stringify({ files: [
    { name: 'totals.csv', text: '# ----\n# Free form 1\n# ----\n\nDate,Sessions,Total users,Views,Engaged sessions,Average session duration\nGrand total,7,6,12,4,30\n20191230,4,4,8,3,40\n20191231,3,3,4,1,10\n' },
    { name: 'country.csv', text: 'Date,Country,Sessions\n20191230,India,3\n20191230,United States,1\n20191231,India,3\n' },
  ] }),
});
assert(ga4.status === 200 && ga4.body.source === 'ga4' && ga4.body.visits === 7 && ga4.body.pageviews === 12, `GA4 import (got ${JSON.stringify(ga4.body)})`);
const gaCountry = Object.fromEntries((await call(`/api/sites/${site.id}/breakdown?dim=country&period=custom&from=2019-12-30&to=2019-12-31`)).body.map((r) => [r.label, r.visitors]));
assert(gaCountry.IN === 6 && gaCountry.US === 1, `GA4 country names become codes (got ${JSON.stringify(gaCountry)})`);
const allTime = (await call(`/api/sites/${site.id}/overview?period=all`)).body;
assert(allTime.range.from <= Date.parse('2019-12-30T00:00:00+05:30'), '"All time" reaches back to the imported history');
const imports = (await call(`/api/sites/${site.id}/imports`)).body;
assert(imports.length === 2, 'imports listed');
assert((await call(`/api/sites/${site.id}/imports/${imp.body.id}`, { method: 'DELETE' })).status === 200, 'import deleted');
assert((await call(`/api/sites/${site.id}/overview?${range}`)).body.current.sessions === 0, 'its visits are gone');

// ---- Team: viewers and admins (Phase H)
/** A second browser with its own cookies. */
function browser() {
  const own = new Map();
  return async (path, opts = {}) => {
    const res = await fetch(BASE + path, {
      ...opts,
      headers: { 'content-type': 'application/json', origin: BASE, 'user-agent': OWNER_UA, cookie: [...own].map(([k, v]) => `${k}=${v}`).join('; '), ...(opts.headers ?? {}) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [k, v] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (/max-age=0/i.test(c) || v === '') own.delete(k);
      else own.set(k, v);
    }
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  };
}
const other = (await call('/api/sites', { method: 'POST', body: JSON.stringify({ domain: 'other-smoke.in', name: 'Other' }) })).body;
const inv = await call('/api/team', { method: 'POST', body: JSON.stringify({ email: 'Viewer@Smoke.test', role: 'viewer', site_ids: [site.id] }) });
assert(inv.status === 200 && inv.body.user.status === 'invited' && /\/invite#[\w-]{40,}$/.test(inv.body.link), 'owner invites a viewer and gets a link');
assert((await call('/api/team', { method: 'POST', body: JSON.stringify({ email: 'viewer@smoke.test', role: 'viewer', site_ids: [site.id] }) })).status === 409, 'the same email cannot be invited twice');
const token = inv.body.link.split('#')[1];
const viewer = browser();
assert((await viewer('/api/invite/info', { method: 'POST', body: JSON.stringify({ token }) })).body.email === 'viewer@smoke.test', 'invite link shows who it is for');
assert((await viewer('/api/invite/accept', { method: 'POST', body: JSON.stringify({ token, name: 'Vee', password: 'short' }) })).status === 400, 'short passwords refused');
assert((await viewer('/api/invite/accept', { method: 'POST', body: JSON.stringify({ token, name: 'Vee', password: 'viewer-password-123' }) })).status === 200, 'viewer joins with a password');
assert((await viewer('/api/invite/accept', { method: 'POST', body: JSON.stringify({ token, password: 'another-password-1' }) })).status === 404, 'an invite link works once');
const vme = (await viewer('/api/auth/me')).body;
assert(vme.loggedIn && vme.user.role === 'viewer' && vme.user.admin === false && vme.user.site_ids.join() === site.id, 'viewer is signed in as a viewer');
const vSites = (await viewer('/api/sites')).body;
assert(vSites.length === 1 && vSites[0].id === site.id && vSites[0].api_key === undefined, 'viewer sees only their site, without its keys');
assert((await viewer(`/api/sites/${other.id}/overview?period=today`)).status === 404, "viewer can't open other sites");
assert((await viewer(`/api/sites/${site.id}/overview?period=today`)).status === 200, 'viewer reads the dashboard');
assert((await viewer(`/api/sites/${site.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Hacked' }) })).status === 403, "viewer can't change settings");
assert((await viewer(`/api/sites/${site.id}/providers`)).status === 403 && (await viewer(`/api/sites/${site.id}/alerts`)).status === 403, "viewer can't see payment connections or alert channels");
assert((await viewer('/api/sites', { method: 'POST', body: JSON.stringify({ domain: 'x-smoke.in' }) })).status === 403, "viewer can't add websites");
assert((await viewer('/api/team')).status === 403 && (await viewer('/api/keys')).status === 403 && (await viewer('/api/auth/activity')).status === 403, "viewer can't see the team, API keys or sign-in security");
// Signing in again later, with the member's own password
const viewer2 = browser();
assert((await viewer2('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'viewer@smoke.test', password: 'viewer-password-123' }) })).status === 200, 'viewer signs in with their password');
assert((await viewer2('/api/auth/password', { method: 'POST', body: JSON.stringify({ current: 'viewer-password-123', next: 'viewer-password-456' }) })).status === 200, 'viewer changes their password');
assert((await viewer2('/api/auth/me')).body.loggedIn === true && (await viewer('/api/auth/me')).body.loggedIn === false, 'the new password keeps this device and signs out the others');
// An admin: changes settings, but not the team or sign-in security
const adm = await call('/api/team', { method: 'POST', body: JSON.stringify({ email: 'admin@smoke.test', role: 'admin' }) });
const admin = browser();
await admin('/api/invite/accept', { method: 'POST', body: JSON.stringify({ token: adm.body.link.split('#')[1], password: 'admin-password-123' }) });
assert((await admin('/api/sites')).body.length >= 2, 'admin sees every site');
assert((await admin(`/api/sites/${other.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Other renamed' }) })).body.name === 'Other renamed', 'admin changes settings');
assert((await admin('/api/team')).status === 403 && (await admin('/api/auth/logout-all', { method: 'POST' })).status === 403, "admin can't manage the team or sign everyone out");
const team = (await call('/api/team')).body;
assert(team.length === 2 && team.every((m) => m.status === 'active'), 'owner sees both members as active');
const vid2 = team.find((m) => m.role === 'viewer').id;
assert((await call(`/api/team/${vid2}`, { method: 'PATCH', body: JSON.stringify({ site_ids: [other.id] }) })).body.site_ids.join() === other.id, 'owner changes a viewer’s sites');
assert((await viewer2(`/api/sites/${site.id}/overview?period=today`)).status === 404 && (await viewer2(`/api/sites/${other.id}/overview?period=today`)).status === 200, 'the change applies at once');
for (const m of team) await call(`/api/team/${m.id}`, { method: 'DELETE' });
assert((await viewer2('/api/auth/me')).body.loggedIn === false && (await admin('/api/sites')).status === 401, 'removed members are signed out');
await call(`/api/sites/${other.id}`, { method: 'DELETE' });

// Pages
const page = await fetch(BASE + '/admin-login');
assert(page.status === 200 && /script-src 'self'/.test(page.headers.get('content-security-policy') ?? '') && page.headers.get('x-robots-tag') === 'noindex', 'sign-in page served with a strict policy, kept out of search');
assert((await fetch(BASE + '/no-such-page')).status === 404, 'unknown pages are real 404s');

// The owner's own browser (the one using the dashboard) isn't counted as a visitor
const before = (await call(`/api/sites/${site.id}/overview?period=today`)).body.current.visitors;
const own = crypto.randomUUID();
await fetch(BASE + '/api/event', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': OWNER_UA }, body: JSON.stringify({ w: site.id, t: 'pageview', u: 'https://smoke-test.in/', vid: own, sid: own }) });
assert((await call(`/api/sites/${site.id}/overview?period=today`)).body.current.visitors === before, 'owner visits are not counted');

await call(`/api/sites/${site.id}`, { method: 'DELETE' });
assert((await call(`/api/sites/${site.id}`)).status === 404, 'site deleted');
assert(!(await (await fetch(`${BASE}/api/public/sites`)).json()).some((x) => x.id === site.id), 'a deleted site disappears from public view at once');

// Sign out everywhere: an old session cookie stops working
const oldSession = jar.get(sessionName);
assert((await call('/api/auth/logout-all', { method: 'POST' })).status === 200, 'sign out everywhere');
jar.set(sessionName, oldSession);
assert((await call('/api/auth/me')).body.loggedIn === false, 'old sessions are signed out');
console.log('\nAll smoke tests passed');
