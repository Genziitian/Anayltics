import { useEffect } from 'react';
import { fmtUptime, StatusDot, statusLabel, UptimeBars, type DayBar } from '../components/UptimeBars';
import { ThemeToggle } from '../components/ThemeToggle';
import { Favicon } from '../components/Icons';
import { fmtDuration } from '../lib/format';
import { useApi } from '../lib/useApi';

interface Status {
  site: { name: string; domain: string; timezone: string };
  monitors: { id: string; name: string; status: string; status_since: number | null; uptime: { d90: number | null }; days: DayBar[] }[];
  incidents: { id: number; monitor: string; started_at: number; ended_at: number | null }[];
}

/** /status/<site id>: the public status page. Names, current status and 90-day history only. */
export function StatusPage({ siteId }: { siteId: string }) {
  const { data, error } = useApi<Status>(`/api/public/status/${siteId}`);
  useEffect(() => {
    if (data) document.title = `${data.site.name} status`;
  }, [data]);
  if (error) {
    return <div className="flex min-h-screen items-center justify-center px-4 text-center text-stone-500">This status page isn't available.</div>;
  }
  if (!data) return null;
  const down = data.monitors.filter((m) => m.status === 'down');
  const fmt = (t: number) => new Intl.DateTimeFormat('en', { timeZone: data.site.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(t);
  return (
    <div className="mx-auto min-h-screen max-w-3xl px-4 py-10">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <Favicon domain={data.site.domain} size={28} />
          <h1 className="text-xl font-semibold tracking-tight">{data.site.name} status</h1>
        </div>
        <ThemeToggle />
      </div>
      <div className={`mt-8 rounded-xl px-5 py-4 text-sm font-medium text-white ${down.length ? 'bg-red-600' : 'bg-emerald-600'}`}>
        {down.length ? `${down.map((m) => m.name).join(', ')} ${down.length === 1 ? 'is' : 'are'} down` : 'All systems operational'}
      </div>
      <section className="card mt-6 divide-y divide-stone-100">
        {data.monitors.map((m) => (
          <div key={m.id} className="px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2.5 font-medium">
                <StatusDot status={m.status} />
                {m.name}
              </span>
              <span className="num text-sm text-stone-500">
                {statusLabel(m.status)} · {fmtUptime(m.uptime.d90)} in 90 days
              </span>
            </div>
            <div className="mt-3">
              <UptimeBars days={m.days} />
            </div>
          </div>
        ))}
        {!data.monitors.length && <p className="px-5 py-8 text-center text-sm text-stone-400">Nothing is being monitored yet.</p>}
      </section>
      <h2 className="mt-8 text-sm font-medium text-stone-600">Past incidents</h2>
      <ul className="mt-2 space-y-2 text-sm">
        {data.incidents.map((i) => (
          <li key={i.id} className="card flex flex-wrap justify-between gap-2 px-4 py-3">
            <span className="font-medium">{i.monitor} was down</span>
            <span className="num text-stone-500">
              {fmt(i.started_at)} · {i.ended_at ? fmtDuration(i.ended_at - i.started_at) : 'ongoing'}
            </span>
          </li>
        ))}
        {!data.incidents.length && <li className="text-stone-400">No incidents in the last 90 days.</li>}
      </ul>
      <p className="mt-10 text-center text-xs text-stone-400">Times in {data.site.timezone}. Checked every few minutes.</p>
    </div>
  );
}
