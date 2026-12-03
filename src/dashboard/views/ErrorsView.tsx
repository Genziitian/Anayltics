import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, qs } from '../lib/api';
import { useDash } from '../lib/context';
import { bucketLabel, fmtAgo, fmtDateTime, fmtNumber, fmtPct } from '../lib/format';
import { useChartColors } from '../lib/theme';
import { useApi } from '../lib/useApi';

interface Group {
  id: string;
  message: string;
  source: string | null;
  first_seen: number;
  last_seen: number;
  resolved_at: number | null;
  n: number;
  sessions: number;
  visitors: number;
}
interface ErrorList {
  granularity: string;
  total: number;
  sessions: number;
  groups: Group[];
  series: { bucket: string; n: number }[];
}
interface Detail {
  group: Group;
  granularity: string;
  series: { bucket: string; n: number }[];
  pages: { label: string; n: number }[];
  browsers: { label: string; n: number }[];
  os: { label: string; n: number }[];
  samples: { ts: number; path: string; browser: string | null; os: string | null; device: string | null; stack: string | null }[];
}

function ErrorChart({ series, granularity, height = 180 }: { series: { bucket: string; n: number }[]; granularity: string; height?: number }) {
  const color = useChartColors();
  return (
    <div style={{ height }} className="px-1 pb-2 pt-3 sm:px-3">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={series} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke={color.grid} />
          <XAxis dataKey="bucket" tickFormatter={(b) => bucketLabel(b, granularity)} tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={28} />
          <YAxis tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} width={36} allowDecimals={false} />
          <Tooltip
            cursor={{ fill: color.cursor }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="pop px-3 py-2 text-sm">
                  <div className="font-medium">{bucketLabel(String(label), granularity, true)}</div>
                  <div className="num">{fmtNumber(Number(payload[0].payload.n))} errors</div>
                </div>
              ) : null
            }
          />
          <Bar dataKey="n" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** JavaScript errors visitors hit, grouped by message and file, with where and in which browsers they happen. */
export function ErrorsView({ totalSessions }: { totalSessions: number }) {
  const { site, base, q, reloadKey } = useDash();
  const [version, setVersion] = useState(0);
  const { data, loading } = useApi<ErrorList>(`${base}/${site.id}/errors?${qs(q)}`, reloadKey + version);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? data?.groups[0]?.id ?? null;

  if (data && !data.total) {
    return (
      <section className="card mt-5 px-6 py-14 text-center">
        <p className="font-medium">No JavaScript errors in these dates</p>
        <p className="mx-auto mt-1 max-w-lg text-sm text-stone-500">Uncaught errors and unhandled promise rejections on your pages show up here, grouped by message.</p>
      </section>
    );
  }

  return (
    <div className={loading && !data ? 'animate-pulse' : ''}>
      <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-stone-200 bg-stone-200 lg:grid-cols-3">
        <Kpi label="Errors" value={fmtNumber(data?.total ?? 0)} />
        <Kpi label="Distinct errors" value={fmtNumber(data?.groups.length ?? 0)} />
        <Kpi label="Visits with an error" value={data && totalSessions ? fmtPct(Math.min(1, data.sessions / totalSessions), 1) : '—'} />
      </div>
      {data && (
        <section className="card mt-3">
          <ErrorChart series={data.series} granularity={data.granularity} />
        </section>
      )}
      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card overflow-hidden">
          <div className="border-b border-stone-200 px-4 py-3 text-sm font-medium">Errors</div>
          <ul className="divide-y divide-stone-100">
            {(data?.groups ?? []).map((g) => (
              <li key={g.id}>
                <button className={`w-full px-4 py-3 text-left hover:bg-stone-50 ${selected === g.id ? 'bg-stone-50' : ''}`} onClick={() => setPicked(g.id)}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="line-clamp-2 font-mono text-[13px]">{g.message}</span>
                    <span className="num shrink-0 text-sm font-semibold">{fmtNumber(g.n)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-stone-500">
                    {g.resolved_at ? <span className="text-emerald-600">Resolved</span> : g.first_seen > Date.now() - 86_400_000 ? <span className="text-red-600">New</span> : null}
                    <span>{fmtNumber(g.visitors)} visitors</span>
                    <span>last {fmtAgo(Date.now() - g.last_seen)} ago</span>
                    {g.source && <span className="truncate font-mono">{g.source}</span>}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
        {selected && <ErrorCard key={selected} id={selected} onChange={() => setVersion((v) => v + 1)} />}
      </div>
    </div>
  );
}

function ErrorCard({ id, onChange }: { id: string; onChange: () => void }) {
  const { site, base, q, reloadKey, readOnly } = useDash();
  const [version, setVersion] = useState(0);
  const { data } = useApi<Detail>(`${base}/${site.id}/errors/${id}?${qs(q)}`, reloadKey + version);
  if (!data) return <section className="card h-64 animate-pulse" />;
  const g = data.group;
  const toggle = async () => {
    await api(`/api/sites/${site.id}/errors/${id}/resolve`, { method: 'POST', json: { resolved: !g.resolved_at } });
    setVersion((v) => v + 1);
    onChange();
  };
  return (
    <section className="card overflow-hidden">
      <div className="border-b border-stone-200 px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-mono text-sm">{g.message}</h2>
          {!readOnly && (
            <button className="btn shrink-0 text-xs" onClick={toggle}>
              {g.resolved_at ? 'Reopen' : 'Mark resolved'}
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-stone-500">
          First seen {fmtDateTime(g.first_seen, site.timezone)} · last seen {fmtDateTime(g.last_seen, site.timezone)}
          {g.resolved_at ? ` · resolved ${fmtDateTime(g.resolved_at, site.timezone)} (it reopens if it happens again)` : ''}
        </p>
      </div>
      <ErrorChart series={data.series} granularity={data.granularity} height={150} />
      <div className="grid gap-4 border-t border-stone-200 p-4 sm:grid-cols-3">
        <Top title="Pages" rows={data.pages} />
        <Top title="Browsers" rows={data.browsers} />
        <Top title="Systems" rows={data.os} />
      </div>
      {data.samples[0]?.stack && (
        <div className="border-t border-stone-200 p-4">
          <h3 className="text-xs font-medium uppercase tracking-wide text-stone-500">Latest stack trace</h3>
          <p className="mt-1 text-xs text-stone-500">
            {fmtDateTime(data.samples[0].ts, site.timezone)} on {data.samples[0].path} · {data.samples[0].browser}, {data.samples[0].os}
          </p>
          <pre className="code mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg text-xs">{data.samples[0].stack}</pre>
        </div>
      )}
    </section>
  );
}

const Top = ({ title, rows }: { title: string; rows: { label: string; n: number }[] }) => (
  <div>
    <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">{title}</h3>
    {rows.map((r) => (
      <div key={r.label} className="flex justify-between gap-2 py-0.5 text-sm">
        <span className="truncate">{r.label}</span>
        <span className="num text-stone-500">{fmtNumber(r.n)}</span>
      </div>
    ))}
  </div>
);

const Kpi = ({ label, value }: { label: string; value: string }) => (
  <div className="bg-surface px-4 py-3.5 sm:px-5">
    <div className="text-[13px] text-stone-500">{label}</div>
    <div className="num mt-1 text-[26px] font-semibold leading-none tracking-tight">{value}</div>
  </div>
);
