/**
 * Weekly (Monday 09:00) and monthly (1st, 09:00) summary emails, in the site's timezone: visitors, revenue and
 * conversion against the period before, top sources, pages and campaigns, uptime and new errors.
 */
import { db as defaultDb, type Db } from './db';
import { config, type Site } from './env';
import { emailConfigured, escapeHtml, sendEmail } from './lib/email';
import { tzOffset } from './lib/time';
import { currencyDecimals } from './payments';
import { breakdown, overview, type Ctx } from './stats';

export type Frequency = 'weekly' | 'monthly';
const DAY = 86_400_000;

/** Local wall-clock time (as a UTC timestamp of the same digits) back to a real instant in `tz`. */
const fromLocal = (local: number, tz: string) => local - tzOffset(tz, local - tzOffset(tz, local));

/** The most recent scheduled send time at or before `now`. */
export function lastDue(freq: Frequency, tz: string, now = Date.now()): number {
  const local = now + tzOffset(tz, now);
  const d = new Date(local);
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  let due: number;
  if (freq === 'weekly') {
    due = Date.UTC(y, m, day - ((d.getUTCDay() + 6) % 7), 9);
    if (due > local) due -= 7 * DAY;
  } else {
    due = Date.UTC(y, m, 1, 9);
    if (due > local) due = Date.UTC(y, m - 1, 1, 9);
  }
  return fromLocal(due, tz);
}

/** The period a report sent at `due` covers: the previous full week (Mon–Sun) or month. */
export function reportPeriod(freq: Frequency, tz: string, due: number) {
  const d = new Date(due + tzOffset(tz, due));
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const from = freq === 'weekly' ? midnight - 7 * DAY : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
  return { from: fromLocal(from, tz), to: fromLocal(midnight, tz), label: periodLabel(freq, from, midnight) };
}

