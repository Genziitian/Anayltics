import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { clearSession, endAllSessions, handleLogin, me, publicOrigin, requireAdmin, requireAuth, requireOwner, signInActivity, startSession } from './auth';
import { acceptInvite, canSeeSite, changePassword, forgetSiteForUsers, inviteInfo, inviteUser, listUsers, reinvite, removeUser, roleOf, siteScope, TeamError, updateUser, userById } from './team';
import { handleEvent } from './collect';
import { crawlStats, handleCrawlApi } from './crawls';
import { handleDodoWebhook } from './dodo';
import { deleteConnection, handleProviderWebhook, listConnections, saveConnection } from './connections';
import { aiConfigured, AiError, ask, deleteConversation, getConversation, listConversations } from './ai';
import { createKey, deleteKey, listKeys, requireKey, siteFor, type KeyEnv } from './apikeys';
import { handleMcp } from './mcp';
import { toolByName } from './tools';
import { alertLog, createChannel, deleteChannel, listChannels, listRules, publicChannel, rememberOrigin, RULES, send, updateChannel, updateRule } from './alerts';
import { createMonitor, deleteMonitor, errorDetail, errorList, monitorChecks, runCheck, applyCheck, setResolved, updateMonitor, uptimeSummary, vitalsStats, type MonitorRow } from './health';
import { bus } from './bus';
import { db } from './db';
import { config, forgetSite, type AppEnv, type Site } from './env';
import { randomId } from './lib/crypto';
import { handleGoalApi, handlePaymentApi, rematchPayments } from './payments';
import { maskStoredContacts } from './privacy';
import { deleteImport, listImports, runImport, ImportError } from './imports';
import { handleRazorpayWebhook, RazorpayApiError, syncRazorpay } from './razorpay';
import { clientIp, geoOf, pickClientIp } from './lib/net';
import { toCsv } from './lib/csv';
import { listSubscriptions, sendPreview, subscribe, unsubscribe, type Frequency } from './reports';
import { emailConfigured } from './lib/email';
import { breakdown, customers, eventDetail, funnel, makeCtx, ONLINE_EVENTS, ONLINE_MS, overview, realtime, retention, sparklines, visitorProfile, visitors, type FunnelStep } from './stats';

const app = new Hono<AppEnv>();

// ---------- limits and headers

const tooLarge = (c: Context) => c.json({ error: 'request too large' }, 413);
// Events are tiny; reject big bodies before reading them.
app.use('/api/event', bodyLimit({ maxSize: 8 * 1024, onError: tooLarge }));
const apiLimit = bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge });
const importLimit = bodyLimit({ maxSize: 40 * 1024 * 1024, onError: tooLarge });
// History imports carry a few months of CSV rows; everything else stays small.
app.use('/api/*', (c, next) => (/^\/api\/sites\/[^/]+\/imports$/.test(c.req.path) ? importLimit : apiLimit)(c, next));

/**
 * The page policy (from Open Analytics). Scripts run only from this site's own files: no inline scripts, no eval,
 * nothing from other hosts. Styles and fonts may also come from Google Fonts; images from site favicons, map tiles
 * and Google profile pictures; the map's own worker runs from a blob. Nothing may frame the dashboard.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://www.google.com https://*.gstatic.com https://*.googleusercontent.com https://tiles.openfreemap.org",
  "connect-src 'self' https://tiles.openfreemap.org",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

// Hardening for everything we answer. The tracker and the public endpoints stay usable from other sites.
app.use('*', async (c, next) => {
  await next();
  const p = c.req.path;
  c.header('X-Content-Type-Options', 'nosniff');
  if (publicOrigin(c).startsWith('https:')) c.header('Strict-Transport-Security', 'max-age=31536000');
  if (p.startsWith('/js/') || p === '/api/event' || p.startsWith('/api/webhooks/') || p.startsWith('/api/v1/')) return;
  c.header('Referrer-Policy', 'same-origin');
  if (p.startsWith('/api/')) {
    // Stats, settings and secrets must never sit in a shared or browser cache.
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  } else {
    // Dashboard pages: scripts only from this site, no framing (clickjacking), no access to camera, location and the like.
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', CSP);
    // A private dashboard: nothing here should be in search results.
    c.header('X-Robots-Tag', 'noindex');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
  }
});

/** For Docker's healthcheck and uptime monitors. */
app.get('/api/health', async (c) => {
  try {
    await db.prepare('SELECT 1').first();
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: 'database unreachable' }, 503);
  }
});

// ---------- public: tracking, webhooks, server-side API

