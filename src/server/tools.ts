/**
 * The questions GI Tracker can answer about a site, defined once and used three ways: the read API
 * (/api/v1/…), the MCP server (/api/mcp, for Claude, Cursor and other AI tools) and Ask AI in the dashboard.
 * Every tool is read-only.
 */
import { db as defaultDb, type Db } from './db';
import type { Site } from './env';
import { errorList, uptimeSummary, vitalsStats } from './health';
import { resolveRange, tzOffset, PERIODS } from './lib/time';
import { currencyDecimals } from './payments';
import { breakdown, customers, eventDetail, funnel, overview, parseFilters, realtime, retention, type Ctx, type FunnelStep } from './stats';

export const DIMENSIONS = [
  'channel', 'source', 'referrer', 'campaign', 'keyword', 'utm_source', 'utm_medium', 'utm_content', 'ref',
  'country', 'region', 'city', 'browser', 'os', 'device', 'page', 'entry_page', 'exit_page', 'exit_link', 'goal', 'hostname',
] as const;

const FILTER_KEYS = ['channel', 'source', 'referrer_domain', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'country', 'region', 'city', 'browser', 'os', 'device', 'entry_page', 'exit_page', 'hostname', 'page', 'goal'];

type JsonSchema = { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false };

export interface Tool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  run: (db: Db, site: Site, input: Record<string, any>) => Promise<unknown>;
}

const period = {
  type: 'string',
  enum: [...PERIODS],
  description: "Date range. 'today', 'yesterday', '24h', '48h', '7d', '30d', '90d', '12m', 'all', or 'custom' with from/to. Days follow the site's timezone.",
};
const from = { type: 'string', description: "First day (YYYY-MM-DD) when period is 'custom'." };
const to = { type: 'string', description: "Last day (YYYY-MM-DD, inclusive) when period is 'custom'." };
const filters = {
  type: 'object',
  description: `Only count visits matching all of these, e.g. {"source": "Instagram"} or {"utm_campaign": "diwali", "country": "India"}. Keys: ${FILTER_KEYS.join(', ')}. Use "" to match a missing value (e.g. direct traffic has no referrer).`,
  additionalProperties: { type: 'string' },
};
const common = { period, from, to, filters };

const schema = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });

function ctxOf(db: Db, site: Site, input: Record<string, any>): Ctx {
  const range = resolveRange({ period: input.period ?? '30d', from: input.from, to: input.to, granularity: input.granularity }, site.timezone, site.created_at);
  const f = input.filters && typeof input.filters === 'object' ? JSON.stringify(input.filters) : undefined;
  return { db, site, range, filters: parseFilters(f), offset: tzOffset(site.timezone, range.to) };
}

/** Money in minor units → a number in the site currency, which is what people (and models) expect to read. */
function major(site: Site) {
  const d = 10 ** currencyDecimals(site.currency);
  return (minor: number | null | undefined) => (minor == null ? null : Math.round((Number(minor) / d) * 100) / 100);
}
const day = (ts: number, tz: string) => new Date(ts).toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16);

