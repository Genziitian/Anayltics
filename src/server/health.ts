/**
 * Site health: web vitals and JavaScript errors from real visits, and uptime monitors with a public status page.
 * Status changes and new errors are published on `health` for alerts (alerts.ts).
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { METRICS, type Metric } from '../shared/vitals';
import { db as defaultDb, type Db } from './db';
import type { Site } from './env';
import { randomId } from './lib/crypto';
import type { Geo } from './lib/net';
import { bucketLabels, bucketSql, startOfDay } from './lib/time';
import type { ParsedUA } from './lib/ua';
import { filterSql, type makeCtx } from './stats';

type Ctx = ReturnType<typeof makeCtx>;

export interface MonitorRow {
  id: string;
  site_id: string;
  name: string;
  url: string;
  interval_s: number;
  timeout_ms: number;
  expect_status: number | null;
  keyword: string | null;
  enabled: boolean;
  on_status_page: boolean;
  status: 'up' | 'down' | 'unknown';
  status_since: number | null;
  fails: number;
  last_checked_at: number | null;
  created_at: number;
}

export interface ErrorGroup {
  site_id: string;
  id: string;
  message: string;
  source: string | null;
}

/** monitorDown / monitorUp: { site, monitor, cause?, downForMs? }; newError: { site, group, reopened } */
export const health = new EventEmitter();
health.setMaxListeners(20);

// ---------- web vitals

const num = (v: unknown, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 1000) / 1000 : null;
};

