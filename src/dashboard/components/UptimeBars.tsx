export interface DayBar {
  day: string;
  total: number;
  failed: number;
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${(Math.floor(v * 10000) / 100).toFixed(2)}%`);
export const fmtUptime = pct;

/** One bar per day for 90 days: green when every check passed, amber with a few failures, red with many, grey without data. */
export function UptimeBars({ days }: { days: DayBar[] }) {
  return (
    <div className="flex h-8 items-stretch gap-[2px]">
      {days.map((d) => {
        const share = d.total ? (d.total - d.failed) / d.total : null;
        const cls = share === null ? 'bg-stone-200' : share >= 0.999 ? 'bg-emerald-500' : share >= 0.95 ? 'bg-amber-400' : 'bg-red-500';
        return (
          <div
            key={d.day}
            className={`flex-1 rounded-[2px] ${cls}`}
            title={`${new Date(d.day + 'T12:00:00Z').toLocaleDateString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' })}: ${share === null ? 'no data' : `${pct(share)} up${d.failed ? `, ${d.failed} failed check${d.failed === 1 ? '' : 's'}` : ''}`}`}
          />
        );
      })}
    </div>
  );
}

export function StatusDot({ status }: { status: string }) {
  const cls = status === 'up' ? 'bg-emerald-500' : status === 'down' ? 'bg-red-500' : status === 'paused' ? 'bg-stone-400' : 'bg-amber-400';
  return (
    <span className="relative flex h-2.5 w-2.5 shrink-0">
      {status === 'down' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-60" />}
      <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${cls}`} />
    </span>
  );
}

export const statusLabel = (s: string) => (s === 'up' ? 'Up' : s === 'down' ? 'Down' : s === 'paused' ? 'Paused' : 'Checking…');
