import { CrawlersPanel } from '../components/CrawlersPanel';
import { SourceIcon } from '../components/Icons';
import { qs, type BreakdownRow, type Overview } from '../lib/api';
import { useDash } from '../lib/context';
import { fmtNumber, fmtPct } from '../lib/format';
import { useApi } from '../lib/useApi';

/** Visitors sent by AI assistants (ChatGPT, Perplexity, Claude, Gemini, Copilot…), what they paid, and the AI crawlers reading the site. */
export function AiView({ overview }: { overview: Overview | null }) {
  const { site, base, q, reloadKey, money, addFilter, readOnly } = useDash();
  const aiQ = { ...q, filters: { ...q.filters, channel: 'AI' } };
  const { data: ai } = useApi<Overview>(`${base}/${site.id}/overview?${qs(aiQ)}`, reloadKey);
  const { data: rows } = useApi<BreakdownRow[]>(`${base}/${site.id}/breakdown?${qs(aiQ, { dim: 'source' })}`, reloadKey);
  const all = overview?.current.visitors ?? 0;
  const c = ai?.current;
  const max = Math.max(1, ...(rows ?? []).map((r) => r.visitors));

  return (
    <>
      <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-stone-200 bg-stone-200 lg:grid-cols-4">
        <Kpi label="Visitors from AI" value={c ? fmtNumber(c.visitors) : '…'} />
        <Kpi label="Share of all visitors" value={c && all ? fmtPct(c.visitors / all, 1) : c ? '0%' : '…'} />
        <Kpi label="Revenue from AI" value={c ? money(c.revenue, true) : '…'} />
        <Kpi label="Conversion" value={c ? fmtPct(c.conversionRate, 2) : '…'} />
      </div>

      <section className="card mt-3 overflow-hidden">
        <div className="border-b border-stone-200 px-4 py-3 text-sm font-medium">Assistants</div>
        {rows && !rows.length && (
          <p className="px-6 py-10 text-center text-sm text-stone-400">
            No visitors from AI assistants in these dates. They show up here when someone clicks a link in ChatGPT, Perplexity, Claude, Gemini or Copilot.
          </p>
        )}
        {rows && rows.length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-stone-500">
                <th className="px-4 py-2 font-normal">Assistant</th>
                <th className="px-2 py-2 text-right font-normal">Visitors</th>
                <th className="px-2 py-2 text-right font-normal">Customers</th>
                <th className="px-2 py-2 text-right font-normal">Conv.</th>
                <th className="px-4 py-2 text-right font-normal">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.label ?? ''}
                  className={`border-t border-stone-100 ${readOnly ? '' : 'cursor-pointer hover:bg-stone-50'}`}
                  onClick={() => !readOnly && r.label && addFilter('source', r.label)}
                >
                  <td className="relative px-4 py-2.5">
                    <div className="absolute inset-y-1.5 left-2 rounded-md bg-visitorsSoft" style={{ width: `calc(${(r.visitors / max) * 100}% - 16px)` }} />
                    <span className="relative flex items-center gap-2.5">
                      <SourceIcon source={r.label} domain={r.extra} />
                      {r.label}
                    </span>
                  </td>
                  <td className="num px-2 py-2.5 text-right">{fmtNumber(r.visitors)}</td>
                  <td className="num px-2 py-2.5 text-right">{fmtNumber(r.customers)}</td>
                  <td className="num px-2 py-2.5 text-right">{r.visitors ? fmtPct(r.customers / r.visitors, 1) : '—'}</td>
                  <td className="num px-4 py-2.5 text-right">{money(r.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <h2 className="mb-2 mt-6 text-sm font-medium text-stone-600">AI and search crawlers reading your pages</h2>
      <CrawlersPanel />
    </>
  );
}

const Kpi = ({ label, value }: { label: string; value: string }) => (
  <div className="bg-surface px-4 py-3.5 sm:px-5">
    <div className="text-[13px] text-stone-500">{label}</div>
    <div className="num mt-1 text-[26px] font-semibold leading-none tracking-tight">{value}</div>
  </div>
);
