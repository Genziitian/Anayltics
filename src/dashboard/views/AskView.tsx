import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { useDash } from '../lib/context';
import { fmtAgo } from '../lib/format';

interface Msg {
  role: 'user' | 'assistant';
  text: string;
}
interface Conv {
  id: string;
  title: string;
  updated_at: number;
}

const EXAMPLES = [
  'Which sources brought the most revenue in the last 30 days?',
  'Why did visitors change this week compared with last week?',
  'Which campaigns bring visitors but no sales?',
  'Which pages do buyers usually land on first?',
  'How fast is the site, and which pages are slowest?',
];

/** Bold and inline code inside one line of an answer. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : part.startsWith('`') && part.endsWith('`') ? (
      <code key={i} className="rounded bg-stone-100 px-1 text-[0.9em]">
        {part.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/** The markdown answers use: paragraphs, headings, lists and tables. Rendered as elements, never as HTML. */
function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={i} className="my-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>{head?.map((h, j) => <th key={j} className="border-b border-stone-200 px-2 py-1.5 text-left font-medium text-stone-500">{inline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, k) => (
                <tr key={k}>{r.map((cell, j) => <td key={j} className="border-b border-stone-100 px-2 py-1.5 tabular-nums">{inline(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
      const L = ordered ? 'ol' : 'ul';
      blocks.push(
        <L key={i} className={`my-2 space-y-1 pl-5 ${ordered ? 'list-decimal' : 'list-disc'}`}>
          {items.map((it, j) => <li key={j}>{inline(it)}</li>)}
        </L>,
      );
      continue;
    }
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(<p key={i} className="mb-1 mt-3 font-semibold">{inline(h[1])}</p>);
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(\||[-*]\s|\d+\.\s|#)/.test(lines[i])) para.push(lines[i++]);
    blocks.push(<p key={i} className="my-2">{inline(para.join(' '))}</p>);
  }
  return <div className="text-[15px] leading-relaxed">{blocks}</div>;
}

/** Ask AI: questions about the site in plain words, answered from its own data. */
export function AskView() {
  const { site } = useDash();
  const base = `/api/sites/${site.id}/ask`;
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [conv, setConv] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const loadList = () =>
    api<{ configured: boolean; conversations: Conv[] }>(base).then((d) => {
      setConfigured(d.configured);
      setConvs(d.conversations);
    });
  useEffect(() => {
    loadList();
  }, [site.id]);
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), [msgs, busy]);

  const open = async (id: string) => {
    setError(null);
    const d = await api<{ id: string; messages: Msg[] }>(`${base}/${id}`);
    setConv(d.id);
    setMsgs(d.messages);
  };

  const send = async (q: string) => {
    if (!q.trim() || busy) return;
    setError(null);
    setBusy(true);
    setMsgs((m) => [...m, { role: 'user', text: q }]);
    setInput('');
    try {
      const r = await api<{ conversation: string; answer: string }>(base, { method: 'POST', json: { question: q, conversation: conv } });
      setConv(r.conversation);
      setMsgs((m) => [...m, { role: 'assistant', text: r.answer }]);
      loadList();
    } catch (e) {
      setError((e as Error).message);
      setMsgs((m) => m.slice(0, -1));
      setInput(q);
    } finally {
      setBusy(false);
    }
  };

  if (configured === false) {
    return (
      <section className="card mt-5 px-6 py-10 text-center">
        <p className="font-medium">Ask AI isn't set up yet</p>
        <p className="mx-auto mt-2 max-w-md text-sm text-stone-500">
          Add <span className="font-mono">ANTHROPIC_API_KEY</span> (from console.anthropic.com) to the server's environment, then reload. Questions are answered by Claude using this site's own numbers; visitor names and emails aren't sent.
        </p>
      </section>
    );
  }

  return (
    <div className="mt-5 grid gap-3 lg:grid-cols-[220px_1fr]">
      <aside className="card hidden h-fit p-2 lg:block">
        <button className="btn w-full justify-center" onClick={() => { setConv(null); setMsgs([]); setError(null); }}>
          New question
        </button>
        <ul className="mt-2 space-y-0.5">
          {convs.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button
                onClick={() => open(c.id)}
                className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm ${conv === c.id ? 'bg-stone-100 font-medium' : 'text-stone-600 hover:bg-stone-50'}`}
                title={`${c.title} · ${fmtAgo(c.updated_at)}`}
              >
                <span className="block truncate">{c.title}</span>
              </button>
              <button
                className="hidden px-1.5 text-stone-400 hover:text-red-600 group-hover:block"
                aria-label="Delete conversation"
                onClick={async () => {
                  await api(`${base}/${c.id}`, { method: 'DELETE' });
                  if (conv === c.id) { setConv(null); setMsgs([]); }
                  loadList();
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="card flex min-h-[480px] flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {!msgs.length && (
            <div className="py-6">
              <p className="text-lg font-semibold tracking-tight">Ask about {site.domain}</p>
              <p className="mt-1 text-sm text-stone-500">Answers come from this site's own visits, payments and health data.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {EXAMPLES.map((e) => (
                  <button key={e} className="rounded-full border border-stone-200 px-3 py-1.5 text-left text-sm text-stone-600 hover:bg-stone-50" onClick={() => send(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}
          {msgs.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl bg-ink px-4 py-2 text-[15px] text-paper">{m.text}</p>
              </div>
            ) : (
              <div key={i} className="max-w-[95%]">
                <Markdown text={m.text} />
              </div>
            ),
          )}
          {busy && <p className="animate-pulse text-sm text-stone-400">Looking at the numbers…</p>}
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div ref={end} />
        </div>
        <form
          className="flex gap-2 border-t border-stone-200 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <input className="input" placeholder={conv ? 'Ask a follow-up…' : 'Ask a question about your site…'} value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} maxLength={2000} aria-label="Question" />
          <button className="btn-dark shrink-0" disabled={busy || !input.trim()}>
            Ask
          </button>
        </form>
      </section>
    </div>
  );
}