app.use('/api/event', cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'], maxAge: 86400 }));
app.post('/api/event', handleEvent);
app.post('/api/webhooks/razorpay/:siteId', handleRazorpayWebhook);
app.post('/api/webhooks/dodo/:siteId', handleDodoWebhook);
app.post('/api/webhooks/:provider/:siteId', (c) => handleProviderWebhook(c));
app.post('/api/v1/payments', handlePaymentApi);
app.post('/api/v1/goals', handleGoalApi);
app.post('/api/v1/crawls', handleCrawlApi);

// ---------- login (see auth.ts)

app.post('/api/auth/login', handleLogin);

app.post('/api/auth/logout', (c) => {
  clearSession(c);
  return c.json({ ok: true });
});

app.get('/api/auth/me', async (c) => c.json(await me(c)));

// ---------- dashboard API (login required)

app.use('/api/sites', requireAuth);
app.use('/api/sites/*', requireAuth);
app.use('/api/sites-overview', requireAuth);
app.use('/api/auth/logout-all', requireAuth);
app.use('/api/auth/activity', requireAuth);
app.use('/api/auth/network', requireAuth);
app.use('/api/keys', requireAuth);
app.use('/api/keys/*', requireAuth);
app.use('/api/team', requireAuth);
app.use('/api/team/*', requireAuth);
app.use('/api/auth/password', requireAuth);
// Sign-in security and the team are the owner's; API keys read every site, so viewers can't make them.
app.use('/api/auth/logout-all', requireOwner);
app.use('/api/auth/activity', requireOwner);
app.use('/api/auth/network', requireOwner);
app.use('/api/team', requireOwner);
app.use('/api/team/*', requireOwner);
app.use('/api/keys', requireAdmin);
app.use('/api/keys/*', requireAdmin);

// ---------- team (Phase H)

const teamError = (c: Context, e: unknown) => {
  if (e instanceof TeamError) return c.json({ error: e.message }, e.status);
  throw e;
};
app.get('/api/team', async (c) => c.json(await listUsers(db)));
app.post('/api/team', async (c) => {
  try {
    return c.json(await inviteUser(db, await c.req.json().catch(() => ({})), publicOrigin(c), config.adminEmail));
  } catch (e) {
    return teamError(c, e);
  }
});
app.patch('/api/team/:uid', async (c) => {
  try {
    return c.json(await updateUser(db, c.req.param('uid'), await c.req.json().catch(() => ({}))));
  } catch (e) {
    return teamError(c, e);
  }
});
app.delete('/api/team/:uid', async (c) => {
  try {
    await removeUser(db, c.req.param('uid'));
    return c.json({ ok: true });
  } catch (e) {
    return teamError(c, e);
  }
});
app.post('/api/team/:uid/invite', async (c) => {
  try {
    return c.json(await reinvite(db, c.req.param('uid'), publicOrigin(c), config.adminEmail));
  } catch (e) {
    return teamError(c, e);
  }
});

// Accepting an invite (no sign-in yet). The token travels in the body, never in an address that might be logged.
app.post('/api/invite/info', async (c) => {
  try {
    return c.json(await inviteInfo(db, (await c.req.json().catch(() => ({}))).token));
  } catch (e) {
    return teamError(c, e);
  }
});
app.post('/api/invite/accept', async (c) => {
  if (c.req.header('origin') !== publicOrigin(c)) return c.json({ error: 'Open the invite link in the dashboard itself.' }, 403);
  try {
    const b = await c.req.json().catch(() => ({}));
    const user = await acceptInvite(db, b.token, b);
    await startSession(c, { kind: 'user', user });
    return c.json({ ok: true });
  } catch (e) {
    return teamError(c, e);
  }
});

/** A team member changes their own password; their other devices are signed out. */
app.post('/api/auth/password', async (c) => {
  const p = c.get('principal');
  if (p.kind !== 'user') return c.json({ error: 'The owner’s password is ADMIN_PASSWORD in the server settings.' }, 400);
  try {
    const b = await c.req.json().catch(() => ({}));
    const u = await changePassword(db, (await userById(db, p.user.id))!, b.current, b.next);
    await startSession(c, { kind: 'user', user: u });
    return c.json({ ok: true });
  } catch (e) {
    return teamError(c, e);
  }
});

/** Sign out every browser, including this one. */
app.post('/api/auth/logout-all', async (c) => {
  await endAllSessions();
  clearSession(c);
  return c.json({ ok: true });
});

/**
 * What GI Tracker sees of your own connection: the IP it uses (for locations, sign-in limits and leaving your
 * own visits out) and the proxy headers it came from. Open it once after deploying to check CLIENT_IP_HEADER.
 */
app.get('/api/auth/network', (c) => {
  const ip = clientIp(c);
  const headers = ['cf-connecting-ip', 'true-client-ip', 'x-forwarded-for', 'x-real-ip', 'cf-ipcountry'];
  return c.json({
    ip,
    from: pickClientIp((n) => c.req.header(n), config.ipHeader)?.source ?? 'the connection itself (no proxy header)',
    setting: config.ipHeader,
    location: geoOf(c, ip),
    headers: Object.fromEntries(headers.map((h) => [h, c.req.header(h) ?? null])),
  });
});

// Recent sign-in attempts and the limits in force, for Settings → Sign-in security.
app.get('/api/auth/activity', async (c) => c.json(await signInActivity(c)));

const loadSite = async (c: Context<AppEnv>, next: Next) => {
  const site = await db.prepare('SELECT * FROM sites WHERE id = ?').bind(c.req.param('id')).first<Site>();
  // A viewer's other sites look like missing ones.
  if (!site || !canSeeSite(c.get('principal'), site.id)) return c.json({ error: 'site not found' }, 404);
  c.set('site', site);
  await next();
};
app.use('/api/sites/:id', loadSite);
app.use('/api/sites/:id/*', loadSite);

/**
 * Viewers read dashboards (and may ask Ask AI); they change nothing. Payment connections, alert channels,
 * imports and report subscriptions hold settings and addresses, so those stay hidden from them too.
 */
const VIEWER_HIDDEN = /^\/api\/sites\/[^/]+\/(providers|alerts|imports|reports)(\/|$)/;
const viewerGuard = async (c: Context<AppEnv>, next: Next) => {
  if (roleOf(c.get('principal')) === 'viewer') {
    const m = c.req.method;
    const ok = (m === 'GET' && !VIEWER_HIDDEN.test(c.req.path)) || (m === 'POST' && /^\/api\/sites\/[^/]+\/ask$/.test(c.req.path));
    if (!ok) return c.json({ error: 'Your role can view stats but not change settings.' }, 403);
  }
  await next();
};
app.use('/api/sites/:id', viewerGuard);
app.use('/api/sites/:id/*', viewerGuard);
/** What a site's settings show to this person: viewers don't get its keys. */
const siteView = (c: Context<AppEnv>, s: Site) => {
  const out: Record<string, unknown> = publicSite(s);
  if (roleOf(c.get('principal')) === 'viewer') {
    for (const k of ['api_key', 'razorpay_webhook_secret', 'razorpay_key_id', 'razorpay_key_secret', 'dodo_webhook_secret', 'dodo_product_ids']) delete out[k];
  }
  return out;
};

function cleanDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
}

function validTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const MASK = '••••••••';
/** Secrets never go back to the browser, only whether they are set. */
const publicSite = (s: Site) => ({
  ...s,
  razorpay_webhook_secret: s.razorpay_webhook_secret ? MASK : null,
  razorpay_key_secret: s.razorpay_key_secret ? MASK : null,
  dodo_webhook_secret: s.dodo_webhook_secret ? MASK : null,
  public: s.public ? 1 : 0,
});
const SECRET_FIELDS = ['razorpay_webhook_secret', 'razorpay_key_id', 'razorpay_key_secret', 'dodo_webhook_secret'] as const;

/** Public pages are cached for a minute (see publicCache). Any change to a site clears it, so a site made
 * private or deleted disappears from public view at once. */
const publicCacheStore = new Map<string, { at: number; body: string; status: number }>();
const siteChanged = (id: string) => {
  forgetSite(id);
  publicCacheStore.clear();
};

app.get('/api/sites', async (c) => {
  const now = Date.now();
  const [sites, stats, live] = await db.batch([
    db.prepare('SELECT * FROM sites ORDER BY created_at'),
    db.prepare('SELECT site_id, COUNT(DISTINCT visitor_id) AS visitors FROM sessions WHERE started_at > ? GROUP BY site_id').bind(now - 86_400_000),
    // Online = opened a page or completed a goal in the last 10 minutes (see ONLINE_MS).
    db.prepare(`SELECT site_id, COUNT(DISTINCT visitor_id) AS online FROM events WHERE ts > ? AND type IN ${ONLINE_EVENTS} GROUP BY site_id`).bind(now - ONLINE_MS),
  ]);
  const by = new Map((stats.results as any[]).map((r) => [r.site_id, r]));
  const onlineBy = new Map((live.results as any[]).map((r) => [r.site_id, r.online as number]));
  const scope = siteScope(c.get('principal'));
  return c.json(
    (sites.results as unknown as Site[]).filter((s) => !scope || scope.has(s.id)).map((s) => ({
      ...siteView(c, s),
      visitors24h: by.get(s.id)?.visitors ?? 0,
      online: onlineBy.get(s.id) ?? 0,
    })),
  );
});

// Every site's totals and sparkline for the all-websites view.
app.get('/api/sites-overview', async (c) => {
  const rows = await db.prepare('SELECT id FROM sites').all<{ id: string }>();
  const scope = siteScope(c.get('principal'));
  return c.json(await sparklines(db, rows.results.map((r) => r.id).filter((id) => !scope || scope.has(id)), c.req.query('period') ?? '30d'));
});

