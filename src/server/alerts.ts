/**
 * Alerts: payments, refunds, traffic spikes and drops, downtime, new errors and failing payment webhooks, sent to
 * email, Slack, Discord, Telegram or a signed webhook. Events arrive on the bus (bus.ts); spikes and drops are
 * checked every 5 minutes.
 */
import { createHmac } from 'node:crypto';
import { bus } from './bus';
import { db as defaultDb, type Db } from './db';
import { config, type Site } from './env';
import { randomId } from './lib/crypto';
import { emailConfigured, escapeHtml, sendEmail } from './lib/email';
import { currencyDecimals } from './payments';

export type ChannelKind = 'email' | 'slack' | 'discord' | 'telegram' | 'webhook';
export type RuleKind = 'payment' | 'refund' | 'spike' | 'drop' | 'down' | 'error' | 'webhook';

export interface Channel {
  id: string;
  site_id: string;
  kind: ChannelKind;
  name: string;
  config: Record<string, string>;
  enabled: boolean;
  last_sent_at: number | null;
  last_error: string | null;
  created_at: number;
}

export interface Rule {
  kind: RuleKind;
  enabled: boolean;
  threshold: number | null;
  cooldown_min: number;
  last_fired_at: number | null;
}

/** What each alert does, and its defaults. */
export const RULES: Record<RuleKind, { label: string; about: string; enabled: boolean; threshold: number | null; cooldown_min: number }> = {
  payment: { label: 'Payment received', about: 'Every payment, with the source that brought the buyer. Threshold: only payments of at least this amount.', enabled: true, threshold: 0, cooldown_min: 0 },
  refund: { label: 'Refund', about: 'Every refund.', enabled: true, threshold: null, cooldown_min: 0 },
  spike: { label: 'Traffic spike', about: 'Visitors in the last hour are this many times the usual for that hour (at least 20).', enabled: true, threshold: 3, cooldown_min: 360 },
  drop: { label: 'Traffic drop', about: 'Visitors in the last two hours fall below this share of the usual (when the usual is at least 20).', enabled: false, threshold: 0.3, cooldown_min: 360 },
  down: { label: 'Downtime', about: 'An uptime monitor goes down, and when it comes back.', enabled: true, threshold: null, cooldown_min: 0 },
  error: { label: 'New JavaScript error', about: 'An error that is new, or comes back after being marked resolved.', enabled: true, threshold: null, cooldown_min: 15 },
  webhook: { label: 'Payment webhook problem', about: 'Razorpay or Dodo webhooks rejected, or payments the hourly sync found that no webhook delivered.', enabled: true, threshold: null, cooldown_min: 360 },
};

// ---------- the dashboard's address, for links