export const TOOLS: Tool[] = [
  {
    name: 'get_stats',
    description:
      'Headline numbers for a period, with the previous period of the same length for comparison: visitors, sessions, pageviews, bounce rate, average visit time, revenue (after refunds), fees, payments, paying customers, conversion rate and revenue per visitor, plus visitors online now and a time series. Money is in the site currency (major units, e.g. rupees).',
    inputSchema: schema({ ...common, granularity: { type: 'string', enum: ['hour', 'day', 'week', 'month'], description: 'Time series buckets. Default: chosen from the range.' } }),
    run: async (db, site, input) => {
      const o = await overview(ctxOf(db, site, input));
      const m = major(site);
      const k = (x: typeof o.current) => ({ ...x, revenue: m(x.revenue), fees: m(x.fees), netRevenue: m(x.netRevenue), revenuePerVisitor: m(x.revenuePerVisitor), bounceRate: Math.round(x.bounceRate * 1000) / 10, conversionRate: Math.round(x.conversionRate * 10000) / 100 });
      return {
        site: site.domain,
        currency: site.currency,
        from: day(o.range.from, site.timezone),
        to: day(o.range.to, site.timezone),
        units: { bounceRate: '%', conversionRate: '%', avgDuration: 'seconds' },
        current: k(o.current),
        previous: k(o.previous),
        online_now: o.online,
        series: o.series.map((s) => ({ ...s, revenue: m(s.revenue) })),
      };
    },
  },
  {
    name: 'get_breakdown',
    description:
      'Top values of one dimension with visitors, pageviews, revenue and paying customers for each: where visitors come from (channel, source, referrer, campaign, utm_*, ref), where they are (country, region, city), what they use (browser, os, device), what they do (page, entry_page, exit_page, exit_link, goal). Revenue is credited to the visit that brought the customer.',
    inputSchema: schema({ ...common, dimension: { type: 'string', enum: [...DIMENSIONS] }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Rows to return (default 10).' } }, ['dimension']),
    run: async (db, site, input) => {
      const m = major(site);
      const limit = Math.max(1, Math.min(100, Number(input.limit) || 10));
      const rows = (await breakdown(ctxOf(db, site, input), input.dimension, limit)).slice(0, limit);
      return { dimension: input.dimension, currency: site.currency, rows: rows.map((r) => ({ ...r, revenue: m(r.revenue), time: r.time != null ? Math.round(r.time / 1000) : undefined })) };
    },
  },
  {
    name: 'get_payments',
    description:
      'Payments and refunds in the period, newest first, each with the visit that brought the buyer: source, campaign, landing page, country, device, how many visits before buying, and how the payment was matched to the visitor.',
    inputSchema: schema({ ...common, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 25.' } }),
    run: async (db, site, input) => {
      const m = major(site);
      const rows = (await customers(ctxOf(db, site, input))) as any[];
      return {
        currency: site.currency,
        total: rows.length,
        payments: rows.slice(0, Number(input.limit) || 25).map((p) => ({
          id: p.id,
          time: day(Number(p.ts), site.timezone),
          amount: m(p.amount),
          provider: p.provider,
          verified: p.verified !== false,
          repeat_customer: !!p.renewal,
          customer: p.name || p.pay_name || null,
          source: p.source,
          channel: p.channel,
          campaign: p.utm_campaign || p.ref || null,
          landing_page: p.entry_page,
          country: p.country,
          city: p.city,
          device: p.device,
          visits_before_paying: Number(p.visits) || null,
          matched_by: p.matched_by,
        })),
      };
    },
  },
  {
    name: 'get_realtime',
    description: 'Who is on the site right now (last 10 minutes): visitor count, the pages they are on, where they came from, and the latest pageviews and payments.',
    inputSchema: schema({}),
    run: async (db, site) => {
      const r = (await realtime(db, site)) as any;
      const m = major(site);
      r.feed = r.feed.map((f: any) => ({ ...f, time: day(f.ts, site.timezone), amount: f.amount != null ? m(f.amount) : undefined }));
      // Names and emails stay out: this goes to an AI model.
      const strip = (x: any) => (x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => !['name', 'email', 'phone', 'lat', 'lon', 'visitor_id', 'session_id'].includes(k))) : x);
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 30).map(strip) : v]));
    },
  },
  {
    name: 'get_event',
    description: 'One custom event or goal (e.g. signup, razorpay_checkout_open): completions over time and the values of its properties. Use get_breakdown with dimension "goal" first to see which events exist.',
    inputSchema: schema({ ...common, name: { type: 'string', description: 'Event name, exactly as tracked.' } }, ['name']),
    run: async (db, site, input) => eventDetail(ctxOf(db, site, input), String(input.name).slice(0, 120)),
  },
  {
    name: 'get_funnel',
    description: 'How many visitors completed each step of a funnel, in order, within the period. Steps are pages (paths, * wildcards allowed, e.g. /blog/*) or goals (event names).',
    inputSchema: schema(
      {
        ...common,
        steps: {
          type: 'array',
          minItems: 2,
          maxItems: 8,
          items: { type: 'object', properties: { type: { type: 'string', enum: ['page', 'goal'] }, value: { type: 'string' } }, required: ['type', 'value'], additionalProperties: false },
        },
      },
      ['steps'],
    ),
    run: async (db, site, input) => funnel(ctxOf(db, site, input), (input.steps as FunnelStep[]).slice(0, 8)),
  },
  {
    name: 'get_retention',
    description: 'Cohort retention: of the visitors who first came in each week (or month), the share who came back in each following week (or month).',
    inputSchema: schema({ ...common, unit: { type: 'string', enum: ['week', 'month'] } }),
    run: async (db, site, input) => retention(ctxOf(db, site, input), input.unit === 'month' ? 'month' : 'week'),
  },
  {
    name: 'get_health',
    description: 'Site health for the period: web vitals at the 75th percentile (LCP, INP, CLS, FCP, TTFB, with good / needs work / poor shares), the most frequent JavaScript errors, and uptime monitors with recent incidents.',
    inputSchema: schema({ period, from, to }),
    run: async (db, site, input) => {
      const ctx = ctxOf(db, site, input);
      const [vitals, errors, uptime] = await Promise.all([vitalsStats(ctx), errorList(ctx), uptimeSummary(db, site)]);
      const v = vitals as any;
      const e = errors as any;
      const u = uptime as any;
      return {
        vitals: { samples: v.samples, p75: v.p75, bands: v.bands, slowest_pages: (v.pages ?? []).slice(0, 5) },
        errors: { total: e.total, groups: (e.groups ?? []).slice(0, 10).map((g: any) => ({ message: g.message, source: g.source, count: g.n, resolved: !!g.resolved_at })) },
        uptime: {
          monitors: (u.monitors ?? []).map((m: any) => ({ name: m.name, url: m.url, status: m.status, uptime: m.uptime, avg_ms: m.avg_ms })),
          incidents: (u.incidents ?? []).slice(0, 10),
        },
      };
    },
  },
];

export const toolByName = new Map(TOOLS.map((t) => [t.name, t]));

/** For tools that see several sites (MCP, API keys for all sites): the same tools with a `site` argument. */
export function withSiteArg(t: Tool, siteIds: string[]): JsonSchema {
  return { ...t.inputSchema, properties: { site: { type: 'string', description: `Site id or domain. One of: ${siteIds.join(', ')}` }, ...t.inputSchema.properties }, required: ['site', ...t.inputSchema.required] };
}

export async function runTool(name: string, site: Site, input: Record<string, any>, db: Db = defaultDb) {
  const t = toolByName.get(name);
  if (!t) throw new Error(`Unknown tool ${name}`);
  return t.run(db, site, input ?? {});
}
