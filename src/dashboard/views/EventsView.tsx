import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { qs, type BreakdownRow } from '../lib/api';
import { useDash } from '../lib/context';
import { bucketLabel, fmtNumber, fmtPct } from '../lib/format';
import { useChartColors } from '../lib/theme';
import { useApi } from '../lib/useApi';

interface EventDetail {
  granularity: string;
  series: { bucket: string; completions: number; visitors: number }[];
  props: Record<string, { value: string; n: number; visitors: number }[]>;
}

/** Every custom event (goal) with completions, visitors, conversion and revenue; click one for its trend and properties. */
export function EventsView({ totalVisitors }: { totalVisitors: number }) {
  const { site, base, q, reloadKey, money, addFilter, readOnly } = useDash();
  const { data, loading } = useApi<BreakdownRow[]>(`${base}/${site.id}/breakdown?${qs(q, { dim: 'goal', limit: 500 })}`, reloadKey);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? data?.[0]?.label ?? null;

  if (data && !data.length) {
    return (
      <section className="card mt-5 px-6 py-14 text-center">
        <p className="font-medium">No events in these dates</p>
        <p className="mx-auto mt-1 max-w-lg text-sm text-stone-500">
          Add <code className="rounded bg-stone-100 px-1">data-gi-goal="signup"</code> to a button, or call{' '}
          <code className="rounded bg-stone-100 px-1">window.gitracker('event', 'signup', {'{'} plan: 'pro' {'}'})</code>. File downloads and 404 pages are
          recorded automatically.
        </p>
      </section>
    );
  }

  return (
    <div className="mt-5 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className={`card overflow-hidden ${loading && !data ? 'animate-pulse' : ''}`}>
        <div className="border-b border-stone-200 px-4 py-3 text-sm font-medium">Events</div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-stone-500">
                <th className="px-4 py-2 font-normal">Event</th>
                <th className="px-2 py-2 text-right font-normal">Completions</th>
                <th className="px-2 py-2 text-right font-normal">Visitors</th>
                <th className="px-2 py-2 text-right font-normal">Conv.</th>
                <th className="px-4 py-2 text-right font-normal">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((r) => (
                <tr
                  key={r.label ?? ''}
                  className={`cursor-pointer border-t border-stone-100 hover:bg-stone-50 ${selected === r.label ? 'bg-stone-50' : ''}`}
                  onClick={() => setPicked(r.label)}
                >
                  <td className="max-w-[240px] truncate px-4 py-2.5 font-medium">{r.label}</td>
                  <td className="num px-2 py-2.5 text-right">{fmtNumber(r.pageviews ?? 0)}</td>
                  <td className="num px-2 py-2.5 text-right">{fmtNumber(r.visitors)}</td>
                  <td className="num px-2 py-2.5 text-right">{totalVisitors ? fmtPct(r.visitors / totalVisitors, 1) : '—'}</td>
                  <td className="num px-4 py-2.5 text-right">{money(r.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {selected && <EventCard name={selected} onFilter={readOnly ? undefined : () => addFilter('goal', selected)} />}
    </div>
  );
}

function EventCard({ name, onFilter }: { name: string; onFilter?: () => void }) {
  const { site, base, q, reloadKey } = useDash();
  const color = useChartColors();
  const { data } = useApi<EventDetail>(`${base}/${site.id}/event?${qs(q, { name })}`, reloadKey);
  const keys = Object.keys(data?.props ?? {});
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-3">
        <h2 className="truncate text-sm font-medium">{name}</h2>
        {onFilter && (
          <button className="btn-ghost text-xs" onClick={onFilter} title="Show only visitors who completed this event, on every section">
            Filter by this
          </button>
        )}
      </div>
      <div className="h-[220px] px-1 pb-2 pt-4 sm:px-3">
        {data && (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.series} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={color.grid} />
              <XAxis dataKey="bucket" tickFormatter={(b) => bucketLabel(b, data.granularity)} tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={28} />
              <YAxis tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} width={36} allowDecimals={false} />
              <Tooltip
                content={({ active, payload, label }) =>
                  active && payload?.length ? (
                    <div className="pop px-3 py-2 text-sm">
                      <div className="mb-1 font-medium">{bucketLabel(String(label), data.granularity, true)}</div>
                      <div className="num">{fmtNumber(Number(payload[0].payload.completions))} completions</div>
                      <div className="num text-stone-500">{fmtNumber(Number(payload[0].payload.visitors))} visitors</div>
                    </div>
                  ) : null
                }
              />
              <Area type="monotone" dataKey="completions" stroke={color.visitors} fill={color.visitors} fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="border-t border-stone-200 p-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-stone-500">Properties</h3>
        {data && !keys.length && <p className="mt-2 text-sm text-stone-400">This event has no properties in these dates.</p>}
        <div className="mt-2 grid gap-4 sm:grid-cols-2">
          {keys.map((k) => {
            const rows = data!.props[k];
            const max = Math.max(1, ...rows.map((r) => r.n));
            return (
              <div key={k}>
                <div className="mb-1 font-mono text-xs text-stone-500">{k}</div>
                {rows.map((r) => (
                  <div key={r.value} className="relative flex h-8 items-center justify-between rounded-md px-2 text-sm">
                    <div className="absolute inset-y-0.5 left-0 rounded-md bg-visitorsSoft" style={{ width: `${(r.n / max) * 100}%` }} />
                    <span className="relative truncate">{r.value}</span>
                    <span className="num relative">{fmtNumber(r.n)}</span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