function periodLabel(freq: Frequency, fromLocalMs: number, toLocalMs: number) {
  const f = (t: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', ...o }).format(t);
  return freq === 'monthly' ? f(fromLocalMs, { month: 'long', year: 'numeric' }) : `${f(fromLocalMs, { day: 'numeric', month: 'short' })} – ${f(toLocalMs - 1, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

export async function buildReport(db: Db, site: Site, freq: Frequency, from: number, to: number, label: string) {
  const ctx: Ctx = { db, site, range: { from, to, granularity: 'day' }, filters: {}, offset: tzOffset(site.timezone, to) };
  const [o, sources, pages, campaigns, uptime, errors] = await Promise.all([
    overview(ctx),
    breakdown(ctx, 'source', 5),
    breakdown(ctx, 'page', 5),
    breakdown(ctx, 'campaign', 3),
    db
      .prepare(
        `SELECT m.name, COUNT(*) AS checks, SUM(CASE WHEN c.ok THEN 1 ELSE 0 END) AS ok
         FROM monitors m JOIN monitor_checks c ON c.monitor_id = m.id AND c.ts >= ? AND c.ts < ?
         WHERE m.site_id = ? GROUP BY m.id, m.name ORDER BY m.name`,
      )
      .bind(from, to, site.id)
      .all<{ name: string; checks: number; ok: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE first_seen >= ?) AS new_groups,
                (SELECT COUNT(*) FROM errors WHERE site_id = ? AND ts >= ? AND ts < ?) AS events
         FROM error_groups WHERE site_id = ? AND first_seen < ?`,
      )
      .bind(from, site.id, from, to, site.id, to)
      .first<{ new_groups: number; events: number }>(),
  ]);
  const cur = o.current;
  const prev = o.previous;
  const d = currencyDecimals(site.currency);
  const money = (minor: number) => {
    try {
      return new Intl.NumberFormat('en-IN', { style: 'currency', currency: site.currency, maximumFractionDigits: d }).format(minor / 10 ** d);
    } catch {
      return `${(minor / 10 ** d).toFixed(d)} ${site.currency}`;
    }
  };
  const change = (a: number, b: number) => (b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : a ? 'new' : '–');
  const kpis = [
    { label: 'Visitors', value: cur.visitors.toLocaleString('en-IN'), change: change(cur.visitors, prev.visitors) },
    { label: 'Pageviews', value: cur.pageviews.toLocaleString('en-IN'), change: change(cur.pageviews, prev.pageviews) },
    { label: 'Revenue', value: money(cur.revenue), change: change(cur.revenue, prev.revenue) },
    { label: 'Customers', value: String(cur.customers), change: change(cur.customers, prev.customers) },
    { label: 'Conversion', value: `${(cur.conversionRate * 100).toFixed(2)}%`, change: change(cur.conversionRate, prev.conversionRate) },
    { label: 'Bounce rate', value: `${Math.round(cur.bounceRate * 100)}%`, change: change(cur.bounceRate, prev.bounceRate) },
  ];
  const lists = [
    { title: 'Top sources', rows: sources.map((r) => [r.label ?? 'Direct', r.visitors.toLocaleString('en-IN'), r.revenue ? money(r.revenue) : '']) },
    { title: 'Top pages', rows: pages.map((r) => [r.label ?? '', r.visitors.toLocaleString('en-IN'), r.revenue ? money(r.revenue) : '']) },
    { title: 'Campaigns', rows: campaigns.filter((r) => r.label).map((r) => [r.label!, r.visitors.toLocaleString('en-IN'), r.revenue ? money(r.revenue) : '']) },
  ].filter((l) => l.rows.length);
  const health = [
    ...uptime.results.map((m) => `${m.name}: ${((Number(m.ok) / Number(m.checks)) * 100).toFixed(2)}% uptime`),
    errors && Number(errors.events) ? `${Number(errors.events)} JavaScript errors, ${Number(errors.new_groups)} new` : '',
  ].filter(Boolean);

  const title = `${site.domain}: ${freq === 'weekly' ? `week of ${label}` : label}`;
  const link = config.publicUrl ? `${config.publicUrl}/site/${site.id}` : '';
  const cell = 'padding:6px 0;border-bottom:1px solid #eceef2';
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#15171c;max-width:560px">
<p style="font-size:18px;font-weight:600;margin:0 0 4px">${escapeHtml(site.domain)}</p>
<p style="color:#6b7280;margin:0 0 20px">${freq === 'weekly' ? 'Weekly' : 'Monthly'} report, ${escapeHtml(label)}</p>
<table style="width:100%;border-collapse:collapse;margin:0 0 20px"><tr>${kpis
    .map(
      (k, i) =>
        `${i === 3 ? '</tr><tr>' : ''}<td style="padding:8px 8px 12px 0;vertical-align:top"><div style="color:#6b7280;font-size:12px">${k.label}</div><div style="font-size:20px;font-weight:600">${escapeHtml(k.value)}</div><div style="font-size:12px;color:${k.change.startsWith('-') ? (k.label === 'Bounce rate' ? '#15803d' : '#b91c1c') : k.label === 'Bounce rate' && k.change.startsWith('+') ? '#b91c1c' : '#15803d'}">${k.change} vs previous</div></td>`,
    )
    .join('')}</tr></table>
${lists
  .map(
    (l) => `<p style="font-weight:600;margin:16px 0 4px">${l.title}</p><table style="width:100%;border-collapse:collapse">${l.rows
      .map((r) => `<tr><td style="${cell}">${escapeHtml(r[0])}</td><td style="${cell};text-align:right;width:80px">${r[1]}</td><td style="${cell};text-align:right;width:110px;color:#15803d">${escapeHtml(r[2])}</td></tr>`)
      .join('')}</table>`,
  )
  .join('\n')}