app.post('/api/sites', requireAdmin, async (c) => {
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const domain = cleanDomain(b.domain ?? '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return c.json({ error: 'Enter a domain like example.com' }, 400);
  const tz = b.timezone && validTimezone(b.timezone) ? b.timezone : 'Asia/Kolkata';
  const site: Site = {
    id: randomId(8),
    name: (b.name || domain).slice(0, 100),
    domain,
    timezone: tz,
    currency: (b.currency || 'INR').toUpperCase().slice(0, 3),
    api_key: 'gi_' + randomId(16),
    razorpay_webhook_secret: null,
    razorpay_key_id: null,
    razorpay_key_secret: null,
    razorpay_synced_at: null,
    dodo_webhook_secret: null,
    dodo_product_ids: null,
    public: false,
    status_page: false,
    cookieless: false,
    mask_pii: false,
    retention_months: null,
    created_at: Date.now(),
  };
  await db.prepare('INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(site.id, site.name, site.domain, site.timezone, site.currency, site.api_key, site.created_at)
    .run();
  siteChanged(site.id);
  return c.json(publicSite(site));
});

app.get('/api/sites/:id', (c) => c.json(siteView(c, c.get('site'))));

app.patch('/api/sites/:id', async (c) => {
  const site = c.get('site');
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const next = { ...site };
  if (typeof b.name === 'string' && b.name.trim()) next.name = b.name.trim().slice(0, 100);
  if (typeof b.domain === 'string') {
    const d = cleanDomain(b.domain);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return c.json({ error: 'Enter a domain like example.com' }, 400);
    next.domain = d;
  }
  if (typeof b.timezone === 'string') {
    if (!validTimezone(b.timezone)) return c.json({ error: 'Unknown timezone' }, 400);
    next.timezone = b.timezone;
  }
  if (typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency)) next.currency = b.currency.toUpperCase();
  for (const k of SECRET_FIELDS) {
    const v = b[k];
    if (typeof v === 'string' && !v.includes('•')) next[k] = v.trim() || null;
  }
  if (typeof b.dodo_product_ids === 'string') {
    const ids = b.dodo_product_ids.split(/[\s,]+/).filter((x) => /^pdt_[\w-]+$/.test(x));
    next.dodo_product_ids = ids.join(',') || null;
  }
  const pub: unknown = b.public;
  if (typeof pub === 'boolean' || pub === 0 || pub === 1) next.public = !!pub;
  if (typeof b.status_page === 'boolean') next.status_page = b.status_page;
  if (typeof b.cookieless === 'boolean') next.cookieless = b.cookieless;
  if (typeof b.mask_pii === 'boolean') next.mask_pii = b.mask_pii;
  if (b.retention_months === null || (typeof b.retention_months === 'number' && [3, 6, 12, 24, 36, 60].includes(b.retention_months))) {
    next.retention_months = b.retention_months;
  }
  await db.prepare(
    `UPDATE sites SET name = ?, domain = ?, timezone = ?, currency = ?,
       razorpay_webhook_secret = ?, razorpay_key_id = ?, razorpay_key_secret = ?, dodo_webhook_secret = ?, dodo_product_ids = ?,
       public = ?, status_page = ?, cookieless = ?, mask_pii = ?, retention_months = ? WHERE id = ?`,
  )
    .bind(
      next.name,
      next.domain,
      next.timezone,
      next.currency,
      next.razorpay_webhook_secret,
      next.razorpay_key_id,
      next.razorpay_key_secret,
      next.dodo_webhook_secret,
      next.dodo_product_ids,
      next.public,
      next.status_page,
      next.cookieless,
      next.mask_pii,
      next.retention_months,
      site.id,
    )
    .run();
  siteChanged(site.id);
  // Masking applies to what's already stored too.
  if (next.mask_pii && !site.mask_pii) await maskStoredContacts(db, next);
  return c.json(publicSite(next));
});

app.post('/api/sites/:id/rotate-key', async (c) => {
  const key = 'gi_' + randomId(16);
  await db.prepare('UPDATE sites SET api_key = ? WHERE id = ?').bind(key, c.get('site').id).run();
  return c.json({ api_key: key });
});

app.delete('/api/sites/:id', async (c) => {
  const id = c.get('site').id;
  await db.batch(
    [db.prepare('DELETE FROM monitor_checks WHERE monitor_id IN (SELECT id FROM monitors WHERE site_id = ?)').bind(id)]
      .concat(
        ['events', 'sessions', 'visitors', 'payments', 'payment_claims', 'webhook_events', 'funnels', 'crawls', 'vitals', 'errors', 'error_groups', 'incidents', 'monitors', 'alert_channels', 'alert_rules', 'alert_log', 'report_subscriptions', 'ai_conversations', 'api_keys', 'payment_connections', 'imports'].map((t) =>
          db.prepare(`DELETE FROM ${t} WHERE site_id = ?`).bind(id),
        ),
      )
      .concat(db.prepare('DELETE FROM sites WHERE id = ?').bind(id)),
  );
  await forgetSiteForUsers(db, id);
  siteChanged(id);
  return c.json({ ok: true });
});

// ---------- stats

// Aggregate stats only. Shared by the owner's dashboard and the public read-only one.
const overviewHandler = async (c: Context<AppEnv>) => c.json(await overview(makeCtx(c)));
const crawlsHandler = async (c: Context<AppEnv>) => c.json(await crawlStats(makeCtx(c), c.req.query('kind')));
const breakdownHandler = async (c: Context<AppEnv>) => {
  try {
    return c.json(await breakdown(makeCtx(c), c.req.query('dim') ?? 'source', Number(c.req.query('limit')) || 100));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
};
const funnelsHandler = async (c: Context<AppEnv>) => {
  const res = await db.prepare('SELECT * FROM funnels WHERE site_id = ? ORDER BY created_at').bind(c.get('site').id).all();
  return c.json(res.results.map((f: any) => ({ ...f, steps: JSON.parse(f.steps) })));
};
const funnelStatsHandler = async (c: Context<AppEnv>) => {
  const f = await db.prepare('SELECT * FROM funnels WHERE id = ? AND site_id = ?')
    .bind(c.req.param('fid'), c.get('site').id)
    .first<{ steps: string }>();
  if (!f) return c.json({ error: 'funnel not found' }, 404);
  return c.json(await funnel(makeCtx(c), JSON.parse(f.steps)));
};

app.get('/api/sites/:id/overview', overviewHandler);
app.get('/api/sites/:id/crawls', crawlsHandler);
app.get('/api/sites/:id/breakdown', breakdownHandler);
app.get('/api/sites/:id/realtime', async (c) => c.json(await realtime(db, c.get('site'))));

// ---------- site health (Phase B)

app.get('/api/sites/:id/vitals', async (c) => c.json(await vitalsStats(makeCtx(c))));
app.get('/api/sites/:id/errors', async (c) => c.json(await errorList(makeCtx(c))));
app.get('/api/sites/:id/errors/:gid', async (c) => {
  const d = await errorDetail(makeCtx(c), c.req.param('gid'));
  return d ? c.json(d) : c.json({ error: 'not found' }, 404);
});
app.post('/api/sites/:id/errors/:gid/resolve', async (c) => {
  const b = await c.req.json<{ resolved?: boolean }>().catch(() => ({}) as { resolved?: boolean });
  return (await setResolved(db, c.get('site'), c.req.param('gid'), b.resolved !== false)) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
});
app.get('/api/sites/:id/monitors', async (c) => c.json({ ...(await uptimeSummary(db, c.get('site'))), status_page: c.get('site').status_page }));
app.post('/api/sites/:id/monitors', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  const count = await db.prepare('SELECT COUNT(*) AS n FROM monitors WHERE site_id = ?').bind(c.get('site').id).first<{ n: number }>();
  if ((count?.n ?? 0) >= 50) return c.json({ error: 'A site can have up to 50 monitors' }, 400);
  try {
    return c.json(await createMonitor(db, c.get('site'), b));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.patch('/api/sites/:id/monitors/:mid', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  try {
    const m = await updateMonitor(db, c.get('site'), c.req.param('mid'), b);
    return m ? c.json(m) : c.json({ error: 'not found' }, 404);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.delete('/api/sites/:id/monitors/:mid', async (c) => {
  await deleteMonitor(db, c.get('site'), c.req.param('mid'));
  return c.json({ ok: true });
});
app.get('/api/sites/:id/monitors/:mid/checks', async (c) => {
  const d = await monitorChecks(makeCtx(c), c.req.param('mid'));
  return d ? c.json(d) : c.json({ error: 'not found' }, 404);
});
// Check now (also how "Add monitor" shows the first result straight away).
app.post('/api/sites/:id/monitors/:mid/check', async (c) => {
  const m = await db.prepare('SELECT * FROM monitors WHERE site_id = ? AND id = ?').bind(c.get('site').id, c.req.param('mid')).first<MonitorRow>();
  if (!m) return c.json({ error: 'not found' }, 404);
  const result = await runCheck(m);
  const next = await applyCheck(db, m, result);
  if (next.event) bus.emit(next.event, { site: c.get('site'), monitor: { ...m, status: next.status }, cause: result.error, downForMs: next.downForMs });
  return c.json(result);
});

// ---------- other payment providers

app.get('/api/sites/:id/providers', async (c) => c.json(await listConnections(db, c.get('site'))));
app.put('/api/sites/:id/providers/:provider', async (c) => {
  const b = await c.req.json<{ secret?: string; extra?: Record<string, unknown> }>().catch(() => ({}));
  try {
    await saveConnection(db, c.get('site'), c.req.param('provider'), b);
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.delete('/api/sites/:id/providers/:provider', async (c) => {
  await deleteConnection(db, c.get('site'), c.req.param('provider'));
  return c.json({ ok: true });
});

// ---------- API keys, Ask AI

app.get('/api/keys', async (c) => c.json({ keys: await listKeys(db), ai: aiConfigured() }));
app.post('/api/keys', async (c) => {
  const b = await c.req.json<{ name?: string; site_id?: string | null }>().catch(() => ({}) as { name?: string; site_id?: string | null });
  if (b.site_id && !(await db.prepare('SELECT 1 FROM sites WHERE id = ?').bind(b.site_id).first())) return c.json({ error: 'site not found' }, 404);
  if ((await listKeys(db)).length >= 50) return c.json({ error: 'Up to 50 API keys' }, 400);
  return c.json(await createKey(db, b.name ?? '', b.site_id || null));
});
app.delete('/api/keys/:kid', async (c) => {
  await deleteKey(db, c.req.param('kid'));
  return c.json({ ok: true });
});

app.get('/api/sites/:id/ask', async (c) => c.json({ configured: aiConfigured(), conversations: await listConversations(db, c.get('site')) }));
app.get('/api/sites/:id/ask/:cid', async (c) => {
  const conv = await getConversation(db, c.get('site'), c.req.param('cid'));
  return conv ? c.json(conv) : c.json({ error: 'not found' }, 404);
});
app.delete('/api/sites/:id/ask/:cid', async (c) => {
  await deleteConversation(db, c.get('site'), c.req.param('cid'));
  return c.json({ ok: true });
});
app.post('/api/sites/:id/ask', async (c) => {
  const b = await c.req.json<{ question?: string; conversation?: string | null }>().catch(() => ({}) as { question?: string; conversation?: string | null });
  try {
    return c.json(await ask(c.get('site'), b.question ?? '', b.conversation));
  } catch (e) {
    if (e instanceof AiError) return c.json({ error: e.message }, e.status as 400);
    throw e;
  }
});

// ---------- alerts and email reports

app.get('/api/sites/:id/alerts', async (c) => {
  const site = c.get('site');
  rememberOrigin(publicOrigin(c));
  const [channels, rules, log, reports] = await Promise.all([listChannels(db, site), listRules(db, site), alertLog(db, site), listSubscriptions(db, site)]);
  return c.json({
    email_configured: emailConfigured(),
    channels: channels.map(publicChannel),
    rules: rules.map((r) => ({ ...r, label: RULES[r.kind].label, about: RULES[r.kind].about, has_threshold: RULES[r.kind].threshold !== null })),
    log,
    reports,
  });
});
app.post('/api/sites/:id/alerts/channels', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  const n = (await listChannels(db, c.get('site'))).length;
  if (n >= 20) return c.json({ error: 'Up to 20 channels per site' }, 400);
  try {
    return c.json(publicChannel(await createChannel(db, c.get('site'), b)));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.patch('/api/sites/:id/alerts/channels/:cid', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  const ch = await updateChannel(db, c.get('site'), c.req.param('cid'), b);
  return ch ? c.json(publicChannel(ch)) : c.json({ error: 'not found' }, 404);
});
app.delete('/api/sites/:id/alerts/channels/:cid', async (c) => {
  await deleteChannel(db, c.get('site'), c.req.param('cid'));
  return c.json({ ok: true });
});
app.post('/api/sites/:id/alerts/channels/:cid/test', async (c) => {
  const site = c.get('site');
  rememberOrigin(publicOrigin(c));
  const ch = (await listChannels(db, site)).find((x) => x.id === c.req.param('cid'));
  if (!ch) return c.json({ error: 'not found' }, 404);
  const [r] = await send(db, site, 'test', { title: `Test alert from GI Tracker`, text: `Alerts for ${site.domain} will arrive here.`, path: `/site/${site.id}/settings` }, [ch]);
  return c.json(r);
});
app.patch('/api/sites/:id/alerts/rules/:kind', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  try {
    const r = await updateRule(db, c.get('site'), c.req.param('kind'), b);
    return r ? c.json(r) : c.json({ error: 'not found' }, 404);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.post('/api/sites/:id/reports', async (c) => {
  const b = await c.req.json<{ email?: string; frequency?: string }>().catch(() => ({}) as { email?: string; frequency?: string });
  try {
    await subscribe(db, c.get('site'), b.email, b.frequency);
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
app.delete('/api/sites/:id/reports', async (c) => {
  await unsubscribe(db, c.get('site'), c.req.query('email') ?? '', c.req.query('frequency') ?? '');
  return c.json({ ok: true });
});
app.post('/api/sites/:id/reports/preview', async (c) => {
  const b = await c.req.json<{ email?: string; frequency?: string }>().catch(() => ({}) as { email?: string; frequency?: string });
  if (!emailConfigured()) return c.json({ error: 'Email needs RESEND_API_KEY and EMAIL_FROM in the server settings first.' }, 400);
  if (!b.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return c.json({ error: 'Enter an email address' }, 400);
  const r = await sendPreview(db, c.get('site'), b.email, b.frequency === 'monthly' ? 'monthly' : ('weekly' as Frequency));
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, 502);
});

// One custom event: completions over time and its properties (?name=signup).
app.get('/api/sites/:id/event', async (c) => {
  const name = c.req.query('name');
  if (!name) return c.json({ error: 'name is required' }, 400);
  return c.json(await eventDetail(makeCtx(c), name.slice(0, 120)));
});

// Retention cohorts by first visit (?unit=week|month).
app.get('/api/sites/:id/retention', async (c) =>
  c.json(await retention(makeCtx(c), c.req.query('unit') === 'month' ? 'month' : 'week')),
);

/** Raw data for the selected dates as CSV: ?type=sessions|events|payments (up to 100,000 rows). */
const EXPORTS: Record<string, { columns: string[]; sql: string; time: string }> = {
  sessions: {
    columns: ['started_at', 'id', 'visitor_id', 'duration_ms', 'pageviews', 'goals', 'entry_page', 'exit_page', 'hostname', 'referrer', 'source', 'channel',
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'country', 'region', 'city', 'browser', 'os', 'device'],
    sql: `SELECT TO_CHAR(TO_TIMESTAMP(started_at / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at, id, visitor_id,
            duration AS duration_ms, pageviews, goals, entry_page, exit_page, hostname, referrer, source, channel, utm_source, utm_medium,
            utm_campaign, utm_term, utm_content, ref, country, region, city, browser, os, device FROM sessions`,
    time: 'started_at',
  },
  events: {
    columns: ['ts', 'type', 'name', 'path', 'props', 'engaged_ms', 'scroll', 'session_id', 'visitor_id'],
    sql: `SELECT TO_CHAR(TO_TIMESTAMP(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ts, type, name, path, props, engaged_ms, scroll,
            session_id, visitor_id FROM events`,
    time: 'ts',
  },
  payments: {
    columns: ['ts', 'id', 'provider', 'kind', 'amount', 'currency', 'orig_amount', 'orig_currency', 'fee', 'method', 'verified', 'matched_by',
      'visitor_id', 'session_id', 'customer_id', 'email', 'name', 'order_id', 'subscription_id', 'product_id', 'renewal'],
    sql: `SELECT TO_CHAR(TO_TIMESTAMP(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ts, id, provider, kind, amount, currency,
            orig_amount, orig_currency, fee, method, verified, matched_by, visitor_id, session_id, customer_id, email, name, order_id,
            subscription_id, product_id, renewal FROM payments`,
    time: 'ts',
  },
};
app.get('/api/sites/:id/export', async (c) => {
  const type = c.req.query('type') ?? 'sessions';
  const ex = EXPORTS[type];
  if (!ex) return c.json({ error: 'type must be sessions, events or payments' }, 400);
  const { site, range } = makeCtx(c);
  const rows = await db
    .prepare(`${ex.sql} WHERE site_id = ? AND ${ex.time} >= ? AND ${ex.time} < ? ORDER BY ${ex.time} LIMIT 100000`)
    .bind(site.id, range.from, range.to)
    .all();
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', `attachment; filename="${site.domain}-${type}-${day(range.from)}-to-${day(range.to)}.csv"`);
  return c.body(toCsv(ex.columns, rows.results));
});

app.post('/api/sites/:id/rematch', async (c) => c.json(await rematchPayments(db, c.get('site'))));

/** Import payments from the Razorpay API: { days } back from now (max 365). Also tests the API keys. */
app.post('/api/sites/:id/razorpay/sync', async (c) => {
  const b = await c.req.json<{ days?: number }>().catch(() => ({}) as { days?: number });
  const days = Math.max(1, Math.min(365, Math.round(Number(b.days) || 30)));
  try {
    const r = await syncRazorpay(db, c.get('site'), Date.now() - days * 86_400_000);
    forgetSite(c.get('site').id);
    return c.json({ ok: true, days, ...r });
  } catch (e) {
    if (e instanceof RazorpayApiError) return c.json({ error: e.message }, 400);
    throw e;
  }
});
app.get('/api/sites/:id/customers', async (c) => c.json(await customers(makeCtx(c))));
app.get('/api/sites/:id/visitors', async (c) => c.json(await visitors(makeCtx(c))));
app.get('/api/sites/:id/visitors/:vid', async (c) =>
  c.json(await visitorProfile(db, c.get('site'), c.req.param('vid'))),
);

// History imports (Plausible export, GA4 exploration CSVs). The browser unzips and sends the CSV texts.
app.get('/api/sites/:id/imports', async (c) => c.json(await listImports(db, c.get('site').id)));
app.post('/api/sites/:id/imports', async (c) => {
  const b = await c.req.json<{ files?: { name?: unknown; text?: unknown }[] }>().catch(() => ({}) as { files?: undefined });
  const files = (Array.isArray(b.files) ? b.files : [])
    .filter((f) => typeof f?.name === 'string' && typeof f?.text === 'string')
    .map((f) => ({ name: String(f.name).slice(0, 200), text: String(f.text) }));
  if (!files.length) return c.json({ error: 'Choose the CSV files (or the .zip) to import.' }, 400);
  try {
    const result = await runImport(db, c.get('site'), files);
    siteChanged(c.get('site').id);
    return c.json(result);
  } catch (e) {
    if (e instanceof ImportError) return c.json({ error: e.message }, 400);
    throw e;
  }
});
app.delete('/api/sites/:id/imports/:iid', async (c) => {
  const ok = await deleteImport(db, c.get('site').id, c.req.param('iid'));
  return ok ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
});

app.get('/api/sites/:id/funnels', funnelsHandler);

app.post('/api/sites/:id/funnels', async (c) => {
  const b = await c.req.json<{ name?: string; steps?: FunnelStep[] }>().catch(() => ({}) as { name?: string; steps?: FunnelStep[] });
  const steps = (b.steps ?? [])
    .filter((s) => (s.type === 'page' || s.type === 'goal') && typeof s.value === 'string' && s.value.trim())
    .slice(0, 10)
    .map((s) => ({ type: s.type, value: s.value.trim().slice(0, 200) }));
  if (!b.name?.trim() || steps.length < 2) return c.json({ error: 'A funnel needs a name and at least 2 steps' }, 400);
  const id = randomId(8);
  await db.prepare('INSERT INTO funnels (id, site_id, name, steps, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, c.get('site').id, b.name.trim().slice(0, 100), JSON.stringify(steps), Date.now())
    .run();
  return c.json({ id, name: b.name.trim(), steps });
});

app.delete('/api/sites/:id/funnels/:fid', async (c) => {
  await db.prepare('DELETE FROM funnels WHERE id = ? AND site_id = ?').bind(c.req.param('fid'), c.get('site').id).run();
  return c.json({ ok: true });
});

app.get('/api/sites/:id/funnels/:fid/stats', funnelStatsHandler);

// ---------- public, read-only dashboards (from Open Analytics)
//
// Sites the owner marked "public" in their settings can be viewed by anyone, without logging in.
// Only aggregate stats are served here: no settings, API keys, webhook secrets, visitor names or
// emails, customer lists or per-visitor timelines, and nothing that writes.

const publicFields = (s: Site) => ({ id: s.id, name: s.name, domain: s.domain, timezone: s.timezone, currency: s.currency, created_at: s.created_at });

/** A short server-side cache (a minute; 10 s for the live map) and a per-IP limit on cache misses. */
const publicMisses = new Map<string, { minute: number; n: number }>();
const PUBLIC_MISSES_PER_MINUTE = 120;
const publicCache = async (c: Context<AppEnv>, next: Next) => {
  const key = c.req.url;
  const ttl = c.req.path.endsWith('/realtime') ? 10_000 : 60_000;
  const hit = publicCacheStore.get(key);
  if (hit && hit.at > Date.now() - ttl) return c.body(hit.body, hit.status as 200, { 'content-type': 'application/json' });
  const ip = clientIp(c);
  const minute = Math.floor(Date.now() / 60_000);
  const m = publicMisses.get(ip);
  const n = m?.minute === minute ? m.n + 1 : 1;
  publicMisses.set(ip, { minute, n });
  if (n > PUBLIC_MISSES_PER_MINUTE) return c.json({ error: 'Too many requests' }, 429);
  await next();
  if (c.res.status !== 200) return;
  if (publicCacheStore.size > 2000) publicCacheStore.clear();
  publicCacheStore.set(key, { at: Date.now(), body: await c.res.clone().text(), status: 200 });
};

const loadPublicSite = async (c: Context<AppEnv>, next: Next) => {
  const site = await db.prepare('SELECT * FROM sites WHERE id = ? AND public').bind(c.req.param('id')).first<Site>();
  if (!site) return c.json({ error: 'site not found' }, 404);
  c.set('site', site);
  await next();
};

// The public status page of a site's uptime monitors: names, status and history only (no URLs or settings).
app.get('/api/public/status/:id', publicCache, async (c) => {
  const site = await db.prepare('SELECT * FROM sites WHERE id = ? AND status_page').bind(c.req.param('id')).first<Site>();
  if (!site) return c.json({ error: 'not found' }, 404);
  return c.json({ site: { name: site.name, domain: site.domain, timezone: site.timezone }, ...(await uptimeSummary(db, site, { publicOnly: true })) });
});

app.get('/api/public/sites', publicCache, async (c) => {
  const r = await db.prepare('SELECT * FROM sites WHERE public ORDER BY created_at').all<Site>();
  return c.json(r.results.map(publicFields));
});
// Totals and sparklines for the public landing page's website cards.
app.get('/api/public/sites-overview', publicCache, async (c) => {
  const r = await db.prepare('SELECT id FROM sites WHERE public').all<{ id: string }>();
  return c.json(await sparklines(db, r.results.map((s) => s.id), c.req.query('period') ?? '30d'));
});
app.use('/api/public/sites/:id', publicCache, loadPublicSite);
app.use('/api/public/sites/:id/*', publicCache, loadPublicSite);
app.get('/api/public/sites/:id', (c) => c.json(publicFields(c.get('site'))));
app.get('/api/public/sites/:id/overview', overviewHandler);
app.get('/api/public/sites/:id/crawls', crawlsHandler);
app.get('/api/public/sites/:id/breakdown', breakdownHandler);
app.get('/api/public/sites/:id/funnels', funnelsHandler);
app.get('/api/public/sites/:id/funnels/:fid/stats', funnelStatsHandler);
// The live map: where people are and which pages they open. No names, emails, payments or amounts.
app.get('/api/public/sites/:id/realtime', async (c) => {
  const r = await realtime(db, c.get('site'));
  return c.json({
    ...r,
    visitors: (r.visitors as any[]).map(({ name: _n, email: _e, spent: _s, ...v }) => v),
    feed: r.feed.filter((f) => f.type === 'pageview' || f.type === 'goal').map((f) => ({ ...f, name: null })),
  });
});


// The dashboard and tracker (static files) are served by main.ts.

// ---------- read API and MCP server (API key, no cookies; any origin may call them)

const TOOL_ROUTES: Record<string, string> = { stats: 'get_stats', breakdown: 'get_breakdown', payments: 'get_payments', realtime: 'get_realtime', event: 'get_event', funnel: 'get_funnel', retention: 'get_retention', health: 'get_health' };
const v1 = new Hono<KeyEnv>();
v1.use('*', cors({ origin: '*', allowHeaders: ['authorization', 'content-type', 'x-api-key', 'mcp-protocol-version', 'mcp-session-id'], allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 }));
v1.use('*', async (c, next) => (c.req.method === 'OPTIONS' ? next() : requireKey(db)(c, next)));
v1.get('/sites', (c) => c.json(c.get('sites').map((s) => ({ id: s.id, domain: s.domain, name: s.name, currency: s.currency, timezone: s.timezone }))));
v1.get('/sites/:site/:what', async (c) => {
  const site = siteFor(c.get('sites'), c.req.param('site'));
  if (!site) return c.json({ error: 'site not found for this key' }, 404);
  const tool = toolByName.get(TOOL_ROUTES[c.req.param('what')] ?? '');
  if (!tool) return c.json({ error: `Unknown endpoint. Use one of: ${Object.keys(TOOL_ROUTES).join(', ')}` }, 404);
  const q = c.req.query();
  const input: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (k === 'filters' || k === 'steps') {
      try {
        input[k] = JSON.parse(v);
      } catch {
        return c.json({ error: `${k} must be JSON` }, 400);
      }
    } else if (k === 'limit') input[k] = Number(v);
    else input[k] = v;
  }
  if (tool.inputSchema.required.some((r) => input[r] === undefined)) return c.json({ error: `Missing: ${tool.inputSchema.required.join(', ')}` }, 400);
  return c.json(await tool.run(db, site, input));
});
app.route('/api/v1', v1);

const mcp = new Hono<KeyEnv>();
mcp.use('*', cors({ origin: '*', allowHeaders: ['authorization', 'content-type', 'x-api-key', 'mcp-protocol-version', 'mcp-session-id'], allowMethods: ['GET', 'POST', 'OPTIONS'], exposeHeaders: ['mcp-session-id'], maxAge: 86400 }));
// Stateless server: no server-sent stream to open.
mcp.get('/', (c) => c.json({ error: 'Use POST' }, 405));
mcp.post('/', requireKey(db), handleMcp);
app.route('/api/mcp', mcp);

app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

export default app;