export async function recordVitals(db: Db, site: Site, p: Record<string, unknown>, path: string, sid: string, ua: ParsedUA, geo: Geo, now: number) {
  const v = { lcp: num(p.lcp, 120_000), inp: num(p.inp, 60_000), cls: num(p.cls, 50), fcp: num(p.fcp, 120_000), ttfb: num(p.ttfb, 120_000) };
  if (Object.values(v).every((x) => x === null)) return;
  await db
    .prepare('INSERT INTO vitals (site_id, ts, session_id, path, device, browser, country, lcp, inp, cls, fcp, ttfb) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(site.id, now, sid, path, ua.device, ua.browser, geo.country, v.lcp, v.inp, v.cls, v.fcp, v.ttfb)
    .run();
}

/** p75 of every metric, and how many page loads were good / needs improvement / poor for each. */
const P75 = METRICS.map((m) => `PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY v.${m.key}) AS ${m.key}`).join(', ');
const BANDS = METRICS.map(
  (m) =>
    `COUNT(v.${m.key}) FILTER (WHERE v.${m.key} <= ${m.good}) AS ${m.key}_good,
     COUNT(v.${m.key}) FILTER (WHERE v.${m.key} > ${m.good} AND v.${m.key} <= ${m.poor}) AS ${m.key}_ni,
     COUNT(v.${m.key}) FILTER (WHERE v.${m.key} > ${m.poor}) AS ${m.key}_poor`,
).join(', ');

function vitalsWhere(ctx: Ctx) {
  const f = filterSql(ctx.filters);
  const join = f.sql ? 'JOIN sessions s ON s.site_id = v.site_id AND s.id = v.session_id' : '';
  return { from: `FROM vitals v ${join} WHERE v.site_id = ? AND v.ts >= ? AND v.ts < ?${f.sql}`, params: [ctx.site.id, ctx.range.from, ctx.range.to, ...f.params] };
}

export async function vitalsStats(ctx: Ctx) {
  const { db, range } = ctx;
  const w = vitalsWhere(ctx);
  const b = bucketSql('v.ts', range.granularity, ctx.offset);
  const [totals, pages, devices, series] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n, ${P75}, ${BANDS} ${w.from}`).bind(...w.params),
    db.prepare(`SELECT v.path, COUNT(*) AS n, ${P75} ${w.from} GROUP BY v.path ORDER BY n DESC LIMIT 50`).bind(...w.params),
    db.prepare(`SELECT COALESCE(v.device, 'Unknown') AS device, COUNT(*) AS n, ${P75} ${w.from} GROUP BY 1 ORDER BY n DESC`).bind(...w.params),
    db.prepare(`SELECT ${b} AS b, ${P75} ${w.from} GROUP BY b`).bind(...w.params),
  ]);
  const t = totals.results[0] as Record<string, number | null>;
  const byBucket = new Map((series.results as Record<string, any>[]).map((r) => [r.b, r]));
  return {
    granularity: range.granularity,
    samples: Number(t.n) || 0,
    p75: Object.fromEntries(METRICS.map((m) => [m.key, t[m.key]])) as Record<Metric, number | null>,
    bands: Object.fromEntries(METRICS.map((m) => [m.key, { good: Number(t[`${m.key}_good`]), ni: Number(t[`${m.key}_ni`]), poor: Number(t[`${m.key}_poor`]) }])),
    pages: pages.results,
    devices: devices.results,
    series: bucketLabels(range, ctx.offset).map((bucket) => ({ bucket, ...Object.fromEntries(METRICS.map((m) => [m.key, byBucket.get(bucket)?.[m.key] ?? null])) })),
  };
}

// ---------- JavaScript errors

/**
 * Errors with the same message thrown from the same file are one group. Long numbers and ids are blanked and
 * build hashes are dropped from file names, so a redeploy doesn't split a group in two.
 */
export function errorFingerprint(message: string, stack: string | null): { id: string; message: string; source: string | null } {
  const msg = message.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Unknown error';
  const norm = msg.replace(/\b[0-9a-f]{8,}\b/gi, '…').replace(/\d{3,}/g, 'N');
  const frame = (stack ?? '').split('\n').map((l) => /(https?:\/\/[^\s)]+?):(\d+)(?::\d+)?\)?\s*$/.exec(l.trim())).find(Boolean);
  let source: string | null = null;
  let file = '';
  if (frame) {
    try {
      const u = new URL(frame[1]);
      file = u.pathname.replace(/[-.][A-Za-z0-9_]{8,}(?=\.m?js$)/, '');
      source = `${u.pathname}:${frame[2]}`;
    } catch {}
  }
  return { id: createHash('sha1').update(`${norm}|${file}`).digest('hex').slice(0, 16), message: msg, source };
}

export async function recordError(db: Db, site: Site, p: Record<string, unknown>, message: string, path: string, vid: string, sid: string, ua: ParsedUA, now: number) {
  const stack = typeof p.stack === 'string' ? p.stack.slice(0, 4000) : null;
  // Errors from browser extensions aren't the site's.
  if (stack && /(chrome|moz|safari(-web)?)-extension:\/\//.test(stack)) return;
  const fp = errorFingerprint(message, stack);
  const [group] = await db.batch([
    db
      .prepare(
        `INSERT INTO error_groups (site_id, id, message, source, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (site_id, id) DO UPDATE SET last_seen = EXCLUDED.last_seen, resolved_at = NULL
         RETURNING (xmax = 0) AS inserted, (SELECT resolved_at FROM error_groups WHERE site_id = ? AND id = ?) AS was_resolved`,
      )
      .bind(site.id, fp.id, fp.message, fp.source, now, now, site.id, fp.id),
    db
      .prepare('INSERT INTO errors (site_id, group_id, ts, session_id, visitor_id, path, browser, os, device, stack) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(site.id, fp.id, now, sid, vid, path, ua.browser, ua.os, ua.device, stack),
  ]);
  const row = group.results[0] as { inserted: boolean; was_resolved: number | null } | undefined;
  if (row?.inserted || row?.was_resolved) {
    health.emit('newError', { site, group: { site_id: site.id, id: fp.id, message: fp.message, source: fp.source }, reopened: !row.inserted, path });
  }
}

export async function errorList(ctx: Ctx) {
  const { db, site, range } = ctx;
  const f = filterSql(ctx.filters);
  const join = f.sql ? 'JOIN sessions s ON s.site_id = e.site_id AND s.id = e.session_id' : '';
  const where = `FROM errors e ${join} WHERE e.site_id = ? AND e.ts >= ? AND e.ts < ?${f.sql}`;
  const params = [site.id, range.from, range.to, ...f.params];
  const b = bucketSql('e.ts', range.granularity, ctx.offset);
  const [groups, totals, series] = await db.batch([
    db
      .prepare(
        `SELECT g.id, g.message, g.source, g.first_seen, g.last_seen, g.resolved_at, x.n, x.sessions, x.visitors
         FROM (SELECT e.group_id, COUNT(*) AS n, COUNT(DISTINCT e.session_id) AS sessions, COUNT(DISTINCT e.visitor_id) AS visitors ${where} GROUP BY e.group_id) x
         JOIN error_groups g ON g.site_id = ? AND g.id = x.group_id
         ORDER BY x.n DESC LIMIT 200`,
      )
      .bind(...params, site.id),
    db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT e.session_id) AS sessions ${where}`).bind(...params),
    db.prepare(`SELECT ${b} AS b, COUNT(*) AS n ${where} GROUP BY b`).bind(...params),
  ]);
  const byBucket = new Map((series.results as { b: string; n: number }[]).map((r) => [r.b, r.n]));
  const t = totals.results[0] as { n: number; sessions: number };
  return {
    granularity: range.granularity,
    total: Number(t.n) || 0,
    sessions: Number(t.sessions) || 0,
    groups: groups.results,
    series: bucketLabels(range, ctx.offset).map((bucket) => ({ bucket, n: byBucket.get(bucket) ?? 0 })),
  };
}

