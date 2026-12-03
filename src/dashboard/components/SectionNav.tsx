import { navigate } from '../App';

/** The dashboard's sections. Each has its own address: /site/<id> for the overview, /site/<id>/<section> for the rest. */
export const SECTIONS = [
  { id: '', label: 'Overview' },
  { id: 'ask', label: 'Ask AI' },
  { id: 'events', label: 'Events' },
  { id: 'retention', label: 'Retention' },
  { id: 'ai', label: 'AI traffic' },
  { id: 'performance', label: 'Performance' },
  { id: 'errors', label: 'Errors' },
  { id: 'uptime', label: 'Uptime' },
] as const;

export type Section = (typeof SECTIONS)[number]['id'];
export const isSection = (s: string): s is Section => SECTIONS.some((x) => x.id === s);

export function SectionNav({ siteId, active }: { siteId: string; active: Section }) {
  return (
    <nav className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 pb-1" aria-label="Dashboard sections">
      {SECTIONS.map((s) => (
        <a
          key={s.id}
          href={`/site/${siteId}${s.id ? `/${s.id}` : ''}${window.location.search}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            navigate(`/site/${siteId}${s.id ? `/${s.id}` : ''}${window.location.search}`);
          }}
          aria-current={active === s.id ? 'page' : undefined}
          className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm transition-colors ${
            active === s.id ? 'bg-ink font-medium text-paper' : 'text-stone-500 hover:bg-stone-100 hover:text-ink'
          }`}
        >
          {s.label}
        </a>
      ))}
    </nav>
  );
}
