import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type Site } from '../lib/api';
import { fmtAgo } from '../lib/format';

type Toast = (text: string, error?: boolean) => void;

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${on ? 'bg-ink' : 'bg-stone-300'}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function Row({ title, desc, children }: { title: string; desc: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-stone-200 bg-surface px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <div className="mt-0.5 text-[13px] leading-relaxed text-stone-500">{desc}</div>
      </div>
      {children}
    </div>
  );
}

const DOCS = 'https://github.com/Genziitian/Anayltics/blob/main/docs';
const RETENTION = [
  { v: null, label: 'Keep everything' },
  { v: 3, label: '3 months' },
  { v: 6, label: '6 months' },
  { v: 12, label: '1 year' },
  { v: 24, label: '2 years' },
  { v: 36, label: '3 years' },
  { v: 60, label: '5 years' },
];

export function PrivacyPanel({ site, save }: { site: Site; save: (patch: Partial<Site>, msg?: string) => Promise<void> }) {
  const [confirmRetention, setConfirmRetention] = useState<number | null | undefined>(undefined);
  return (
    <section>
      <h3 className="text-[17px] font-semibold tracking-tight">Privacy</h3>
      <p className="mt-1 text-sm leading-relaxed text-stone-500">How visitors are counted and what's kept about buyers. Each setting is for this website only.</p>

      <div className="mt-4 space-y-3">
        <Row
          title="Cookieless mode"
          desc={
            <>
              Nothing is stored in the visitor's browser. A visitor is a hash of a daily salt, this site, their IP address and browser. Salts are
              deleted 35 minutes after their day ends, so past days can't be linked back to anyone.
              <span className="mt-1.5 block text-amber-700">
                The trade-off: the same person counts as a new visitor each day, and a payment made on a later day is matched only through the checkout
                itself, identify, email or phone. "Saw a reel, paid two weeks later" may go uncredited.
              </span>
              {site.cookieless && (
                <span className="mt-1.5 block text-ink">
                  Add <code>data-cookieless</code> to the script tag (Settings → Install shows it) so the browser stops storing ids.
                </span>
              )}
            </>
          }
        >
          <Switch on={!!site.cookieless} label="Cookieless mode" onChange={(on) => save({ cookieless: on }, on ? 'Cookieless mode is on' : 'Cookie mode is back on')} />
        </Row>

        <Row
          title="Mask buyer emails and phones"
          desc={
            <>
              Payments and identified visitors store <code>p***@g***.com</code> and <code>••••••3210</code>, each with a keyed hash so payments still match
              the right visitor. Turning it on also masks what's stored now. This can't be undone.
            </>
          }
        >
          <Switch
            on={!!site.mask_pii}
            label="Mask buyer emails and phones"
            onChange={(on) => {
              if (!on) return save({ mask_pii: false }, 'New contacts are stored as given');
              if (window.confirm('Mask every stored email and phone for this site? Masked values can’t be turned back into the originals.')) {
                return save({ mask_pii: true }, 'Emails and phones are masked');
              }
            }}
          />
        </Row>

        <Row
          title="Keep visits for"
          desc="Older visits, pageviews, events, web vitals and errors are deleted for good. Payments are always kept: they're your financial records."
        >
          <select
            className="input w-auto"
            value={site.retention_months ?? ''}
            onChange={(e) => {
              const v = e.target.value ? Number(e.target.value) : null;
              if (v === null || (site.retention_months != null && v >= site.retention_months)) save({ retention_months: v }, 'Retention saved');
              else setConfirmRetention(v);
            }}
          >
            {RETENTION.map((r) => (
              <option key={r.label} value={r.v ?? ''}>
                {r.label}
              </option>
            ))}
          </select>
        </Row>
        {confirmRetention !== undefined && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            Visits older than {RETENTION.find((r) => r.v === confirmRetention)?.label.toLowerCase()} will be deleted within a few hours, and can't be brought
            back.
            <div className="mt-2 flex gap-2">
              <button
                className="btn-dark bg-red-600"
                onClick={() => {
                  save({ retention_months: confirmRetention }, 'Retention saved');
                  setConfirmRetention(undefined);
                }}
              >
                Delete older visits
              </button>
              <button className="btn" onClick={() => setConfirmRetention(undefined)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <h3 className="mt-10 text-[17px] font-semibold tracking-tight">Privacy policy and DPA</h3>
      <p className="mt-1 text-sm leading-relaxed text-stone-500">
        Templates for {site.domain}'s own pages, written for India's DPDP Act and the GDPR. Fill in the bracketed parts, and have them checked if you're
        unsure.
      </p>
      <ul className="mt-3 space-y-1.5 text-sm">
        <li>
          <a className="font-medium text-ink underline decoration-stone-300 underline-offset-2 hover:decoration-ink" href={`${DOCS}/privacy-policy.md`} target="_blank" rel="noreferrer">
            Analytics section for your privacy policy
          </a>
        </li>
        <li>
          <a className="font-medium text-ink underline decoration-stone-300 underline-offset-2 hover:decoration-ink" href={`${DOCS}/dpa.md`} target="_blank" rel="noreferrer">
            Data processing agreement template
          </a>
        </li>
      </ul>
    </section>
  );
}

// ---------- imports

interface ImportRow {
  id: string;
  source: 'plausible' | 'ga4';
  first_day: string;
  last_day: string;
  visits: number;
  pageviews: number;
  skipped_days: number;
  created_at: number;
}

/** The CSV files inside a .zip (stored or deflated entries), unpacked in the browser. */
async function unzip(buf: ArrayBuffer): Promise<{ name: string; text: string }[]> {
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('That .zip file looks damaged.');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: { name: string; text: string }[] = [];
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const skip = nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nameLen));
    p += 46 + skip;
    if (!/\.csv$/i.test(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = new Uint8Array(buf, start, size);
    let bytes: ArrayBuffer;
    if (method === 0) bytes = data.slice().buffer;
    else if (method === 8) bytes = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    else throw new Error(`${name} uses a compression this page can't read; unzip it and choose the CSV files.`);
    out.push({ name: name.split('/').pop()!, text: new TextDecoder().decode(bytes) });
  }
  return out;
}

export function ImportPanel({ site, toast }: { site: Site; toast: Toast }) {
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api<ImportRow[]>(`/api/sites/${site.id}/imports`).then(setRows).catch(() => setRows([]));
  useEffect(() => {
    load();
  }, [site.id]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    try {
      const files: { name: string; text: string }[] = [];
      for (const f of Array.from(list)) {
        if (/\.zip$/i.test(f.name)) files.push(...(await unzip(await f.arrayBuffer())));
        else files.push({ name: f.name, text: await f.text() });
      }
      const r = await api<ImportRow>(`/api/sites/${site.id}/imports`, { method: 'POST', json: { files } });
      toast(`Imported ${r.visits.toLocaleString('en-IN')} visits, ${r.first_day} to ${r.last_day}${r.skipped_days ? ` (${r.skipped_days} days skipped)` : ''}`);
      load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function remove(r: ImportRow) {
    if (!window.confirm(`Delete the ${r.source === 'ga4' ? 'GA4' : 'Plausible'} import of ${r.first_day} to ${r.last_day}?`)) return;
    try {
      await api(`/api/sites/${site.id}/imports/${r.id}`, { method: 'DELETE' });
      toast('Import deleted');
      load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  }

  return (
    <section>
      <h3 className="text-[17px] font-semibold tracking-tight">Import history</h3>
      <p className="mt-1 text-sm leading-relaxed text-stone-500">
        Bring in visits from before GI Tracker. Days that already have tracked or imported visits are skipped, so nothing is counted twice.
      </p>

      <div className="mt-4 space-y-3 text-sm leading-relaxed">
        <details className="rounded-lg border border-stone-200 bg-surface px-4 py-3" open>
          <summary className="cursor-pointer font-medium">From Plausible</summary>
          <p className="mt-2 text-stone-600">
            In Plausible, open the site's <b>Settings → Imports &amp; Exports → Export data</b>, then choose the .zip it emails you. You get visits,
            sources and campaigns, pages, entry pages, countries and cities, devices, browsers, systems and custom events.
          </p>
        </details>
        <details className="rounded-lg border border-stone-200 bg-surface px-4 py-3">
          <summary className="cursor-pointer font-medium">From Google Analytics 4</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-stone-600">
            <li>
              In GA4, open <b>Explore → Free form</b>.
            </li>
            <li>
              Rows: <b>Date</b>. Values: <b>Sessions</b>, <b>Total users</b>, <b>Views</b>, <b>Engaged sessions</b>, <b>Average session duration</b>. Set
              rows to show 5,000 or more, then <b>Download → CSV</b>. This file has the daily totals.
            </li>
            <li>
              For breakdowns, add one more dimension next to Date (Session source / medium, Country, City, Device category, Browser, Operating system,
              Landing page, or Page path) with Sessions (Views for pages), and download each as its own CSV.
            </li>
            <li>Choose all the CSV files together.</li>
          </ol>
        </details>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <input ref={input} type="file" accept=".csv,.zip" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
        <button className="btn-dark" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Importing…' : 'Choose files'}
        </button>
        <span className="text-[13px] text-stone-500">.zip or .csv, up to 40 MB</span>
      </div>
      <p className="hint mt-2">
        Imports have daily totals only. Each report adds up to the original numbers, but combinations (such as Google visitors from Delhi) are estimates.
      </p>

      {!!rows?.length && (
        <ul className="mt-6 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-surface">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <div>
                <p className="font-medium">
                  {r.source === 'ga4' ? 'Google Analytics 4' : 'Plausible'}: {r.first_day} to {r.last_day}
                </p>
                <p className="text-[13px] text-stone-500">
                  {r.visits.toLocaleString('en-IN')} visits, {r.pageviews.toLocaleString('en-IN')} pageviews · imported {fmtAgo(Date.now() - Number(r.created_at))} ago
                  {r.skipped_days ? ` · ${r.skipped_days} days skipped` : ''}
                </p>
              </div>
              <button className="btn text-red-600" onClick={() => remove(r)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
