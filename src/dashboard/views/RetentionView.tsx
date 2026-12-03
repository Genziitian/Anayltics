import { qs } from '../lib/api';
import { useDash } from '../lib/context';
import { fmtNumber } from '../lib/format';
import { usePref } from '../lib/prefs';
import { useApi } from '../lib/useApi';

interface Retention {
  unit: 'week' | 'month';
  periods: number;
  cohorts: { cohort: string; size: number; retained: (number | null)[] }[];
}

const label = (day: string, unit: 'week' | 'month') =>
  new Date(day + 'T00:00:00Z').toLocaleDateString('en', unit === 'week' ? { day: 'numeric', month: 'short', timeZone: 'UTC' } : { month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * Visitors grouped by when they first came, and the share who came back in each week (or month) after. The
 * dashboard's filters apply to that first visit, so "Referrer: Instagram" shows how Instagram visitors stick.
 */
export function RetentionView() {
  const { site, base, q, reloadKey } = useDash();
  const [unit, setUnit] = usePref<'week' | 'month'>('gi_retention_unit', 'week');
  const { data, loading } = useApi<Retention>(`${base}/${site.id}/retention?${qs(q, { unit })}`, reloadKey);
  const cols = data ? Array.from({ length: data.periods + 1 }, (_, i) => i) : [];
  const total = data?.cohorts.reduce((n, c) => n + c.size, 0) ?? 0;
  // The average return rate per period, weighted by cohort size, over cohorts old enough to have that period.
  const avg = cols.map((i) => {
    const rows = (data?.cohorts ?? []).filter((c) => c.retained[i] !== null && c.size);
    const size = rows.reduce((n, c) => n + c.size, 0);
    return size ? rows.reduce((n, c) => n + (c.retained[i] ?? 0), 0) / size : null;
  });

  return (
    <section className={`card mt-5 overflow-hidden ${loading && !data ? 'animate-pulse' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-medium">Retention</h2>
          <p className="text-xs text-stone-500">Visitors by {unit} of first visit, and the share who came back in each {unit} after.</p>
        </div>
        <div className="tabs">
          {(['week', 'month'] as const).map((u) => (
            <button key={u} className={`tab ${unit === u ? 'tab-active' : ''}`} onClick={() => setUnit(u)}>
              {u === 'week' ? 'Weekly' : 'Monthly'}
            </button>
          ))}
        </div>
      </div>
      {data && !data.cohorts.length && <p className="px-6 py-14 text-center text-sm text-stone-400">No first visits in these dates. Try a longer range.</p>}
      {data && data.cohorts.length > 0 && (
        <div className="overflow-x-auto p-3">
          <table className="w-full border-separate border-spacing-0.5 text-sm">
            <thead>
              <tr className="text-xs text-stone-500">
                <th className="px-2 py-1.5 text-left font-normal">First visit</th>
                <th className="px-2 py-1.5 text-right font-normal">Visitors</th>
                {cols.map((i) => (
                  <th key={i} className="px-1 py-1.5 text-center font-normal">
                    {i === 0 ? (unit === 'week' ? 'Week 0' : 'Month 0') : i}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="text-xs font-medium">
                <td className="px-2 py-2">All</td>
                <td className="num px-2 py-2 text-right">{fmtNumber(total)}</td>
                {avg.map((a, i) => (
                  <Cell key={i} share={a} />
                ))}
              </tr>
              {data.cohorts.map((c) => (
                <tr key={c.cohort}>
                  <td className="whitespace-nowrap px-2 py-1.5 text-stone-600">{label(c.cohort, unit)}</td>
                  <td className="num px-2 py-1.5 text-right">{fmtNumber(c.size)}</td>
                  {c.retained.map((n, i) => (
                    <Cell key={i} share={n === null || !c.size ? null : n / c.size} count={n} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 px-2 text-xs text-stone-400">
            Returning visitors are recognised by their first-party visitor id. Visitors who clear cookies or switch devices count as new; identify()
            joins them back together.
          </p>
        </div>
      )}
    </section>
  );
}

function Cell({ share, count }: { share: number | null; count?: number | null }) {
  if (share === null) return <td className="rounded bg-stone-50" />;
  const pct = Math.round(share * 1000) / 10;
  return (
    <td
      className="num min-w-[52px] rounded px-1 py-1.5 text-center text-xs"
      style={{ background: `rgb(var(--visitors) / ${Math.max(0.06, Math.min(1, share) * 0.85)})`, color: share > 0.45 ? 'white' : undefined }}
      title={count !== undefined && count !== null ? `${fmtNumber(count)} visitors` : undefined}
    >
      {pct >= 10 ? Math.round(pct) : pct}%
    </td>
  );
}