${health.length ? `<p style="font-weight:600;margin:16px 0 4px">Health</p><p style="margin:0">${health.map(escapeHtml).join('<br>')}</p>` : ''}
${link ? `<p style="margin:24px 0 0"><a href="${escapeHtml(link)}" style="color:#3f5ce6">Open the dashboard</a></p>` : ''}
<p style="color:#99a0ad;font-size:12px;margin:24px 0 0">GI Tracker. Stop these emails in Settings → Alerts &amp; reports.</p></div>`;
  const text = [
    title,
    '',
    ...kpis.map((k) => `${k.label}: ${k.value} (${k.change})`),
    ...lists.flatMap((l) => ['', l.title, ...l.rows.map((r) => `  ${r[0]}: ${r[1]}${r[2] ? `, ${r[2]}` : ''}`)]),
    ...(health.length ? ['', ...health] : []),
    ...(link ? ['', link] : []),
  ].join('\n');
  return { title, html, text, kpis };
}

// ---------- subscriptions

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function listSubscriptions(db: Db, site: Site) {
  return (await db.prepare('SELECT email, frequency, last_sent_at, created_at FROM report_subscriptions WHERE site_id = ? ORDER BY created_at').bind(site.id).all()).results;
}

export async function subscribe(db: Db, site: Site, email: unknown, frequency: unknown) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL.test(e)) throw new Error('Enter an email address');
  if (frequency !== 'weekly' && frequency !== 'monthly') throw new Error('Choose weekly or monthly');
  if (!emailConfigured()) throw new Error('Reports need RESEND_API_KEY and EMAIL_FROM in the server settings first.');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM report_subscriptions WHERE site_id = ?').bind(site.id).first<{ n: number }>();
  if (Number(n?.n) >= 20) throw new Error('Up to 20 report subscriptions per site');
  await db
    .prepare('INSERT INTO report_subscriptions (site_id, email, frequency, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(site.id, e, frequency, Date.now())
    .run();
}

export async function unsubscribe(db: Db, site: Site, email: string, frequency: string) {
  await db.prepare('DELETE FROM report_subscriptions WHERE site_id = ? AND email = ? AND frequency = ?').bind(site.id, email.toLowerCase(), frequency).run();
}

/** Send the latest report now (Settings → "Send a preview"). */
export async function sendPreview(db: Db, site: Site, email: string, freq: Frequency) {
  const p = reportPeriod(freq, site.timezone, lastDue(freq, site.timezone));
  const r = await buildReport(db, site, freq, p.from, p.to, p.label);
  return sendEmail({ to: [email], subject: `[Preview] ${r.title}`, html: r.html, text: r.text });
}

/** Send every report that is due. A subscription only gets reports scheduled after it was created. */
export async function sendDueReports(db: Db, getSite: (id: string) => Promise<Site | null>, now = Date.now()) {
  if (!emailConfigured()) return 0;
  const subs = await db.prepare('SELECT * FROM report_subscriptions').all<{ site_id: string; email: string; frequency: Frequency; last_sent_at: number | null; created_at: number }>();
  const groups = new Map<string, typeof subs.results>();
  for (const s of subs.results) {
    const k = `${s.site_id}|${s.frequency}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  let sent = 0;
  for (const list of groups.values()) {
    const site = await getSite(list[0].site_id);
    if (!site) continue;
    const freq = list[0].frequency;
    const due = lastDue(freq, site.timezone, now);
    // Late by more than a day (server was down)? Skip it rather than send a stale report.
    const recipients = list.filter((s) => Math.max(Number(s.last_sent_at ?? 0), Number(s.created_at)) < due && now - due < DAY);
    if (!recipients.length) continue;
    const p = reportPeriod(freq, site.timezone, due);
    const r = await buildReport(db, site, freq, p.from, p.to, p.label);
    for (const s of recipients) {
      // Claim first, so two instances never both send.
      const claimed = await db
        .prepare('UPDATE report_subscriptions SET last_sent_at = ? WHERE site_id = ? AND email = ? AND frequency = ? AND COALESCE(last_sent_at, 0) < ? RETURNING email')
        .bind(now, s.site_id, s.email, s.frequency, due)
        .first();
      if (!claimed) continue;
      const res = await sendEmail({ to: [s.email], subject: r.title, html: r.html, text: r.text });
      if (res.ok) sent++;
      else console.warn(`report to ${s.email} failed: ${res.error}`);
    }
  }
  return sent;
}

export function startReports(db: Db = defaultDb, getSite: (id: string) => Promise<Site | null>) {
  const tick = () => sendDueReports(db, getSite).catch((e) => console.warn('reports failed:', (e as Error).message));
  setTimeout(tick, 60_000).unref();
  setInterval(tick, 10 * 60_000).unref();
}
