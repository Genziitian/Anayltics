import { useEffect, useState } from 'react';
import { api, type Site } from '../lib/api';
import { fmtAgo } from '../lib/format';
import { CopyField } from './CodeBlock';
import { Favicon } from './Icons';

interface Conn {
  id: string;
  label: string;
  setup: string;
  secret_label: string;
  extra_fields: { key: string; label: string }[];
  events: string[];
  connected: boolean;
  extra: Record<string, string>;
  last_event_at: number | null;
  last_error: string | null;
  event_count: number;
}

const DOMAINS: Record<string, string> = {
  stripe: 'stripe.com',
  cashfree: 'cashfree.com',
  phonepe: 'phonepe.com',
  payu: 'payu.in',
  lemonsqueezy: 'lemonsqueezy.com',
  paddle: 'paddle.com',
  polar: 'polar.sh',
  creem: 'creem.io',
  gumroad: 'gumroad.com',
  shopify: 'shopify.com',
  woocommerce: 'woocommerce.com',
  revenuecat: 'revenuecat.com',
};

/** What to do so payments link to visitors, per provider. */
const LINKING: Record<string, string> = {
  stripe: 'Payment Links and Checkout get client_reference_id from the tracker automatically. For Checkout Sessions you create on your server, add metadata: { gi_visitor_id } (and subscription_data.metadata for subscriptions) from gitracker.visitorId().',
  lemonsqueezy: 'Checkout links get checkout[custom][gi_visitor_id] from the tracker automatically.',
  gumroad: 'Product links get ?gi_visitor_id=… from the tracker automatically; Gumroad passes it back.',
  polar: 'Checkout links get metadata from the tracker automatically; for API checkouts add metadata: { gi_visitor_id }.',
  paddle: 'Pass customData: { gi_visitor_id: gitracker.visitorId() } to Paddle.Checkout.open().',
  cashfree: 'Add order_tags: { gi_visitor_id } when you create the order on your server (the browser sends it to you).',
  phonepe: 'Put gitracker.visitorId() in metaInfo.udf1 when you create the order.',
  payu: 'Send gitracker.visitorId() as udf1 in the payment form.',
  shopify: 'Add the tracker to your theme; it sets the cart attribute gi_visitor_id automatically.',
  woocommerce: 'Save the gi_visitor_id cookie into order meta "_gi_visitor_id" (a two-line snippet in your theme), or rely on email matching.',
  creem: 'Pass metadata: { gi_visitor_id } when you create the checkout.',
  revenuecat: 'The GI Tracker mobile SDKs set the subscriber attribute gi_visitor_id; otherwise payments match by app user id and email.',
};

/** Settings → Payments → More providers: connect any of the webhook providers. */
export function ProvidersPanel({ site, toast }: { site: Site; toast: (text: string, error?: boolean) => void }) {
  const [list, setList] = useState<Conn[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<{ secret: string; extra: Record<string, string> }>({ secret: '', extra: {} });
  const origin = window.location.origin;
  const load = () => api<Conn[]>(`/api/sites/${site.id}/providers`).then(setList);
  useEffect(() => {
    load();
  }, [site.id]);
  if (!list) return <p className="text-sm text-stone-500">Loading…</p>;

  return (
    <div className="space-y-2">
      {list.map((p) => {
        const isOpen = open === p.id;
        const url = `${origin}/api/webhooks/${p.id}/${site.id}${p.id === 'gumroad' ? '?token=YOUR_TOKEN' : ''}`;
        return (
          <div key={p.id} className="rounded-xl border border-stone-200">
            <button
              className="flex w-full items-center gap-3 px-4 py-3 text-left"
              onClick={() => {
                setOpen(isOpen ? null : p.id);
                setForm({ secret: '', extra: p.extra });
              }}
              aria-expanded={isOpen}
            >
              <Favicon domain={DOMAINS[p.id]} size={18} />
              <span className="flex-1 text-sm font-medium">{p.label}</span>
              {p.connected ? (
                <span className={`text-xs ${p.last_error ? 'text-red-600' : 'text-emerald-600'}`}>
                  {p.last_error ? `Last webhook failed: ${p.last_error}` : p.last_event_at ? `Connected · last event ${fmtAgo(p.last_event_at)}` : 'Connected · waiting for the first event'}
                </span>
              ) : (
                <span className="text-xs text-stone-400">Not connected</span>
              )}
            </button>
            {isOpen && (
              <div className="space-y-3 border-t border-stone-100 px-4 py-4 text-sm">
                <p className="text-stone-600">{p.setup}</p>
                <div>
                  <p className="label">Webhook URL</p>
                  <CopyField value={url} />
                  <p className="hint">
                    Events: {p.events.map((e, i) => <span key={e}>{i > 0 && ', '}<code>{e}</code></span>)}
                  </p>
                </div>
                <form
                  className="space-y-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await api(`/api/sites/${site.id}/providers/${p.id}`, { method: 'PUT', json: form });
                      toast(`${p.label} connected`);
                      setForm({ secret: '', extra: form.extra });
                      load();
                    } catch (err) {
                      toast((err as Error).message, true);
                    }
                  }}
                >
                  {p.extra_fields.map((f) => (
                    <div key={f.key}>
                      <label className="label" htmlFor={`pv-${p.id}-${f.key}`}>{f.label}</label>
                      <input id={`pv-${p.id}-${f.key}`} className="input font-mono" value={form.extra[f.key] ?? ''} onChange={(e) => setForm({ ...form, extra: { ...form.extra, [f.key]: e.target.value } })} autoComplete="off" />
                    </div>
                  ))}
                  <label className="label" htmlFor={`pv-${p.id}`}>{p.secret_label}</label>
                  <div className="flex gap-2">
                    <input
                      id={`pv-${p.id}`}
                      className="input font-mono"
                      type="password"
                      placeholder={p.connected ? '•••••••• (saved; paste to replace)' : ''}
                      value={form.secret}
                      onChange={(e) => setForm({ ...form, secret: e.target.value })}
                      autoComplete="off"
                    />
                    <button className="btn-dark shrink-0">{p.connected ? 'Save' : 'Connect'}</button>
                  </div>
                </form>
                {LINKING[p.id] && <p className="hint">Linking payments to visitors: {LINKING[p.id]}</p>}
                {p.connected && (
                  <button
                    className="btn-ghost text-red-600"
                    onClick={async () => {
                      if (!confirm(`Disconnect ${p.label}? Recorded payments stay.`)) return;
                      await api(`/api/sites/${site.id}/providers/${p.id}`, { method: 'DELETE' });
                      load();
                    }}
                  >
                    Disconnect
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
