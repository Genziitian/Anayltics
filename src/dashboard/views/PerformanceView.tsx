import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { METRICS, rating, type Metric } from '../../shared/vitals';
import { qs } from '../lib/api';
import { useDash } from '../lib/context';
import { bucketLabel, fmtNumber } from '../lib/format';
import { useChartColors } from '../lib/theme';
import { useApi } from '../lib/useApi';

type Row = { n: number } & Record<Metric, number | null>;
interface Vitals {
  granularity: string;
  samples: number;
  p75: Record<Metric, number | null>;
  bands: Record<Metric, { good: number; ni: number; poor: number }>;
  pages: (Row & { path: string })[];
  devices: (Row & { device: string })[];
  series: ({ bucket: string } & Record<Metric, number | null>)[];
}

const RATING_TEXT = { good: 'text-emerald-600', ni: 'text-amber-700', poor: 'text-red-600' } as const;
const RATING_BG = { good: 'bg-emerald-500', ni: 'bg-amber-400', poor: 'bg-red-500' } as const;

export function fmtVital(metric: Metric, v: number | null | undefined) {
  if (v === null || v === undefined) return '—';
  if (metric === 'cls') return (Math.round(v * 100) / 100).toFixed(2);
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
}

/** Core Web Vitals from real visits: the 75th percentile (what Google uses), by page and device, over time. */
export function PerformanceView() {
  const { site, base, q, reloadKey } = useDash();
  const color = useChartColors();
  const [metric, setMetric] = useState<Metric>('lcp');
  const { data, loading } = useApi<Vitals>(`${base}/${site.id}/vitals?${qs(q)}`, reloadKey);
  const m = METRICS.find((x) => x.key === metric)!;

  if (data && !data.samples) {
    return (
      <section className="card mt-5 px-6 py-14 text-center">
        <p className="font-medium">No web vitals in these dates</p>
        <p className="mx-auto mt-1 max-w-lg text-sm text-stone-500">
          The tracking script measures LCP, INP, CLS, FCP and TTFB on real visits and sends them when a visitor leaves the first page. They appear
          here after the first visits with the current script.
        </p>
      </section>
    );
  }

  return (
    <div className={loading && !data ? 'animate-pulse' : ''}>
      <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-stone-200 bg-stone-200 sm:grid-cols-3 lg:grid-cols-5">
        {METRICS.map((x) => {
          const v = data?.p75[x.key];
          const r = rating(x.key, v);
          const band = data?.bands[x.key];
          const total = band ? band.good + band.ni + band.poor : 0;
          return (
            <button
              key={x.key}
              onClick={() => setMetric(x.key)}
              className={`bg-surface px-4 py-3.5 text-left transition-colors hover:bg-stone-50 ${metric === x.key ? 'ring-2 ring-inset ring-ink' : ''}`}
              title={x.about}
            >
              <div className="text-[13px] text-stone-500">
                <span className="font-medium text-ink">{x.name}</span> · p75
              </div>
              <div className={`num mt-1 text-[26px] font-semibold leading-none tracking-tight ${r ? RATING_TEXT[r] : ''}`}>{fmtVital(x.key, v)}</div>
              {total > 0 && (
                <>
                  <div className="mt-3 flex h-1.5 overflow-hidden rounded-full">
                    {(['good', 'ni', 'poor'] as const).map((k) => (
                      <div key={k} className={RATING_BG[k]} style={{ width: `${(band![k] / total) * 100}%` }} />
                    ))}
                  </div>
                  <div className="num mt-1.5 flex justify-between text-[11px] text-stone-500">
                    <span>{Math.round((band!.good / total) * 100)}% good</span>
                    <span>{Math.round((band!.poor / total) * 100)}% poor</span>
                  </div>
                </>
              )}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-stone-500">
        From {fmtNumber(data?.samples ?? 0)} page loads. Good is at most {fmtVital(metric, m.good)}, poor is over {fmtVital(metric, m.poor)} ({m.about.toLowerCase()}).
      </p>

      <section className="card mt-3 h-[280px] px-1 pb-2 pt-4 sm:px-3">
        {data && (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.series} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={color.grid} />
              <XAxis dataKey="bucket" tickFormatter={(b) => bucketLabel(b, data.granularity)} tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={28} />
              <YAxis
                tick={{ fill: color.axis, fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                width={52}
                tickFormatter={(v) => fmtVital(metric, v)}
                domain={[0, (max: number) => Math.max(max, m.poor * 1.1)]}
              />
              <ReferenceLine y={m.good} stroke="#10b981" strokeDasharray="4 4" />
              <ReferenceLine y={m.poor} stroke="#ef4444" strokeDasharray="4 4" />
              <Tooltip
                content={({ active, payload, label }) =>
                  active && payload?.length ? (
                    <div className="pop px-3 py-2 text-sm">
                      <div className="mb-1 font-medium">{bucketLabel(String(label), data.granularity, true)}</div>
                      <div className="num">
                        {m.name} p75: {fmtVital(metric, payload[0].payload[metric])}
                      </div>
                    </div>
                  ) : null
                }
              />
              <Line type="monotone" dataKey={metric} stroke={color.visitors} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <VitalsTable title="Pages" rows={(data?.pages ?? []).map((r) => ({ ...r, label: r.path }))} />
        <VitalsTable title="Devices" rows={(data?.devices ?? []).map((r) => ({ ...r, label: r.device }))} compact />
      </div>
    </div>
  );
}

function VitalsTable({ title, rows, compact = false }: { title: string; rows: (Row & { label: string })[]; compact?: boolean }) {
  const shown = compact ? METRICS.slice(0, 3) : METRICS;
  return (
    <section className="card overflow-hidden">
      <div className="border-b border-stone-200 px-4 py-3 text-sm font-medium">{title}</div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-stone-500">
              <th className="px-4 py-2 font-normal">{title === 'Pages' ? 'Page' : 'Device'}</th>
              <th className="px-2 py-2 text-right font-normal">Loads</th>
              {shown.map((m) => (
                <th key={m.key} className="px-2 py-2 text-right font-normal" title={m.about}>
                  {m.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-t border-stone-100">
                <td className="max-w-[280px] truncate px-4 py-2">{r.label}</td>
                <td className="num px-2 py-2 text-right text-stone-500">{fmtNumber(r.n)}</td>
                {shown.map((m) => {
                  const rt = rating(m.key, r[m.key]);
                  return (
                    <td key={m.key} className={`num px-2 py-2 text-right ${rt ? RATING_TEXT[rt] : 'text-stone-400'}`}>
                      {fmtVital(m.key, r[m.key])}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
