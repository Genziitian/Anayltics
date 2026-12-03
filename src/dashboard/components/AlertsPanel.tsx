import { useEffect, useState, type ReactNode } from 'react';
import { api, type Site } from '../lib/api';
import { fmtAgo } from '../lib/format';

type Kind = 'email' | 'slack' | 'discord' | 'telegram' | 'webhook';
interface Channel {
  id: string;
  kind: Kind;
  name: string;
  config: Record<string, string>;
  enabled: boolean;
  last_sent_at: number | null;
  last_error: string | null;
}
interface Rule {
  kind: string;
  label: string;
  about: string;
  enabled: boolean;
  threshold: number | null;
  has_threshold: boolean;
  cooldown_min: number;
  last_fired_at: number | null;
}
interface LogRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  ts: number;
  delivered: { name: string; ok: boolean; error: string | null }[];
}
interface Sub {
  email: string;
  frequency: 'weekly' | 'monthly';
  last_sent_at: number | null;
}
interface Data {
  email_configured: boolean;
  channels: Channel[];
  rules: Rule[];
  log: LogRow[];
  reports: Sub[];
}

const KINDS: { id: Kind; label: string; fields: { key: string; label: string; placeholder: string; help?: ReactNode }[] }[] = [
  { id: 'email', label: 'Email', fields: [{ key: 'to', label: 'Send to', placeholder: 'you@example.com, team@example.com' }] },
  {
    id: 'slack',
    label: 'Slack',
    fields: [{ key: 'url', label: 'Incoming webhook URL', placeholder: 'https://hooks.slack.com/services/…', help: 'In Slack: Apps → Incoming Webhooks → Add to a channel, then copy the Webhook URL.' }],
  },
  {
    id: 'discord',
    label: 'Discord',
    fields: [{ key: 'url', label: 'Webhook URL', placeholder: 'https://discord.com/api/webhooks/…', help: 'In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.' }],
  },
  {
    id: 'telegram',
    label: 'Telegram',
    fields: [
      { key: 'token', label: 'Bot token', placeholder: '123456789:AA…', help: 'Message @BotFather, send /newbot, and copy the token. Then send your bot any message (or add it to a group).' },
      { key: 'chat_id', label: 'Chat id', placeholder: '123456789', help: 'Open https://api.telegram.org/bot<token>/getUpdates after messaging the bot; the chat id is under "chat":{"id":…}.' },
    ],
  },
  {
    id: 'webhook',
    label: 'Webhook',
    fields: [
      { key: 'url', label: 'URL', placeholder: 'https://example.com/hooks/gi' },
      { key: 'secret', label: 'Signing secret (optional)', placeholder: 'Leave empty to generate one', help: 'Each POST carries x-gi-signature: the hex HMAC-SHA256 of the body with this secret.' },
    ],
  },
];

const kindLabel = (k: string) => KINDS.find((x) => x.id === k)?.label ?? k;

