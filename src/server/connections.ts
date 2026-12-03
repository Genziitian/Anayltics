/** Webhooks for the providers in providers.ts, and their per-site settings. */
import type { Context } from 'hono';
import { bus } from './bus';
import { db as defaultDb, type Db } from './db';
import { getSite, type AppEnv, type Site } from './env';
import { recordPayment, recordRefund } from './payments';
import { providerById, PROVIDERS, type ProviderConfig } from './providers';

interface Row {
  site_id: string;
  provider: string;
  secret: string;
  extra: Record<string, string>;
  created_at: number;
  last_event_at: number | null;
  last_error: string | null;
  events: number;
}

/** Every provider with whether this site has it connected (secrets masked). */
export async function listConnections(db: Db, site: Site) {
  const rows = (await db.prepare('SELECT * FROM payment_connections WHERE site_id = ?').bind(site.id).all<Row>()).results;
  const by = new Map(rows.map((r) => [r.provider, r]));
  return PROVIDERS.map((p) => {
    const r = by.get(p.id);
    return {
      id: p.id,
      label: p.label,
      setup: p.setup,
      secret_label: p.secretLabel,
      extra_fields: p.extraFields ?? [],
      events: p.events,
      connected: !!r,
      extra: r?.extra ?? {},
      last_event_at: r?.last_event_at ?? null,
      last_error: r?.last_error ?? null,
      event_count: r?.events ?? 0,
    };
  });
}

export async function saveConnection(db: Db, site: Site, provider: string, b: { secret?: string; extra?: Record<string, unknown> }) {
  const p = providerById.get(provider);
  if (!p) throw new Error('Unknown provider');
  const secret = typeof b.secret === 'string' ? b.secret.trim() : '';
  const current = await db.prepare('SELECT secret FROM payment_connections WHERE site_id = ? AND provider = ?').bind(site.id, provider).first<{ secret: string }>();
  if (!secret && !current) throw new Error(`Paste the ${p.secretLabel.toLowerCase()}`);
  if (secret && secret.length < 8) throw new Error('That secret looks too short');
  const extra: Record<string, string> = {};
  for (const f of p.extraFields ?? []) {
    const v = b.extra?.[f.key];
    if (typeof v === 'string' && v.trim()) extra[f.key] = v.trim().slice(0, 200);
    else throw new Error(`Enter the ${f.label.toLowerCase()}`);
  }
  await db
    .prepare(
      `INSERT INTO payment_connections (site_id, provider, secret, extra, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (site_id, provider) DO UPDATE SET secret = EXCLUDED.secret, extra = EXCLUDED.extra, last_error = NULL`,
    )
    .bind(site.id, provider, secret || current!.secret, JSON.stringify(extra), Date.now())
    .run();
}

export async function deleteConnection(db: Db, site: Site, provider: string) {
  await db.prepare('DELETE FROM payment_connections WHERE site_id = ? AND provider = ?').bind(site.id, provider).run();
}

/** POST /api/webhooks/:provider/:siteId */
export async function handleProviderWebhook(c: Context<AppEnv>, db: Db = defaultDb) {
  const p = providerById.get(c.req.param('provider')!);
  if (!p) return c.json({ error: 'unknown provider' }, 404);
  const site = await getSite(db, c.req.param('siteId')!);
  if (!site) return c.json({ error: 'unknown site' }, 404);
  const conn = await db.prepare('SELECT * FROM payment_connections WHERE site_id = ? AND provider = ?').bind(site.id, p.id).first<Row>();
  if (!conn) return c.json({ error: `${p.label} is not connected for this site` }, 400);

  const raw = await c.req.text();
  const h = (n: string) => c.req.header(n);
  const cfg: ProviderConfig = { secret: conn.secret, extra: conn.extra };
  const fail = async (reason: string, status: 400 | 401) => {
    await db.prepare('UPDATE payment_connections SET last_error = ? WHERE site_id = ? AND provider = ?').bind(reason, site.id, p.id).run();
    return c.json({ error: reason }, status);
  };
  if (!(await p.verify(cfg, h, raw, new URL(c.req.url)))) {
    bus.emit('webhookFailed', { site, provider: p.label, reason: `the signature didn't match, so the ${p.secretLabel.toLowerCase()} in ${p.label} and in GI Tracker differ` });
    return fail('invalid signature', 401);
  }
  let body: unknown;
  try {
    body = p.form ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw);
  } catch {
    return fail('invalid body', 400);
  }
  const parsed = p.parse(site, body, h);
  if (parsed.payment) {
    if (!Number.isFinite(parsed.payment.amount) || parsed.payment.amount <= 0) return c.json({ ok: true, result: 'ignored: no amount' });
    await recordPayment(db, site, parsed.payment);
  } else if (parsed.refund) {
    if (!Number.isFinite(parsed.refund.amount)) return c.json({ ok: true, result: 'ignored: no amount' });
    await recordRefund(db, site, parsed.refund);
  }
  await db
    .prepare('UPDATE payment_connections SET last_event_at = ?, last_error = NULL, events = events + 1 WHERE site_id = ? AND provider = ?')
    .bind(Date.now(), site.id, p.id)
    .run();
  return c.json({ ok: true, result: parsed.payment ? 'payment' : parsed.refund ? 'refund' : `ignored: ${parsed.ignored}` });
}
