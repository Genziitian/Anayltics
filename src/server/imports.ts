// Phase G: import history from Plausible (its CSV export) or Google Analytics 4 (CSV downloads of explorations).
//
// Both only have daily totals per dimension, not individual visits. Each day becomes that many ordinary sessions
// and pageview events, with sources, countries, devices, browsers, systems and entry pages spread to match the
// day's totals. So every report and filter covers the imported history, and each single breakdown adds up to the
// original numbers. Combinations across dimensions (say, Google visitors from Delhi) are only an estimate.
import { classify } from '../shared/sources';
import type { Db } from './db';
import type { Site } from './env';
import { randomId } from './lib/crypto';
import { tzOffset } from './lib/time';

const DAY = 86_400_000;
const MAX_VISITS = 3_000_000;

export class ImportError extends Error {}

// ---------- CSV

/** RFC 4180 rows. GA4 puts "# comment" lines before the header; those and blank lines are skipped. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(field), (field = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field), rows.push(row), (row = []), (field = '');
    } else field += ch;
  }
  if (field || row.length) row.push(field), rows.push(row);
  const lines = rows.filter((r) => r.some((c) => c.trim()) && !r[0].startsWith('#'));
  if (!lines.length) return [];
  const header = lines[0].map((h) => h.trim().toLowerCase());
  return lines.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

// ---------- the common shape both formats are read into

interface SourceValue {
  source: string | null;
  referrer: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
}
interface LocationValue {
  country: string | null;
  region: string | null;
  city: string | null;
}
type Counted<T> = { v: T; n: number };

interface ImportDay {
  visitors: number;
  visits: number;
  pageviews: number;
  bounces: number;
  /** Total visit time, seconds. */
  duration: number;
  sources: Counted<SourceValue>[];
  locations: Counted<LocationValue>[];
  devices: Counted<string>[];
  browsers: Counted<string>[];
  oses: Counted<string>[];
  entries: Counted<string>[];
  pages: Counted<string>[];
  goals: Counted<string>[];
}

type Days = Map<string, ImportDay>;