function Section({ title, desc, children }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-10 last:mb-0">
      <h3 className="text-[17px] font-semibold tracking-tight">{title}</h3>
      {desc && <p className="mt-1 text-sm leading-relaxed text-stone-500">{desc}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-ink' : 'bg-stone-300'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

/** Settings → Alerts & reports: where alerts go, what triggers them, what was sent, and the summary emails. */
export function AlertsPanel({ site, toast }: { site: Site; toast: (text: string, error?: boolean) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [adding, setAdding] = useState<Kind | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [sub, setSub] = useState<{ email: string; frequency: 'weekly' | 'monthly' }>({ email: '', frequency: 'weekly' });
  const base = `/api/sites/${site.id}`;
  const load = () => api<Data>(`${base}/alerts`).then(setData, (e) => toast(e.message, true));
  useEffect(() => {
    load();
  }, [site.id]);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast(ok);
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <p className="text-sm text-stone-500">Loading…</p>;
  const kind = KINDS.find((k) => k.id === adding);
  const unit = (r: Rule) => (r.kind === 'payment' ? site.currency : r.kind === 'spike' ? '× usual' : r.kind === 'drop' ? 'of usual' : '');

  return (
    <>
      <Section title="Where alerts go" desc="Every alert below is sent to all the channels that are on. Use Send test to check one.">
        {!data.email_configured && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Email alerts and reports need <span className="font-mono">RESEND_API_KEY</span> and <span className="font-mono">EMAIL_FROM</span> in the server's environment (Render → Environment). Slack, Discord, Telegram and webhooks work without them.
          </p>
        )}
        {data.channels.length > 0 && (
          <ul className="mb-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {data.channels.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <Switch on={c.enabled} label={`Send alerts to ${c.name}`} onChange={(v) => run(`t${c.id}`, () => api(`${base}/alerts/channels/${c.id}`, { method: 'PATCH', json: { enabled: v } }))} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {c.name} <span className="font-normal text-stone-400">· {kindLabel(c.kind)}</span>
                  </p>
                  <p className="truncate text-xs text-stone-500">{c.config.to ?? c.config.chat_id ?? c.config.url}</p>
                  {c.last_error ? (
                    <p className="text-xs text-red-600">Last send failed: {c.last_error}</p>
                  ) : c.last_sent_at ? (
                    <p className="text-xs text-stone-400">Last sent {fmtAgo(c.last_sent_at)}</p>
                  ) : null}
                </div>
                <button className="btn" disabled={busy === `s${c.id}`} onClick={() => run(`s${c.id}`, async () => {
                  const r = await api<{ ok: boolean; error: string | null }>(`${base}/alerts/channels/${c.id}/test`, { method: 'POST' });
                  if (!r.ok) throw new Error(`Test failed: ${r.error}`);
                }, 'Test sent')}>
                  {busy === `s${c.id}` ? 'Sending…' : 'Send test'}
                </button>
                <button className="btn-ghost text-red-600" onClick={() => confirm(`Remove ${c.name}?`) && run(`d${c.id}`, () => api(`${base}/alerts/channels/${c.id}`, { method: 'DELETE' }))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button key={k.id} className={adding === k.id ? 'btn-dark' : 'btn'} onClick={() => { setAdding(adding === k.id ? null : k.id); setForm({}); }}>
              + {k.label}
            </button>
          ))}
        </div>
        {kind && (
          <form
            className="mt-4 rounded-xl border border-stone-200 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              run('add', async () => {
                const { name, ...config } = form;
                await api(`${base}/alerts/channels`, { method: 'POST', json: { kind: kind.id, name, config } });
                setAdding(null);
                setForm({});
              }, `${kind.label} added`);
            }}
          >
            <label className="label" htmlFor="ch-name">Name</label>
            <input id="ch-name" className="input" placeholder={kind.label} value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            {kind.fields.map((f) => (
              <div key={f.key} className="mt-3">
                <label className="label" htmlFor={`ch-${f.key}`}>{f.label}</label>
                <input id={`ch-${f.key}`} className="input font-mono" placeholder={f.placeholder} value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} autoComplete="off" />
                {f.help && <p className="hint">{f.help}</p>}
              </div>
            ))}
            <button className="btn-dark mt-4" disabled={busy === 'add'}>{busy === 'add' ? 'Adding…' : `Add ${kind.label}`}</button>
          </form>
        )}
      </Section>

      <Section title="What to alert on" desc="Alerts with a cooldown send at most once in that many minutes.">
        <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
          {data.rules.map((r) => (
            <li key={r.kind} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <div className="pt-0.5">
                <Switch on={r.enabled} label={r.label} onChange={(v) => run(`r${r.kind}`, () => api(`${base}/alerts/rules/${r.kind}`, { method: 'PATCH', json: { enabled: v } }))} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{r.label}</p>
                <p className="text-xs leading-relaxed text-stone-500">{r.about}</p>
                {r.last_fired_at && <p className="text-xs text-stone-400">Last sent {fmtAgo(r.last_fired_at)}</p>}
              </div>
              {r.has_threshold && (
                <label className="flex items-center gap-1.5 text-xs text-stone-500">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    className="input w-20 py-1 text-right"
                    defaultValue={r.threshold ?? ''}
                    aria-label={`${r.label} threshold`}
                    onBlur={(e) => Number(e.target.value) !== r.threshold && run(`h${r.kind}`, () => api(`${base}/alerts/rules/${r.kind}`, { method: 'PATCH', json: { threshold: e.target.value } }), 'Saved')}
                  />
                  {unit(r)}
                </label>
              )}
              {r.cooldown_min > 0 && (
                <label className="flex items-center gap-1.5 text-xs text-stone-500">
                  <input
                    type="number"
                    min={0}
                    className="input w-20 py-1 text-right"
                    defaultValue={r.cooldown_min}
                    aria-label={`${r.label} cooldown in minutes`}
                    onBlur={(e) => Number(e.target.value) !== r.cooldown_min && run(`c${r.kind}`, () => api(`${base}/alerts/rules/${r.kind}`, { method: 'PATCH', json: { cooldown_min: e.target.value } }), 'Saved')}
                  />
                  min
                </label>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Email reports" desc="A summary on Monday morning (weekly) or the 1st of the month (monthly), at 9:00 in the site's timezone: visitors, revenue and conversion against the period before, top sources, pages and campaigns, uptime and errors.">
        {data.reports.length > 0 && (
          <ul className="mb-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {data.reports.map((s) => (
              <li key={`${s.email}${s.frequency}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate">{s.email}</span>
                <span className="text-stone-500">{s.frequency === 'weekly' ? 'Weekly' : 'Monthly'}</span>
                <span className="w-28 text-right text-xs text-stone-400">{s.last_sent_at ? `sent ${fmtAgo(s.last_sent_at)}` : 'not sent yet'}</span>
                <button className="btn-ghost text-red-600" onClick={() => run('u', () => api(`${base}/reports?email=${encodeURIComponent(s.email)}&frequency=${s.frequency}`, { method: 'DELETE' }))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            run('sub', async () => {
              await api(`${base}/reports`, { method: 'POST', json: sub });
              setSub({ ...sub, email: '' });
            }, 'Subscribed');
          }}
        >
          <input className="input" type="email" placeholder="you@example.com" value={sub.email} onChange={(e) => setSub({ ...sub, email: e.target.value })} aria-label="Email for reports" />
          <select className="input sm:w-36" value={sub.frequency} onChange={(e) => setSub({ ...sub, frequency: e.target.value as 'weekly' | 'monthly' })} aria-label="How often">
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
          <button className="btn-dark shrink-0" disabled={busy === 'sub' || !data.email_configured}>Add</button>
          <button
            type="button"
            className="btn shrink-0"
            disabled={busy === 'pre' || !data.email_configured || !sub.email}
            onClick={() => run('pre', () => api(`${base}/reports/preview`, { method: 'POST', json: sub }), `Preview sent to ${sub.email}`)}
          >
            {busy === 'pre' ? 'Sending…' : 'Send a preview'}
          </button>
        </form>
      </Section>

      <Section title="Recent alerts" desc="The last 50, kept for 90 days.">
        {data.log.length ? (
          <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
            {data.log.map((l) => (
              <li key={l.id} className="px-4 py-2.5">
                <div className="flex items-baseline gap-3">
                  <p className="min-w-0 flex-1 text-sm font-medium">{l.title}</p>
                  <span className="shrink-0 text-xs text-stone-400">{fmtAgo(l.ts)}</span>
                </div>
                <p className="whitespace-pre-line text-xs text-stone-500">{l.body}</p>
                <p className="mt-0.5 text-xs">
                  {l.delivered.map((d, i) => (
                    <span key={i} className={d.ok ? 'text-stone-400' : 'text-red-600'} title={d.error ?? undefined}>
                      {i > 0 && ' · '}
                      {d.ok ? '✓' : '✗'} {d.name}
                    </span>
                  ))}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-stone-500">No alerts yet.</p>
        )}
      </Section>
    </>
  );
}