export async function errorDetail(ctx: Ctx, groupId: string) {
  const { db, site, range } = ctx;
  const where = 'FROM errors e WHERE e.site_id = ? AND e.group_id = ? AND e.ts >= ? AND e.ts < ?';
  const params = [site.id, groupId, range.from, range.to];
  const b = bucketSql('e.ts', range.granularity, ctx.offset);
  const [group, series, pages, browsers, oses, samples] = await db.batch([
    db.prepare('SELECT * FROM error_groups WHERE site_id = ? AND id = ?').bind(site.id, groupId),
    db.prepare(`SELECT ${b} AS b, COUNT(*) AS n ${where} GROUP BY b`).bind(...params),
    db.prepare(`SELECT e.path AS label, COUNT(*) AS n ${where} GROUP BY 1 ORDER BY n DESC LIMIT 10`).bind(...params),
    db.prepare(`SELECT COALESCE(e.browser, 'Unknown') AS label, COUNT(*) AS n ${where} GROUP BY 1 ORDER BY n DESC LIMIT 10`).bind(...params),
    db.prepare(`SELECT COALESCE(e.os, 'Unknown') AS label, COUNT(*) AS n ${where} GROUP BY 1 ORDER BY n DESC LIMIT 10`).bind(...params),
    db.prepare(`SELECT e.ts, e.path, e.browser, e.os, e.device, e.stack, e.visitor_id ${where} ORDER BY e.ts DESC LIMIT 5`).bind(...params),
  ]);
  if (!group.results[0]) return null;
  const byBucket = new Map((series.results as { b: string; n: number }[]).map((r) => [r.b, r.n]));
  return {
    group: group.results[0],
    granularity: range.granularity,
    series: bucketLabels(range, ctx.offset).map((bucket) => ({ bucket, n: byBucket.get(bucket) ?? 0 })),
    pages: pages.results,
    browsers: browsers.results,
    os: oses.results,
    samples: samples.results,
  };
}

export async function setResolved(db: Db, site: Site, groupId: string, resolved: boolean) {
  const r = await db
    .prepare('UPDATE error_groups SET resolved_at = ? WHERE site_id = ? AND id = ?')
    .bind(resolved ? Date.now() : null, site.id, groupId)
    .run();
  return r.changes > 0;
}

// ---------- uptime monitors

/** A URL that the checker may call: http(s) only. */
export function validMonitorUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    return /^https?:$/.test(u.protocol) ? u.toString().slice(0, 2000) : null;
  } catch {
    return null;
  }
}