const num = (v: string | undefined) => {
  const n = Number((v ?? '').replace(/[,%\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const txt = (v: string | undefined) => (v && v !== '(not set)' && v !== '(none)' && v !== '(direct)' ? v.slice(0, 200) : null);

function day(days: Days, d: string): ImportDay {
  let x = days.get(d);
  if (!x) {
    x = { visitors: 0, visits: 0, pageviews: 0, bounces: 0, duration: 0, sources: [], locations: [], devices: [], browsers: [], oses: [], entries: [], pages: [], goals: [] };
    days.set(d, x);
  }
  return x;
}

const OS_NAMES: Record<string, string> = { mac: 'Mac OS', macintosh: 'Mac OS', 'mac os': 'Mac OS', macos: 'Mac OS', 'chrome os': 'Chrome OS', chromeos: 'Chrome OS', 'gnu/linux': 'Linux' };
const osName = (v: string | null) => (v ? OS_NAMES[v.toLowerCase()] ?? v : null);
const deviceName = (v: string | null) => (v ? v[0].toUpperCase() + v.slice(1).toLowerCase() : null);

// ---------- Plausible

/** Plausible's export: imported_visitors_*.csv, imported_sources_*.csv, imported_pages_*.csv and so on. */
function readPlausible(files: { name: string; text: string }[]): Days {
  const days: Days = new Map();
  const kind = (name: string) => /imported_([a-z_]+?)(?:_\d{8}_\d{8})?\.csv$/i.exec(name)?.[1]?.toLowerCase();
  for (const f of files) {
    const k = kind(f.name);
    for (const r of parseCsv(f.text)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '')) continue;
      const d = day(days, r.date);
      const n = num(r.visits) || num(r.visitors);
      if (k === 'visitors') {
        d.visitors += num(r.visitors);
        d.visits += num(r.visits);
        d.pageviews += num(r.pageviews);
        d.bounces += num(r.bounces);
        d.duration += num(r.visit_duration);
      } else if (k === 'sources') {
        const src = txt(r.source);
        d.sources.push({
          v: {
            source: src === 'Direct / None' ? null : src,
            referrer: txt(r.referrer),
            utm_source: txt(r.utm_source),
            utm_medium: txt(r.utm_medium),
            utm_campaign: txt(r.utm_campaign),
            utm_content: txt(r.utm_content),
            utm_term: txt(r.utm_term),
          },
          n,
        });
      } else if (k === 'locations') d.locations.push({ v: { country: txt(r.country)?.toUpperCase().slice(0, 2) ?? null, region: txt(r.region), city: txt(r.city) }, n });
      else if (k === 'devices') d.devices.push({ v: deviceName(txt(r.device))!, n });
      else if (k === 'browsers') d.browsers.push({ v: txt(r.browser)!, n });
      else if (k === 'operating_systems') d.oses.push({ v: osName(txt(r.operating_system))!, n });
      else if (k === 'entry_pages') d.entries.push({ v: txt(r.entry_page) ?? '/', n: num(r.entrances) || n });
      else if (k === 'pages') d.pages.push({ v: txt(r.page) ?? '/', n: num(r.pageviews) || n });
      else if (k === 'custom_events' && r.name && r.name !== 'pageview') d.goals.push({ v: r.name.slice(0, 64), n: num(r.events) || num(r.visitors) });
    }
  }
  return days;
}

// ---------- Google Analytics 4

let countryCodes: Map<string, string> | null = null;
/** GA4 names countries ("India"); GI Tracker stores ISO codes ("IN"). */
function countryCode(name: string | null): string | null {
  if (!name) return null;
  if (/^[A-Z]{2}$/.test(name)) return name;
  if (!countryCodes) {
    countryCodes = new Map();
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        try {
          const n = names.of(code);
          if (n && n !== code) countryCodes.set(n.toLowerCase(), code);
        } catch {}
      }
    for (const [alias, code] of [['united states', 'US'], ['united kingdom', 'GB'], ['south korea', 'KR'], ['russia', 'RU'], ['czechia', 'CZ'], ['türkiye', 'TR'], ['turkey', 'TR']]) countryCodes.set(alias, code);
  }
  return countryCodes.get(name.toLowerCase()) ?? null;
}

const pick = (r: Record<string, string>, ...names: string[]) => {
  for (const n of names) if (n in r) return r[n];
  return undefined;
};

/**
 * CSV downloads of GA4 Free-form explorations: rows by Date, with at most one dimension each (source, country,
 * city, device category, browser, operating system, landing page or page path), and metrics such as Sessions,
 * Total users, Views, Bounce rate / Engaged sessions and Average session duration.
 */
function readGa4(files: { name: string; text: string }[]): Days {
  const days: Days = new Map();
  const totals = new Set<string>();
  for (const f of files) {
    const rows = parseCsv(f.text);
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const dims = cols.filter((c) => !/^(date|sessions|total users|active users|new users|users|views|screen page views|views per session|bounce rate|engaged sessions|engagement rate|average session duration|user engagement duration|event count)$/.test(c));
    const dim = dims[0];
    for (const r of rows) {
      const raw = r.date ?? '';
      if (!/^\d{8}$/.test(raw)) continue; // the totals row and anything else
      const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
      const d = day(days, date);
      const sessions = num(r.sessions);
      const views = num(pick(r, 'views', 'screen page views'));
      if (!dim) {
        totals.add(date);
        d.visits += sessions;
        d.visitors += num(pick(r, 'total users', 'active users', 'users'));
        d.pageviews += views;
        const bounceRate = pick(r, 'bounce rate');
        const engaged = pick(r, 'engaged sessions');
        if (engaged !== undefined) d.bounces += Math.max(0, sessions - num(engaged));
        else if (bounceRate !== undefined) d.bounces += Math.round(sessions * (num(bounceRate) > 1 ? num(bounceRate) / 100 : num(bounceRate)));
        d.duration += num(pick(r, 'average session duration')) * sessions;
        continue;
      }
      const v = txt(r[dim]);
      const n = sessions || views || num(pick(r, 'total users', 'active users'));
      if (/source/.test(dim)) {
        const [src, medium] = (v ?? '').split(' / ');
        d.sources.push({ v: { source: txt(src), referrer: null, utm_medium: txt(medium) }, n });
      } else if (dim === 'country') d.locations.push({ v: { country: countryCode(v), region: null, city: null }, n });
      else if (dim === 'city') d.locations.push({ v: { country: null, region: null, city: v }, n });
      else if (dim === 'device category') d.devices.push({ v: deviceName(v)!, n });
      else if (dim === 'browser') d.browsers.push({ v: v!, n });
      else if (dim === 'operating system') d.oses.push({ v: osName(v)!, n });
      else if (/^landing page/.test(dim)) d.entries.push({ v: v ?? '/', n });
      else if (/^page path/.test(dim)) d.pages.push({ v: (v ?? '/').split('?')[0], n: views || n });
    }
  }
  // Without a totals file, a day's visits are what its dimension rows add up to.
  for (const [date, d] of days) {
    if (totals.has(date)) continue;
    const sum = (xs: Counted<unknown>[]) => xs.reduce((a, x) => a + x.n, 0);
    d.visits = Math.max(sum(d.sources), sum(d.devices), sum(d.entries), sum(d.locations), sum(d.browsers), sum(d.oses));
    d.visitors = d.visits;
    d.pageviews = Math.max(d.visits, sum(d.pages));
  }
  return days;
}

// ---------- turning a day into visits

function rand(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Exactly `total` values, in proportion to the counts (largest remainder), shuffled; null fills any gap. */
export function spread<T>(items: Counted<T>[], total: number, r: () => number): (T | null)[] {
  const valid = items.filter((x) => x.n > 0 && x.v != null);
  const sum = valid.reduce((a, x) => a + x.n, 0);
  const out: (T | null)[] = [];
  if (sum > 0) {
    const scale = Math.min(1, total / sum);
    const parts = valid.map((x) => ({ v: x.v, whole: Math.floor(x.n * scale), rest: x.n * scale - Math.floor(x.n * scale) }));
    let left = Math.min(total, Math.round(sum * scale)) - parts.reduce((a, p) => a + p.whole, 0);
    for (const p of [...parts].sort((a, b) => b.rest - a.rest)) if (left-- > 0) p.whole++;
    for (const p of parts) for (let i = 0; i < p.whole; i++) out.push(p.v);
  }
  while (out.length < total) out.push(null);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

interface Built {
  sessions: unknown[][];
  events: unknown[][];
}

function buildDay(site: Site, importId: string, date: string, d: ImportDay): Built {
  const V = Math.round(d.visits);
  if (V <= 0) return { sessions: [], events: [] };
  const r = rand([...(importId + date)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7));
  const U = Math.max(1, Math.min(V, Math.round(d.visitors) || V));
  const P = Math.max(V, Math.round(d.pageviews));
  const B = Math.max(0, Math.min(V - (P > V ? 1 : 0), Math.round(d.bounces)));
  const start = Date.parse(date + 'T00:00:00Z') - tzOffset(site.timezone, Date.parse(date + 'T12:00:00Z'));

  const sources = spread(d.sources, V, r);
  const locations = spread(d.locations, V, r);
  const devices = spread(d.devices, V, r);
  const browsers = spread(d.browsers, V, r);
  const oses = spread(d.oses, V, r);
  const entries = spread(d.entries, V, r);
  const goals = spread(d.goals, d.goals.reduce((a, g) => a + g.n, 0), r);

  // Bounced visits see one page; the remaining views go to the others.
  const views = new Array<number>(V).fill(1);
  const engaged = V - B;
  let extra = P - V;
  for (let i = 0; extra > 0 && engaged > 0; i = (i + 1) % engaged) views[B + i]++, extra--;
  const engagedTime = engaged ? (d.duration * 1000) / engaged : 0;

  // Pages other than the entry page, in proportion to each page's views.
  const pagePool = spread(d.pages, P - V, r).filter((p): p is string => !!p);
  let pi = 0;

  const sessions: unknown[][] = [];
  const events: unknown[][] = [];
  for (let i = 0; i < V; i++) {
    const sid = `imp-${importId}-${date}-${i}`;
    const vid = `imp-${importId}-${date}-v${i % U}`;
    const duration = i < B ? 0 : Math.round(engagedTime);
    const started = start + Math.floor(r() * Math.max(1, DAY - duration - 1000));
    const s = sources[i];
    const tag = s?.source ?? s?.utm_source ?? null;
    const refDomain = s?.referrer ? s.referrer.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] : null;
    const a = classify({ referrerDomain: refDomain, utmSource: tag?.toLowerCase() ?? null, utmMedium: s?.utm_medium ?? null });
    // classify lowercases unknown names; keep the original spelling ("Newsletter", not "newsletter").
    const source = tag && a.source === tag.toLowerCase() ? tag : a.source;
    const loc = locations[i];
    const entry = entries[i] ?? pagePool[pi % Math.max(1, pagePool.length)] ?? '/';
    const paths = [entry];
    for (let k = 1; k < views[i]; k++) paths.push(pagePool.length ? pagePool[pi++ % pagePool.length] : entry);
    const step = paths.length > 1 ? duration / (paths.length - 1) : 0;
    paths.forEach((p, k) => events.push([site.id, sid, vid, Math.round(started + k * step), 'pageview', null, p]));
    sessions.push([
      site.id, sid, vid, started, started + duration, duration, paths.length, 0, site.domain, entry, paths[paths.length - 1],
      s?.referrer ?? null, refDomain, source, a.channel, s?.utm_source ?? null, s?.utm_medium ?? null, s?.utm_campaign ?? null,
      s?.utm_term ?? null, s?.utm_content ?? null, loc?.country ?? null, loc?.region ?? null, loc?.city ?? null,
      browsers[i], oses[i], devices[i],
    ]);
  }
  // Custom events, each in a random engaged visit of the day (an event means the visit wasn't a bounce).
  for (const g of goals) {
    if (!g) continue;
    const s = sessions[engaged ? B + Math.floor(r() * engaged) : Math.floor(r() * V)];
    (s[7] as number)++;
    events.push([site.id, s[1], s[2], (s[3] as number) + 1000, 'goal', g, s[9]]);
  }
  return { sessions, events };
}

const SESSION_COLS =
  'site_id, id, visitor_id, started_at, last_seen_at, duration, pageviews, goals, hostname, entry_page, exit_page, referrer, referrer_domain, source, channel, utm_source, utm_medium, utm_campaign, utm_term, utm_content, country, region, city, browser, os, device';
const EVENT_COLS = 'site_id, session_id, visitor_id, ts, type, name, path';

async function insertRows(client: { query: (sql: string, params: unknown[]) => Promise<unknown> }, table: string, cols: string, rows: unknown[][]) {
  const width = cols.split(',').length;
  const per = Math.floor(30_000 / width);
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map((_, j) => '(' + Array.from({ length: width }, (_, k) => '$' + (j * width + k + 1)).join(', ') + ')').join(', ');
    await client.query(`INSERT INTO ${table} (${cols}) VALUES ${values}`, chunk.flat());
  }
}

// ---------- the import itself

export function detectSource(files: { name: string; text: string }[]): 'plausible' | 'ga4' | null {
  if (files.some((f) => /imported_[a-z_]+.*\.csv$/i.test(f.name))) return 'plausible';
  if (files.some((f) => parseCsv(f.text.slice(0, 20_000)).some((r) => /^\d{8}$/.test(r.date ?? '')))) return 'ga4';
  return null;
}

export async function runImport(db: Db, site: Site, files: { name: string; text: string }[]) {
  const source = detectSource(files);
  if (!source) throw new ImportError('These files don’t look like a Plausible export or a GA4 exploration CSV with a Date column.');
  const days = source === 'plausible' ? readPlausible(files) : readGa4(files);
  if (source === 'plausible' && ![...days.values()].some((d) => d.visits > 0)) {
    throw new ImportError('The Plausible export needs its imported_visitors CSV, which has the daily totals.');
  }

  // Never double count: skip days that already have tracked visits or an earlier import.
  const first = await db
    .prepare("SELECT MIN(started_at) AS t FROM sessions WHERE site_id = ? AND id NOT LIKE 'imp-%'")
    .bind(site.id)
    .first<{ t: number | null }>();
  const firstTracked = first?.t != null ? new Date(Number(first.t) + tzOffset(site.timezone, Number(first.t))).toISOString().slice(0, 10) : null;
  const earlier = await db.prepare('SELECT first_day, last_day FROM imports WHERE site_id = ?').bind(site.id).all<{ first_day: string; last_day: string }>();
  const covered = (date: string) => earlier.results.some((e) => date >= e.first_day && date <= e.last_day);

  const id = randomId(8).toLowerCase().replace(/[^a-z0-9]/g, 'x');
  const kept = [...days.entries()].filter(([date, d]) => d.visits > 0 && (!firstTracked || date < firstTracked) && !covered(date)).sort(([a], [b]) => (a < b ? -1 : 1));
  const skipped = [...days.values()].filter((d) => d.visits > 0).length - kept.length;
  if (!kept.length) {
    throw new ImportError(skipped ? 'Every day in these files already has tracked or imported visits, so nothing was imported.' : 'No days with visits were found in these files.');
  }
  const totalVisits = kept.reduce((a, [, d]) => a + d.visits, 0);
  if (totalVisits > MAX_VISITS) throw new ImportError(`That's ${totalVisits.toLocaleString('en')} visits; imports are limited to ${MAX_VISITS.toLocaleString('en')}. Split the export by date.`);

  let visits = 0;
  let pageviews = 0;
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    for (const [date, d] of kept) {
      const b = buildDay(site, id, date, d);
      await insertRows(client, 'sessions', SESSION_COLS, b.sessions);
      await insertRows(client, 'events', EVENT_COLS, b.events);
      visits += b.sessions.length;
      pageviews += b.events.filter((e) => e[4] === 'pageview').length;
    }
    const firstDay = kept[0][0];
    const lastDay = kept[kept.length - 1][0];
    await client.query(
      'INSERT INTO imports (id, site_id, source, first_day, last_day, visits, pageviews, skipped_days, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [id, site.id, source, firstDay, lastDay, visits, pageviews, skipped, Date.now()],
    );
    // "All time" starts at the site's creation; reach back to the imported history.
    const firstMs = Date.parse(firstDay + 'T00:00:00Z') - tzOffset(site.timezone, Date.parse(firstDay + 'T12:00:00Z'));
    await client.query('UPDATE sites SET created_at = LEAST(created_at, $1) WHERE id = $2', [firstMs, site.id]);
    await client.query('COMMIT');
    return { id, source, first_day: firstDay, last_day: lastDay, visits, pageviews, skipped_days: skipped };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listImports(db: Db, siteId: string) {
  const r = await db.prepare('SELECT * FROM imports WHERE site_id = ? ORDER BY created_at DESC').bind(siteId).all();
  return r.results;
}

export async function deleteImport(db: Db, siteId: string, id: string) {
  if (!/^[a-z0-9]{4,16}$/.test(id)) return false;
  const gone = await db.prepare('DELETE FROM imports WHERE site_id = ? AND id = ?').bind(siteId, id).run();
  if (!gone.changes) return false;
  const like = `imp-${id}-%`;
  await db.batch([
    db.prepare('DELETE FROM events WHERE site_id = ? AND session_id LIKE ?').bind(siteId, like),
    db.prepare('DELETE FROM sessions WHERE site_id = ? AND id LIKE ?').bind(siteId, like),
  ]);
  return true;
}
