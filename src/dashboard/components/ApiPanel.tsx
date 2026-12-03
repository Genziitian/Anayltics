import { useEffect, useState, type ReactNode } from 'react';
import { api, type Site } from '../lib/api';
import { fmtAgo } from '../lib/format';
import { CodeBlock } from './CodeBlock';

interface Key {
  id: string;
  name: string;
  prefix: string;
  site_id: string | null;
  created_at: number;
  last_used_at: number | null;
}

function Section({ title, desc, children }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-10 last:mb-0">
      <h3 className="text-[17px] font-semibold tracking-tight">{title}</h3>
      {desc && <p className="mt-1 text-sm leading-relaxed text-stone-500">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Settings → API & AI: read-only API keys, and how to connect Claude, Cursor or ChatGPT through MCP. */
export function ApiPanel({ site, toast }: { site: Site; toast: (text: string, error?: boolean) => void }) {
  const [keys, setKeys] = useState<Key[]>([]);
  const [ai, setAi] = useState<boolean | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'site' | 'all'>('site');
  const [created, setCreated] = useState<string | null>(null);
  const origin = window.location.origin;
  const load = () =>
    api<{ keys: Key[]; ai: boolean }>('/api/keys').then((d) => {
      setKeys(d.keys);
      setAi(d.ai);
    });
  useEffect(() => {
    load();
  }, []);

  const key = created ?? 'gi_YOUR_KEY';
  const claudeCode = `claude mcp add --transport http gi-tracker ${origin}/api/mcp \\\n  --header "Authorization: Bearer ${key}"`;
  const json = JSON.stringify({ mcpServers: { 'gi-tracker': { type: 'http', url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
  const curl = `curl "${origin}/api/v1/sites/${site.domain}/stats?period=30d" \\\n  -H "Authorization: Bearer ${key}"`;

  return (
    <>
      <Section title="API keys" desc="Read-only keys for the API and for AI tools (MCP). A key can read one website or all of them; it can't change anything. The key is shown once, when you create it.">
        {keys.length > 0 && (
          <ul className="mb-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{k.name}</p>
                  <p className="text-xs text-stone-500">
                    <span className="font-mono">{k.prefix}…</span> · {k.site_id ? (k.site_id === site.id ? 'this website' : 'one other website') : 'all websites'} ·{' '}
                    {k.last_used_at ? `used ${fmtAgo(k.last_used_at)}` : 'never used'}
                  </p>
                </div>
                <button
                  className="btn-ghost text-red-600"
                  onClick={async () => {
                    if (!confirm(`Delete "${k.name}"? Anything using it stops working.`)) return;
                    await api(`/api/keys/${k.id}`, { method: 'DELETE' });
                    load();
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const k = await api<{ key: string }>('/api/keys', { method: 'POST', json: { name: name || 'API key', site_id: scope === 'site' ? site.id : null } });
              setCreated(k.key);
              setName('');
              load();
            } catch (err) {
              toast((err as Error).message, true);
            }
          }}
        >
          <input className="input" placeholder="Name, e.g. Claude Desktop" value={name} onChange={(e) => setName(e.target.value)} aria-label="Key name" />
          <select className="input sm:w-44" value={scope} onChange={(e) => setScope(e.target.value as 'site' | 'all')} aria-label="What the key can read">
            <option value="site">This website</option>
            <option value="all">All websites</option>
          </select>
          <button className="btn-dark shrink-0">Create key</button>
        </form>
        {created && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p className="mb-2 text-sm font-medium text-amber-900">Copy this key now. It won't be shown again.</p>
            <CodeBlock>{created}</CodeBlock>
          </div>
        )}
      </Section>

      <Section title="Connect Claude, Cursor or ChatGPT (MCP)" desc="Your AI assistant can then answer questions like “how did the Diwali campaign do?” from your real numbers.">
        <p className="label">Claude Code</p>
        <CodeBlock>{claudeCode}</CodeBlock>
        <p className="label mt-4">Claude Desktop, Cursor, Windsurf and other MCP clients (mcp.json)</p>
        <CodeBlock>{json}</CodeBlock>
        <p className="hint mt-2">
          In claude.ai or ChatGPT, add a custom connector with the URL <span className="font-mono">{origin}/api/mcp</span> and the key as a Bearer token, where the client allows custom headers.
        </p>
      </Section>

      <Section title="REST API" desc="Every answer the dashboard shows, as JSON. Endpoints: stats, breakdown (?dimension=source), payments, realtime, event (?name=signup), funnel, retention, health. Common parameters: period (today, 7d, 30d, 90d, 12m, custom with from/to), filters (JSON).">
        <CodeBlock>{curl}</CodeBlock>
      </Section>

      <Section title="Ask AI">
        <p className="text-sm text-stone-600">
          {ai === null
            ? '…'
            : ai
              ? 'Ask AI is on: open the Ask AI tab on the dashboard.'
              : 'Ask AI needs ANTHROPIC_API_KEY in the server environment (Render → Environment). Questions go to Claude with this site’s numbers; visitor names and emails are not sent.'}
        </p>
      </Section>
    </>
  );
}