export async function createMonitor(db: Db, site: Site, b: Record<string, unknown>) {
  const url = validMonitorUrl(b.url);
  if (!url) throw new Error('Enter a full URL starting with https://');
  const m = {
    id: randomId(8),
    name: (typeof b.name === 'string' && b.name.trim() ? b.name.trim() : new URL(url).host).slice(0, 80),
    url,
    interval_s: [60, 120, 300, 600].includes(Number(b.interval_s)) ? Number(b.interval_s) : 60,
    timeout_ms: Math.max(2000, Math.min(30_000, Number(b.timeout_ms) || 10_000)),
    expect_status: Number.isInteger(Number(b.expect_status)) && Number(b.expect_status) >= 100 && Number(b.expect_status) < 600 ? Number(b.expect_status) : null,
    keyword: typeof b.keyword === 'string' && b.keyword.trim() ? b.keyword.trim().slice(0, 200) : null,
    on_status_page: b.on_status_page !== false,
  };
  await db
    .prepare(
      `INSERT INTO monitors (id, site_id, name, url, interval_s, timeout_ms, expect_status, keyword, on_status_page, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(m.id, site.id, m.name, m.url, m.interval_s, m.timeout_ms, m.expect_status, m.keyword, m.on_status_page, Date.now())
    .run();
  return m;
}

export async function updateMonitor(db: Db, site: Site, id: string, b: Record<string, unknown>) {
  const cur = await db.prepare('SELECT * FROM monitors WHERE site_id = ? AND id = ?').bind(site.id, id).first<MonitorRow>();
  if (!cur) return null;
  const next = { ...cur };
  if (b.url !== undefined) {
    const url = validMonitorUrl(b.url);
    if (!url) throw new Error('Enter a full URL starting with https://');
    next.url = url;
  }
  if (typeof b.name === 'string' && b.name.trim()) next.name = b.name.trim().slice(0, 80);
  if ([60, 120, 300, 600].includes(Number(b.interval_s))) next.interval_s = Number(b.interval_s);
  if (b.expect_status !== undefined) next.expect_status = Number(b.expect_status) >= 100 && Number(b.expect_status) < 600 ? Number(b.expect_status) : null;
  if (b.keyword !== undefined) next.keyword = typeof b.keyword === 'string' && b.keyword.trim() ? b.keyword.trim().slice(0, 200) : null;
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
  if (typeof b.on_status_page === 'boolean') next.on_status_page = b.on_status_page;
  await db
    .prepare('UPDATE monitors SET name = ?, url = ?, interval_s = ?, expect_status = ?, keyword = ?, enabled = ?, on_status_page = ? WHERE id = ?')
    .bind(next.name, next.url, next.interval_s, next.expect_status, next.keyword, next.enabled, next.on_status_page, id)
    .run();
  return next;
}

export async function deleteMonitor(db: Db, site: Site, id: string) {
  await db.batch([
    db.prepare('DELETE FROM monitor_checks WHERE monitor_id = (SELECT id FROM monitors WHERE site_id = ? AND id = ?)').bind(site.id, id),
    db.prepare('DELETE FROM incidents WHERE site_id = ? AND monitor_id = ?').bind(site.id, id),
    db.prepare('DELETE FROM monitors WHERE site_id = ? AND id = ?').bind(site.id, id),
  ]);
}

/** One HTTP check. Up means the expected status (any 2xx/3xx by default) and, if set, the keyword in the page. */
export async function runCheck(m: Pick<MonitorRow, 'url' | 'timeout_ms' | 'expect_status' | 'keyword'>, fetchImpl: typeof fetch = fetch) {
  const started = Date.now();
  try {
    const res = await fetchImpl(m.url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(m.timeout_ms),
      headers: { 'user-agent': 'GI Tracker uptime monitor', accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
    });
    let ok = m.expect_status ? res.status === m.expect_status : res.status < 400;
    let error: string | null = ok ? null : `HTTP ${res.status}`;
    if (ok && m.keyword) {
      const text = (await res.text()).slice(0, 2_000_000);
      if (!text.includes(m.keyword)) {
        ok = false;
        error = `"${m.keyword}" not found on the page`;
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
    return { ok, status: res.status, ms: Date.now() - started, error };
  } catch (e) {
    const err = e as Error;
    const msg = err.name === 'TimeoutError' ? `Timed out after ${m.timeout_ms / 1000}s` : networkError(err);
    return { ok: false, status: null, ms: Date.now() - started, error: String(msg).slice(0, 200) };
  }
}

const NETWORK_ERRORS: Record<string, string> = {
  ECONNREFUSED: 'Connection refused',
  ECONNRESET: 'Connection reset',
  ENOTFOUND: 'Domain not found (DNS)',
  EAI_AGAIN: 'DNS lookup failed',
  ETIMEDOUT: 'Connection timed out',
  EHOSTUNREACH: 'Host unreachable',
  ENETUNREACH: 'Network unreachable',
  UND_ERR_CONNECT_TIMEOUT: 'Connection timed out',
  UND_ERR_SOCKET: 'Connection closed unexpectedly',
};

/** Node's fetch says only "fetch failed"; the reason (refused, DNS, certificate…) is in its cause. */
function networkError(err: Error): string {
  type Cause = { code?: string; message?: string; errors?: Cause[] };
  const cause = (err as Error & { cause?: Cause }).cause;
  const inner = cause?.errors?.[0] ?? cause;
  const code = inner?.code ?? cause?.code;
  if (code && NETWORK_ERRORS[code]) return NETWORK_ERRORS[code];
  if (code && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return `SSL certificate problem (${code})`;
  return inner?.message || code || err.message;
}

/**
 * Record a check and move the monitor between up and down. Down needs two failed checks in a row (the second
 * comes 20 seconds after the first), so one dropped request doesn't page anyone.
 */
export async function applyCheck(db: Db, m: MonitorRow, r: Awaited<ReturnType<typeof runCheck>>, now = Date.now()) {
  const fails = r.ok ? 0 : m.fails + 1;
  let status = m.status;
  let since = m.status_since;
  const stmts = [db.prepare('INSERT INTO monitor_checks (monitor_id, ts, ok, status, ms, error) VALUES (?, ?, ?, ?, ?, ?)').bind(m.id, now, r.ok, r.status, r.ms, r.error)];
  let event: 'monitorDown' | 'monitorUp' | null = null;
  if (r.ok && m.status !== 'up') {
    if (m.status === 'down') {
      stmts.push(db.prepare('UPDATE incidents SET ended_at = ? WHERE monitor_id = ? AND ended_at IS NULL').bind(now, m.id));
      event = 'monitorUp';
    }
    status = 'up';
    since = now;
  } else if (!r.ok && fails >= 2 && m.status !== 'down') {
    stmts.push(db.prepare('INSERT INTO incidents (monitor_id, site_id, started_at, cause) VALUES (?, ?, ?, ?)').bind(m.id, m.site_id, now, r.error));
    status = 'down';
    since = now;
    event = 'monitorDown';
  }
  // After a first failure, check again in 20 seconds instead of waiting a whole interval.
  const checkedAt = !r.ok && fails === 1 ? now - m.interval_s * 1000 + 20_000 : now;
  stmts.push(db.prepare('UPDATE monitors SET status = ?, status_since = ?, fails = ?, last_checked_at = ? WHERE id = ?').bind(status, since, fails, checkedAt, m.id));
  await db.batch(stmts);
  return { status, event, downForMs: event === 'monitorUp' && m.status_since ? now - m.status_since : null };
}

let uptimeRunning = false;
/** Every 15 seconds, check the monitors that are due. Runs in one instance only (a Postgres advisory lock). */
export async function startUptimeLoop(db: Db = defaultDb, getSite: (id: string) => Promise<Site | null>) {
  const lockClient = await db.pool.connect();
  const locked = (await lockClient.query('SELECT pg_try_advisory_lock(735001) AS ok')).rows[0]?.ok;
  if (!locked) {
    lockClient.release();
    return;
  }
  const tick = async () => {
    if (uptimeRunning) return;
    uptimeRunning = true;
    try {
      const now = Date.now();
      const due = await db
        .prepare('SELECT * FROM monitors WHERE enabled AND (last_checked_at IS NULL OR last_checked_at + interval_s * 1000 <= ?) ORDER BY last_checked_at NULLS FIRST LIMIT 50')
        .bind(now)
        .all<MonitorRow>();
      // Ten at a time, so a few slow sites can't hold up the rest.
      for (let i = 0; i < due.results.length; i += 10) {
        await Promise.all(
          due.results.slice(i, i + 10).map(async (m) => {
            const result = await runCheck(m);
            const next = await applyCheck(db, m, result);
            if (next.event) {
              const site = await getSite(m.site_id);
              if (site) health.emit(next.event, { site, monitor: { ...m, status: next.status }, cause: result.error, downForMs: next.downForMs });
            }
          }),
        );
      }
    } catch (e) {
      console.warn('uptime check failed:', (e as Error).message);
    } finally {
      uptimeRunning = false;
    }
  };
  setInterval(tick, 15_000).unref();
  setTimeout(tick, 5_000).unref();
}

/** Every monitor of a site: status, uptime over 24h / 7d / 30d / 90d, response time, and one bar per day for 90 days. */
export async function uptimeSummary(db: Db, site: Site, opts: { publicOnly?: boolean } = {}) {
  const now = Date.now();
  const monitors = await db
    .prepare(`SELECT * FROM monitors WHERE site_id = ?${opts.publicOnly ? ' AND on_status_page AND enabled' : ''} ORDER BY created_at`)
    .bind(site.id)
    .all<MonitorRow>();
  if (!monitors.results.length) return { monitors: [], incidents: [] };
  const ids = monitors.results.map((m) => m.id);
  const day0 = startOfDay(now, site.timezone) - 89 * 86_400_000;
  const [windows, days, recent, incidents] = await db.batch([
    db
      .prepare(
        `SELECT monitor_id,
           AVG(ok::int) FILTER (WHERE ts > ?) AS d1, AVG(ok::int) FILTER (WHERE ts > ?) AS d7,
           AVG(ok::int) FILTER (WHERE ts > ?) AS d30, AVG(ok::int) AS d90,
           AVG(ms) FILTER (WHERE ts > ? AND ok) AS avg_ms
         FROM monitor_checks WHERE monitor_id = ANY(?) AND ts > ? GROUP BY monitor_id`,
      )
      .bind(now - 86_400_000, now - 7 * 86_400_000, now - 30 * 86_400_000, now - 86_400_000, ids, now - 90 * 86_400_000),
    db
      .prepare(
        `SELECT monitor_id, FLOOR((ts - ?) / 86400000)::int AS d, COUNT(*) AS total, COUNT(*) FILTER (WHERE NOT ok) AS failed
         FROM monitor_checks WHERE monitor_id = ANY(?) AND ts >= ? GROUP BY 1, 2`,
      )
      .bind(day0, ids, day0),
    db.prepare('SELECT DISTINCT ON (monitor_id) monitor_id, ts, ms, status, error FROM monitor_checks WHERE monitor_id = ANY(?) ORDER BY monitor_id, ts DESC').bind(ids),
    db
      .prepare('SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE i.monitor_id = ANY(?) AND i.started_at > ? ORDER BY i.started_at DESC LIMIT 50')
      .bind(ids, now - 90 * 86_400_000),
  ]);
  const win = new Map((windows.results as any[]).map((r) => [r.monitor_id, r]));
  const last = new Map((recent.results as any[]).map((r) => [r.monitor_id, r]));
  const dayRows = days.results as { monitor_id: string; d: number; total: number; failed: number }[];
  const dayLabel = (i: number) => new Date(day0 + i * 86_400_000 + 43_200_000).toISOString().slice(0, 10);
  return {
    monitors: monitors.results.map((m) => {
      const w = win.get(m.id) ?? {};
      const bars = Array.from({ length: 90 }, (_, i) => ({ day: dayLabel(i), total: 0, failed: 0 }));
      for (const r of dayRows) if (r.monitor_id === m.id && bars[r.d]) Object.assign(bars[r.d], { total: r.total, failed: r.failed });
      const base = {
        id: m.id,
        name: m.name,
        status: m.enabled ? m.status : 'paused',
        status_since: m.status_since,
        uptime: { d1: w.d1 ?? null, d7: w.d7 ?? null, d30: w.d30 ?? null, d90: w.d90 ?? null },
        days: bars,
      };
      // The public status page shows names and status only, never URLs or settings.
      return opts.publicOnly
        ? base
        : { ...base, url: m.url, interval_s: m.interval_s, expect_status: m.expect_status, keyword: m.keyword, enabled: m.enabled, on_status_page: m.on_status_page, avg_ms: w.avg_ms ?? null, last: last.get(m.id) ?? null };
    }),
    incidents: (incidents.results as any[]).map((i) => ({
      id: i.id,
      monitor: i.name,
      started_at: i.started_at,
      ended_at: i.ended_at,
      ...(opts.publicOnly ? {} : { cause: i.cause }),
    })),
  };
}

/** Response times of one monitor over the selected dates. */
export async function monitorChecks(ctx: Ctx, monitorId: string) {
  const { db, site, range } = ctx;
  const m = await db.prepare('SELECT id FROM monitors WHERE site_id = ? AND id = ?').bind(site.id, monitorId).first();
  if (!m) return null;
  const b = bucketSql('ts', range.granularity, ctx.offset);
  const rows = await db
    .prepare(
      `SELECT ${b} AS b, ROUND(AVG(ms) FILTER (WHERE ok)) AS avg_ms, ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ms) FILTER (WHERE ok)) AS p95_ms,
              COUNT(*) AS total, COUNT(*) FILTER (WHERE NOT ok) AS failed
       FROM monitor_checks WHERE monitor_id = ? AND ts >= ? AND ts < ? GROUP BY b`,
    )
    .bind(monitorId, range.from, range.to)
    .all<{ b: string; avg_ms: number | null; p95_ms: number | null; total: number; failed: number }>();
  const byBucket = new Map(rows.results.map((r) => [r.b, r]));
  return {
    granularity: range.granularity,
    series: bucketLabels(range, ctx.offset).map((bucket) => {
      const r = byBucket.get(bucket);
      return { bucket, avg_ms: r?.avg_ms ?? null, p95_ms: r?.p95_ms ?? null, total: r?.total ?? 0, failed: r?.failed ?? 0 };
    }),
  };
}
