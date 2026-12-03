import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CopyField } from '../components/CodeBlock';
import { Modal } from '../components/Modal';
import { fmtUptime, StatusDot, statusLabel, UptimeBars, type DayBar } from '../components/UptimeBars';
import { api, qs } from '../lib/api';
import { useDash } from '../lib/context';
import { bucketLabel, fmtAgo, fmtDateTime, fmtDuration } from '../lib/format';
import { useChartColors } from '../lib/theme';
import { useApi } from '../lib/useApi';

interface Monitor {
  id: string;
  name: string;
  url: string;
  status: string;
  status_since: number | null;
  interval_s: number;
  expect_status: number | null;
  keyword: string | null;
  enabled: boolean;
  on_status_page: boolean;
  avg_ms: number | null;
  last: { ts: number; ms: number; status: number | null; error: string | null } | null;
  uptime: { d1: number | null; d7: number | null; d30: number | null; d90: number | null };
  days: DayBar[];
}
interface Summary {
  monitors: Monitor[];
  incidents: { id: number; monitor: string; started_at: number; ended_at: number | null; cause?: string | null }[];
  status_page: boolean;
}

const INTERVALS = [
  { v: 60, l: 'Every minute' },
  { v: 120, l: 'Every 2 minutes' },
  { v: 300, l: 'Every 5 minutes' },
  { v: 600, l: 'Every 10 minutes' },
];