let learnedUrl: string | null = null;
/** Called when the owner uses the dashboard, so alerts can link to it even without PUBLIC_URL. */
export function rememberOrigin(origin: string, db: Db = defaultDb) {
  if (config.publicUrl || learnedUrl === origin || !/^https?:\/\//.test(origin)) return;
  learnedUrl = origin;
  db.prepare("INSERT INTO auth_state (key, value) VALUES ('public_origin', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value")
    .bind(origin)
    .run()
    .catch(() => {});
}
async function dashboardUrl(db: Db) {
  if (config.publicUrl) return config.publicUrl;
  if (!learnedUrl) learnedUrl = (await db.prepare("SELECT value FROM auth_state WHERE key = 'public_origin'").first<{ value: string }>())?.value ?? null;
  return learnedUrl ?? '';
}

// ---------- channels

const SECRET_KEYS = ['url', 'token', 'secret'];
/** A channel as the browser sees it: destinations that are secrets are shortened. */
export function publicChannel(c: Channel) {
  const config = Object.fromEntries(
    Object.entries(c.config).map(([k, v]) => [k, SECRET_KEYS.includes(k) && v ? (k === 'url' ? v.replace(/^(https?:\/\/[^/]+\/).+(.{4})$/, '$1…$2') : '••••••••') : v]),
  );
  return { ...c, config };
}

function validateChannel(kind: unknown, cfg: Record<string, unknown>): { kind: ChannelKind; config: Record<string, string> } {
  const s = (k: string) => (typeof cfg[k] === 'string' ? (cfg[k] as string).trim() : '');
  const url = (prefix: RegExp, what: string) => {
    const u = s('url');
    if (!prefix.test(u)) throw new Error(`Paste the ${what}`);
    return u;
  };
  switch (kind) {
    case 'email': {
      const to = s('to')
        .split(/[,\s]+/)
        .filter(Boolean);
      if (!to.length || to.length > 10 || !to.every((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) throw new Error('Enter one or more email addresses, separated by commas');
      return { kind, config: { to: to.join(', ') } };
    }
    case 'slack':
      return { kind, config: { url: url(/^https:\/\/hooks\.slack\.com\/services\//, 'Slack incoming webhook URL (https://hooks.slack.com/services/…)') } };
    case 'discord':
      return { kind, config: { url: url(/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//, 'Discord webhook URL (https://discord.com/api/webhooks/…)') } };
    case 'telegram': {
      if (!/^\d+:[\w-]{30,}$/.test(s('token'))) throw new Error('Paste the bot token from @BotFather (123456:ABC…)');
      if (!/^-?\d+$|^@\w{4,}$/.test(s('chat_id'))) throw new Error('Enter the chat id (a number, or @channelname)');
      return { kind, config: { token: s('token'), chat_id: s('chat_id') } };
    }
    case 'webhook':
      return { kind, config: { url: url(/^https?:\/\/\S+$/, 'URL to send alerts to'), secret: s('secret') || randomId(16) } };
    default:
      throw new Error('Unknown channel type');
  }
}

export async function listChannels(db: Db, site: Site) {
  return (await db.prepare('SELECT * FROM alert_channels WHERE site_id = ? ORDER BY created_at').bind(site.id).all<Channel>()).results;
}

export async function createChannel(db: Db, site: Site, b: Record<string, unknown>) {
  const { kind, config: cfg } = validateChannel(b.kind, (b.config ?? {}) as Record<string, unknown>);
  if (kind === 'email' && !emailConfigured()) throw new Error('Email needs RESEND_API_KEY and EMAIL_FROM in the server settings first.');
  const c: Channel = {
    id: randomId(8),
    site_id: site.id,
    kind,
    name: (typeof b.name === 'string' && b.name.trim() ? b.name.trim() : kind[0].toUpperCase() + kind.slice(1)).slice(0, 60),
    config: cfg,
    enabled: true,
    last_sent_at: null,
    last_error: null,
    created_at: Date.now(),
  };
  await db
    .prepare('INSERT INTO alert_channels (id, site_id, kind, name, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, TRUE, ?)')
    .bind(c.id, site.id, c.kind, c.name, JSON.stringify(c.config), c.created_at)
    .run();
  return c;
}

export async function updateChannel(db: Db, site: Site, id: string, b: Record<string, unknown>) {
  const c = await db.prepare('SELECT * FROM alert_channels WHERE site_id = ? AND id = ?').bind(site.id, id).first<Channel>();
  if (!c) return null;
  if (typeof b.name === 'string' && b.name.trim()) c.name = b.name.trim().slice(0, 60);
  if (typeof b.enabled === 'boolean') c.enabled = b.enabled;
  await db.prepare('UPDATE alert_channels SET name = ?, enabled = ? WHERE id = ?').bind(c.name, c.enabled, id).run();
  return c;
}

export async function deleteChannel(db: Db, site: Site, id: string) {
  await db.prepare('DELETE FROM alert_channels WHERE site_id = ? AND id = ?').bind(site.id, id).run();
}

// ---------- rules

export async function listRules(db: Db, site: Site): Promise<Rule[]> {
  const rows = await db.prepare('SELECT * FROM alert_rules WHERE site_id = ?').bind(site.id).all<Rule & { site_id: string }>();
  const by = new Map(rows.results.map((r) => [r.kind, r]));
  return (Object.keys(RULES) as RuleKind[]).map((kind) => {
    const r = by.get(kind);
    const d = RULES[kind];
    return { kind, enabled: r?.enabled ?? d.enabled, threshold: r ? r.threshold : d.threshold, cooldown_min: r?.cooldown_min ?? d.cooldown_min, last_fired_at: r?.last_fired_at ?? null };
  });
}

export async function updateRule(db: Db, site: Site, kind: string, b: Record<string, unknown>) {
  if (!(kind in RULES)) return null;
  const cur = (await listRules(db, site)).find((r) => r.kind === kind)!;
  const next = { ...cur };
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
  if (b.threshold !== undefined && RULES[kind as RuleKind].threshold !== null) {
    const t = Number(b.threshold);
    if (!Number.isFinite(t) || t < 0) throw new Error('Enter a number');
    next.threshold = t;
  }
  if (b.cooldown_min !== undefined) next.cooldown_min = Math.max(0, Math.min(10_080, Math.round(Number(b.cooldown_min) || 0)));
  await db
    .prepare(
      `INSERT INTO alert_rules (site_id, kind, enabled, threshold, cooldown_min) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (site_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled, threshold = EXCLUDED.threshold, cooldown_min = EXCLUDED.cooldown_min`,
    )
    .bind(site.id, kind, next.enabled, next.threshold, next.cooldown_min)
    .run();
  return next;
}

// ---------- delivery

export interface AlertMessage {
  title: string;
  text: string;
  /** Path on the dashboard to link to, e.g. /site/abc/uptime */
  path?: string;
  data?: Record<string, unknown>;
}

async function deliver(c: Channel, kind: string, site: Site, msg: AlertMessage, link: string): Promise<string | null> {
  const lines = [msg.text, link ? `Open: ${link}` : ''].filter(Boolean).join('\n');
  const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 404 ? ' (the URL no longer exists)' : ''}`);
  };
  try {
    switch (c.kind) {
      case 'email': {
        const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#15171c">
<p style="font-size:17px;font-weight:600;margin:0 0 8px">${escapeHtml(msg.title)}</p>
<p style="margin:0 0 16px;white-space:pre-line">${escapeHtml(msg.text)}</p>
${link ? `<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" style="color:#3f5ce6">Open the dashboard</a></p>` : ''}
<p style="color:#99a0ad;font-size:12px;margin:24px 0 0">GI Tracker alert for ${escapeHtml(site.domain)}. Change alerts in Settings → Alerts.</p></div>`;
        const r = await sendEmail({ to: c.config.to.split(/,\s*/), subject: msg.title, html, text: `${msg.title}\n\n${lines}` });
        if (!r.ok) throw new Error(r.error);
        break;
      }
      case 'slack':
        await post(c.config.url, { text: `*${msg.title}*\n${msg.text}${link ? `\n<${link}|Open the dashboard>` : ''}` });
        break;
      case 'discord':
        await post(c.config.url, { content: `**${msg.title}**\n${lines}`.slice(0, 1900) });
        break;
      case 'telegram':
        await post(`https://api.telegram.org/bot${c.config.token}/sendMessage`, { chat_id: c.config.chat_id, text: `${msg.title}\n${lines}`, disable_web_page_preview: true });
        break;
      case 'webhook': {
        const body = JSON.stringify({ event: kind, site: { id: site.id, domain: site.domain }, title: msg.title, text: msg.text, url: link || null, data: msg.data ?? {}, ts: Date.now() });
        const sig = createHmac('sha256', c.config.secret).update(body).digest('hex');
        const res = await fetch(c.config.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-gi-signature': sig, 'x-gi-event': kind }, body, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        break;
      }
    }
    return null;
  } catch (e) {
    return (e as Error).message.slice(0, 300);
  }
}

/** Send to every enabled channel of the site and log it. Returns what happened per channel. */
export async function send(db: Db, site: Site, kind: string, msg: AlertMessage, only?: Channel[]) {
  const channels = only ?? (await listChannels(db, site)).filter((c) => c.enabled);
  const base = await dashboardUrl(db);
  const link = base ? base + (msg.path ?? `/site/${site.id}`) : '';
  const results = await Promise.all(
    channels.map(async (c) => {
      const error = await deliver(c, kind, site, msg, link);
      await db.prepare('UPDATE alert_channels SET last_sent_at = ?, last_error = ? WHERE id = ?').bind(error ? null : Date.now(), error, c.id).run();
      return { channel: c.id, name: c.name, kind: c.kind, ok: !error, error };
    }),
  );
  await db
    .prepare('INSERT INTO alert_log (site_id, kind, title, body, ts, delivered) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(site.id, kind, msg.title, msg.text, Date.now(), JSON.stringify(results))
    .run();
  return results;
}

/** Fire an alert if its rule is on and out of its cooldown. */
export async function fire(db: Db, site: Site, kind: RuleKind, msg: AlertMessage, check?: (rule: Rule) => boolean) {
  const rule = (await listRules(db, site)).find((r) => r.kind === kind)!;
  if (!rule.enabled || (check && !check(rule))) return null;
  const channels = (await listChannels(db, site)).filter((c) => c.enabled);
  if (!channels.length) return null;
  const now = Date.now();
  // Claim the cooldown atomically, so two events at the same moment send one alert.
  const claimed = await db
    .prepare(
      `INSERT INTO alert_rules (site_id, kind, enabled, threshold, cooldown_min, last_fired_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (site_id, kind) DO UPDATE SET last_fired_at = EXCLUDED.last_fired_at
         WHERE alert_rules.last_fired_at IS NULL OR alert_rules.last_fired_at <= ?
       RETURNING kind`,
    )
    .bind(site.id, kind, rule.enabled, rule.threshold, rule.cooldown_min, now, now - rule.cooldown_min * 60_000)
    .first();
  if (!claimed) return null;
  return send(db, site, kind, msg, channels);
}

export async function alertLog(db: Db, site: Site) {
  return (await db.prepare('SELECT * FROM alert_log WHERE site_id = ? ORDER BY ts DESC LIMIT 50').bind(site.id).all()).results;
}

// ---------- messages

function money(minor: number, currency: string) {
  const d = currencyDecimals(currency);
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: d }).format(minor / 10 ** d);
  } catch {
    return `${(minor / 10 ** d).toFixed(d)} ${currency}`;
  }
}

const duration = (ms: number) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)} days`;
};

export interface PaymentEvent {
  id: string;
  amount: number;
  currency: string;
  provider: string;
  method: string | null;
  visitorId: string | null;
  sessionId: string | null;
  renewal: boolean;
  verified: boolean;
  name: string | null;
  email: string | null;
  orig: { amount: number; currency: string } | null;
}

const PROVIDERS: Record<string, string> = { razorpay: 'Razorpay', dodo: 'Dodo Payments', api: 'the payments API', client: 'the page (unverified)' };

export async function paymentMessage(db: Db, site: Site, p: PaymentEvent, refund = false): Promise<AlertMessage> {
  const s = p.sessionId
    ? await db.prepare('SELECT source, channel, utm_campaign, ref, country, city FROM sessions WHERE site_id = ? AND id = ?').bind(site.id, p.sessionId).first<Record<string, string | null>>()
    : null;
  const amount = money(Math.abs(p.amount), p.currency) + (p.orig ? ` (${money(Math.abs(p.orig.amount), p.orig.currency)})` : '');
  const who = p.name || p.email;
  const how = `Through ${PROVIDERS[p.provider] ?? p.provider}${p.method ? ` (${p.method.toUpperCase()})` : ''}${p.renewal ? ', a repeat customer' : ''}.`;
  const from = s?.source
    ? ` First visit came from ${s.source}${s.utm_campaign || s.ref ? `, campaign ${s.utm_campaign || s.ref}` : ''}${s.city ? `, in ${s.city}` : ''}.`
    : p.visitorId
      ? ''
      : ' Not linked to a visitor yet.';
  return {
    title: refund ? `Refund: ${amount} on ${site.domain}` : `Payment received: ${amount}${who ? ` from ${who}` : ''}`,
    text: refund ? `${amount} refunded through ${PROVIDERS[p.provider] ?? p.provider}.` : how + from,
    path: `/site/${site.id}`,
    data: { payment_id: p.id, amount: p.amount, currency: p.currency, provider: p.provider, source: s?.source ?? null, campaign: s?.utm_campaign ?? null },
  };
}

// ---------- traffic spikes and drops

/** Visitors in the window, and the average for the same window on each of the previous 7 days. */
export async function trafficCompare(db: Db, site: Site, windowMs: number, now = Date.now()) {
  const params: unknown[] = [];
  const parts = [];
  for (let k = 0; k <= 7; k++) {
    parts.push(`COUNT(DISTINCT visitor_id) FILTER (WHERE started_at >= ? AND started_at < ?) AS d${k}`);
    params.push(now - windowMs - k * 86_400_000, now - k * 86_400_000);
  }
  const r = await db
    .prepare(`SELECT ${parts.join(', ')} FROM sessions WHERE site_id = ? AND started_at >= ?`)
    .bind(...params, site.id, now - windowMs - 7 * 86_400_000)
    .first<Record<string, number>>();
  const days = Array.from({ length: 7 }, (_, i) => Number(r?.[`d${i + 1}`]) || 0);
  return { current: Number(r?.d0) || 0, usual: days.reduce((a, b) => a + b, 0) / 7 };
}

export async function checkTraffic(db: Db, site: Site, now = Date.now()) {
  const rules = await listRules(db, site);
  const spike = rules.find((r) => r.kind === 'spike')!;
  const drop = rules.find((r) => r.kind === 'drop')!;
  if (spike.enabled) {
    const { current, usual } = await trafficCompare(db, site, 3_600_000, now);
    const factor = spike.threshold ?? 3;
    if (current >= 20 && current >= factor * Math.max(usual, 1)) {
      const top = await db
        .prepare(
          `SELECT (SELECT source FROM sessions WHERE site_id = ? AND started_at >= ? GROUP BY source ORDER BY COUNT(*) DESC LIMIT 1) AS source,
                  (SELECT path FROM events WHERE site_id = ? AND type = 'pageview' AND ts >= ? GROUP BY path ORDER BY COUNT(*) DESC LIMIT 1) AS page`,
        )
        .bind(site.id, now - 3_600_000, site.id, now - 3_600_000)
        .first<{ source: string | null; page: string | null }>();
      const times = usual >= 1 ? `${(current / usual).toFixed(1)} times the usual visitors` : `${current} visitors, far above the usual`;
      await fire(db, site, 'spike', {
        title: `Traffic spike on ${site.domain}${top?.page ? ` (${top.page})` : ''}`,
        text: `${times} in the last hour (${current} vs about ${Math.round(usual)})${top?.source ? `, mostly from ${top.source}` : ''}.`,
        path: `/site/${site.id}?period=24h`,
        data: { current, usual, source: top?.source, page: top?.page },
      });
    }
  }
  if (drop.enabled) {
    const { current, usual } = await trafficCompare(db, site, 2 * 3_600_000, now);
    if (usual >= 20 && current <= (drop.threshold ?? 0.3) * usual) {
      await fire(db, site, 'drop', {
        title: `Traffic drop on ${site.domain}`,
        text: `${current} visitors in the last two hours, against about ${Math.round(usual)} usually. Is the site or the tracking script down?`,
        path: `/site/${site.id}?period=24h`,
        data: { current, usual },
      });
    }
  }
}

// ---------- wiring

export function startAlerts(db: Db = defaultDb) {
  const safe = (fn: (e: any) => Promise<unknown>) => (e: any) => fn(e).catch((err) => console.warn('alert failed:', (err as Error).message));
  bus.on(
    'payment',
    safe(async ({ site, payment }: { site: Site; payment: PaymentEvent }) => {
      const msg = await paymentMessage(db, site, payment);
      // Threshold: the smallest payment that alerts, in major units of the site's currency.
      await fire(db, site, 'payment', msg, (r) => !r.threshold || payment.amount >= r.threshold * 10 ** currencyDecimals(site.currency));
    }),
  );
  bus.on('refund', safe(async ({ site, payment }: { site: Site; payment: PaymentEvent }) => fire(db, site, 'refund', await paymentMessage(db, site, payment, true))));
  bus.on(
    'monitorDown',
    safe(async ({ site, monitor, cause }) =>
      fire(db, site, 'down', { title: `${monitor.name} is down`, text: `${cause ?? 'The check failed'} (${monitor.url}). Checked twice from GI Tracker.`, path: `/site/${site.id}/uptime`, data: { monitor: monitor.name, url: monitor.url, cause } }),
    ),
  );
  bus.on(
    'monitorUp',
    safe(async ({ site, monitor, downForMs }) =>
      fire(db, site, 'down', { title: `${monitor.name} is back up`, text: `Down for ${downForMs ? duration(downForMs) : 'a while'}.`, path: `/site/${site.id}/uptime`, data: { monitor: monitor.name, down_for_ms: downForMs } }),
    ),
  );
  bus.on(
    'newError',
    safe(async ({ site, group, reopened, path }) =>
      fire(db, site, 'error', {
        title: `${reopened ? 'Error is back' : 'New JavaScript error'} on ${site.domain}`,
        text: `${group.message}${group.source ? `\nat ${group.source}` : ''}${path ? `\non ${path}` : ''}`,
        path: `/site/${site.id}/errors`,
        data: { message: group.message, source: group.source, page: path },
      }),
    ),
  );
  bus.on(
    'webhookFailed',
    safe(async ({ site, provider, reason }) =>
      fire(db, site, 'webhook', { title: `${provider} webhook rejected for ${site.domain}`, text: `A payment webhook was rejected: ${reason}. Payments may be missing until it's fixed (Settings → Payments).`, path: `/site/${site.id}/settings#payments`, data: { provider, reason } }),
    ),
  );
  bus.on(
    'webhookMissed',
    safe(async ({ site, provider, count }) =>
      fire(db, site, 'webhook', { title: `${provider} webhook missed ${count} payment${count === 1 ? '' : 's'}`, text: `The hourly sync found ${count} payment${count === 1 ? '' : 's'} on ${site.domain} that no webhook delivered. They're recorded now; check the webhook in ${provider}.`, path: `/site/${site.id}/settings#payments`, data: { provider, count } }),
    ),
  );
}

/** Every 5 minutes, look for traffic spikes and drops. One instance only (advisory lock). */
export async function startTrafficChecks(db: Db = defaultDb) {
  const client = await db.pool.connect();
  if (!(await client.query('SELECT pg_try_advisory_lock(735002) AS ok')).rows[0]?.ok) {
    client.release();
    return;
  }
  const tick = async () => {
    try {
      const sites = await db
        .prepare(
          `SELECT s.* FROM sites s WHERE EXISTS (SELECT 1 FROM alert_channels c WHERE c.site_id = s.id AND c.enabled)`,
        )
        .all<Site>();
      for (const site of sites.results) await checkTraffic(db, site);
    } catch (e) {
      console.warn('traffic check failed:', (e as Error).message);
    }
  };
  setInterval(tick, 5 * 60_000).unref();
}