/** Uptime monitors for the site, their incidents, and the public status page switch. */
export function UptimeView() {
  const { site, reloadKey } = useDash();
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data } = useApi<Summary>(`/api/sites/${site.id}/monitors`, reloadKey + version);
  const [editing, setEditing] = useState<Monitor | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const statusUrl = `${window.location.origin}/status/${site.id}`;

  return (
    <div className="mt-5 space-y-3">
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-medium">Monitors</h2>
            <p className="text-xs text-stone-500">Checked from the GI Tracker server. A site counts as down after two failed checks in a row.</p>
          </div>
          <button className="btn-dark" onClick={() => setEditing('new')}>
            Add monitor
          </button>
        </div>
        {data && !data.monitors.length && (
          <div className="px-6 py-12 text-center">
            <p className="font-medium">No monitors yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-stone-500">
              Add your homepage, your app or an API health URL. You'll see response times, every outage, and can publish a status page.
            </p>
            <button className="btn mt-4" onClick={() => setEditing('new')}>
              Monitor https://{site.domain}
            </button>
          </div>
        )}
        <ul className="divide-y divide-stone-100">
          {(data?.monitors ?? []).map((m) => (
            <li key={m.id} className="px-4 py-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <StatusDot status={m.status} />
                  <div className="min-w-0">
                    <button className="truncate text-left font-medium hover:underline" onClick={() => setOpen(open === m.id ? null : m.id)}>
                      {m.name}
                    </button>
                    <div className="truncate text-xs text-stone-500">
                      {statusLabel(m.status)}
                      {m.status_since ? ` for ${fmtDuration(Date.now() - m.status_since)}` : ''} · {m.url}
                    </div>
                  </div>
                </div>
                <div className="num flex gap-5 text-right text-xs text-stone-500">
                  <Stat label="24 hours" value={fmtUptime(m.uptime.d1)} />
                  <Stat label="30 days" value={fmtUptime(m.uptime.d30)} />
                  <Stat label="Response" value={m.avg_ms ? `${Math.round(m.avg_ms)} ms` : '—'} />
                </div>
                <button className="btn-ghost text-xs" onClick={() => setEditing(m)}>
                  Edit
                </button>
              </div>
              <div className="mt-3">
                <UptimeBars days={m.days} />
                <div className="mt-1 flex justify-between text-[11px] text-stone-400">
                  <span>90 days ago</span>
                  <span>{fmtUptime(m.uptime.d90)} uptime</span>
                  <span>Today</span>
                </div>
              </div>
              {m.last?.error && m.status !== 'up' && <p className="mt-2 text-xs text-red-600">Last check: {m.last.error}</p>}
              {open === m.id && <ResponseChart monitorId={m.id} />}
            </li>
          ))}
        </ul>
      </section>

      {data && data.monitors.length > 0 && (
        <section className="card overflow-hidden">
          <div className="border-b border-stone-200 px-4 py-3 text-sm font-medium">Incidents</div>
          {!data.incidents.length && <p className="px-4 py-6 text-sm text-stone-400">No outages in the last 90 days.</p>}
          <ul className="divide-y divide-stone-100 text-sm">
            {data.incidents.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span>
                  <span className="font-medium">{i.monitor}</span> <span className="text-stone-500">{i.cause}</span>
                </span>
                <span className="num text-xs text-stone-500">
                  {fmtDateTime(i.started_at, site.timezone)} · {i.ended_at ? `down ${fmtDuration(i.ended_at - i.started_at)}` : <span className="text-red-600">ongoing</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium">Public status page</h2>
            <p className="text-xs text-stone-500">Shows each monitor's name, status and 90-day history. URLs and settings stay private.</p>
          </div>
          <button
            className={data?.status_page ? 'btn' : 'btn-dark'}
            onClick={async () => {
              await api(`/api/sites/${site.id}`, { method: 'PATCH', json: { status_page: !data?.status_page } });
              reload();
            }}
          >
            {data?.status_page ? 'Turn off' : 'Publish status page'}
          </button>
        </div>
        {data?.status_page && (
          <div className="mt-3">
            <CopyField value={statusUrl} />
          </div>
        )}
      </section>

      {editing && <MonitorForm monitor={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div>
    <div className="text-sm font-semibold text-ink">{value}</div>
    <div>{label}</div>
  </div>
);

function ResponseChart({ monitorId }: { monitorId: string }) {
  const { site, q, reloadKey } = useDash();
  const color = useChartColors();
  const { data } = useApi<{ granularity: string; series: { bucket: string; avg_ms: number | null; p95_ms: number | null; failed: number }[] }>(
    `/api/sites/${site.id}/monitors/${monitorId}/checks?${qs({ ...q, filters: {} })}`,
    reloadKey,
  );
  if (!data) return <div className="mt-3 h-[180px] animate-pulse rounded-lg bg-stone-50" />;
  return (
    <div className="mt-3 h-[180px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data.series} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke={color.grid} />
          <XAxis dataKey="bucket" tickFormatter={(b) => bucketLabel(b, data.granularity)} tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={28} />
          <YAxis tick={{ fill: color.axis, fontSize: 12 }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `${v} ms`} />
          <Tooltip
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="pop px-3 py-2 text-sm">
                  <div className="font-medium">{bucketLabel(String(label), data.granularity, true)}</div>
                  <div className="num">avg {payload[0].payload.avg_ms ?? '—'} ms · p95 {payload[0].payload.p95_ms ?? '—'} ms</div>
                  {payload[0].payload.failed > 0 && <div className="num text-red-600">{payload[0].payload.failed} failed checks</div>}
                </div>
              ) : null
            }
          />
          <Line type="monotone" dataKey="avg_ms" stroke={color.visitors} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          <Line type="monotone" dataKey="p95_ms" stroke={color.axis} strokeDasharray="4 3" strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function MonitorForm({ monitor, onClose, onSaved }: { monitor: Monitor | null; onClose: () => void; onSaved: () => void }) {
  const { site } = useDash();
  const [f, setF] = useState({
    name: monitor?.name ?? site.name,
    url: monitor?.url ?? `https://${site.domain}/`,
    interval_s: monitor?.interval_s ?? 60,
    keyword: monitor?.keyword ?? '',
    expect_status: monitor?.expect_status ? String(monitor.expect_status) : '',
    on_status_page: monitor?.on_status_page ?? true,
    enabled: monitor?.enabled ?? true,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const body = { ...f, expect_status: f.expect_status ? Number(f.expect_status) : null };
      if (monitor) await api(`/api/sites/${site.id}/monitors/${monitor.id}`, { method: 'PATCH', json: body });
      else {
        const m = await api<{ id: string }>(`/api/sites/${site.id}/monitors`, { method: 'POST', json: body });
        // Check straight away, so the first result shows without waiting for the next round.
        await api(`/api/sites/${site.id}/monitors/${m.id}/check`, { method: 'POST' }).catch(() => {});
      }
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={monitor ? 'Edit monitor' : 'Add monitor'} width="max-w-lg">
      <div className="space-y-4">
        <div>
          <label className="label" htmlFor="mon-url">
            URL
          </label>
          <input id="mon-url" className="input font-mono" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="mon-name">
              Name
            </label>
            <input id="mon-name" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="mon-int">
              Check
            </label>
            <select id="mon-int" className="input" value={f.interval_s} onChange={(e) => setF({ ...f, interval_s: Number(e.target.value) })}>
              {INTERVALS.map((i) => (
                <option key={i.v} value={i.v}>
                  {i.l}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="mon-kw">
              Page must contain (optional)
            </label>
            <input id="mon-kw" className="input" placeholder="e.g. Sign in" value={f.keyword} onChange={(e) => setF({ ...f, keyword: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="mon-st">
              Expected status (optional)
            </label>
            <input id="mon-st" className="input" inputMode="numeric" placeholder="any 2xx or 3xx" value={f.expect_status} onChange={(e) => setF({ ...f, expect_status: e.target.value })} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.on_status_page} onChange={(e) => setF({ ...f, on_status_page: e.target.checked })} /> Show on the public status page
        </label>
        {monitor && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!f.enabled} onChange={(e) => setF({ ...f, enabled: !e.target.checked })} /> Pause checks
          </label>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center justify-between gap-2 pt-2">
          {monitor ? (
            <button
              className="btn-ghost text-red-600"
              onClick={async () => {
                if (!confirm(`Delete the monitor "${monitor.name}" and its history?`)) return;
                await api(`/api/sites/${site.id}/monitors/${monitor.id}`, { method: 'DELETE' });
                onSaved();
                onClose();
              }}
            >
              Delete
            </button>
          ) : (
            <span />
          )}
          <button className="btn-dark" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : monitor ? 'Save' : 'Add and check now'}
          </button>
        </div>
        {monitor?.last && (
          <p className="text-xs text-stone-500">
            Last checked {fmtAgo(Date.now() - monitor.last.ts)} ago: {monitor.last.error ?? `HTTP ${monitor.last.status}, ${monitor.last.ms} ms`}
          </p>
        )}
      </div>
    </Modal>
  );
}
