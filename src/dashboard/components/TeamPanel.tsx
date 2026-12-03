import { useEffect, useState } from 'react';
import { api, type Site } from '../lib/api';
import { fmtAgo } from '../lib/format';
import { CopyField } from './CodeBlock';

type Toast = (text: string, error?: boolean) => void;

interface Member {
  id: string;
  email: string;
  name: string | null;
  role: 'admin' | 'viewer';
  site_ids: string[] | null;
  status: 'active' | 'invited' | 'expired';
  invited_at: number;
  last_login_at: number | null;
}

const ROLE_TEXT = {
  admin: 'Every website and setting, except the team and sign-in security.',
  viewer: 'Read-only dashboards of the websites you choose, and Ask AI. No settings, keys or payment connections.',
};

function SitePicker({ sites, value, onChange }: { sites: Site[]; value: string[] | null; onChange: (v: string[] | null) => void }) {
  return (
    <div className="mt-2 space-y-1.5 text-sm">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value === null} onChange={(e) => onChange(e.target.checked ? null : [])} />
        All websites, including ones added later
      </label>
      {value !== null &&
        sites.map((s) => (
          <label key={s.id} className="flex items-center gap-2 pl-5">
            <input
              type="checkbox"
              checked={value.includes(s.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))}
            />
            {s.name} <span className="text-stone-400">{s.domain}</span>
          </label>
        ))}
    </div>
  );
}

/** Settings → Team (owner only): invite people as admins or viewers, change roles, remove them. */
export function TeamPanel({ toast }: { toast: Toast }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [siteIds, setSiteIds] = useState<string[] | null>([]);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ email: string; url: string; emailed: boolean } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const load = () => api<Member[]>('/api/team').then(setMembers).catch((e) => toast((e as Error).message, true));
  useEffect(() => {
    load();
    api<Site[]>('/api/sites').then(setSites).catch(() => {});
  }, []);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ link: string; emailed: boolean; user: Member }>('/api/team', { method: 'POST', json: { email, role, site_ids: role === 'viewer' ? siteIds : null } });
      setLink({ email: r.user.email, url: r.link, emailed: r.emailed });
      setEmail('');
      load();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  async function update(m: Member, patch: Partial<Pick<Member, 'role' | 'site_ids'>>) {
    try {
      await api(`/api/team/${m.id}`, { method: 'PATCH', json: patch });
      toast('Saved');
      load();
    } catch (err) {
      toast((err as Error).message, true);
    }
  }

  async function remove(m: Member) {
    if (!window.confirm(`Remove ${m.email}? They are signed out at once.`)) return;
    try {
      await api(`/api/team/${m.id}`, { method: 'DELETE' });
      toast('Removed');
      load();
    } catch (err) {
      toast((err as Error).message, true);
    }
  }

  async function resend(m: Member) {
    try {
      const r = await api<{ link: string; emailed: boolean }>(`/api/team/${m.id}/invite`, { method: 'POST' });
      setLink({ email: m.email, url: r.link, emailed: r.emailed });
      load();
    } catch (err) {
      toast((err as Error).message, true);
    }
  }

  const siteNames = (ids: string[] | null) =>
    ids === null ? 'All websites' : ids.map((id) => sites.find((s) => s.id === id)?.name).filter(Boolean).join(', ') || 'No websites';

  return (
    <section>
      <h3 className="text-[17px] font-semibold tracking-tight">Team</h3>
      <p className="mt-1 text-sm leading-relaxed text-stone-500">
        People who can sign in besides you. Each one sets their own password from an invite link that works for 7 days. You stay the owner: only you
        manage the team and sign-in security.
      </p>

      <form onSubmit={invite} className="mt-5 rounded-lg border border-stone-200 bg-surface p-4">
        <label className="label" htmlFor="team-email">
          Email
        </label>
        <input id="team-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" required />
        <p className="label mt-4">Role</p>
        <div className="space-y-2 text-sm">
          {(['viewer', 'admin'] as const).map((r) => (
            <label key={r} className="flex cursor-pointer items-start gap-2">
              <input type="radio" className="mt-1" checked={role === r} onChange={() => setRole(r)} />
              <span>
                <span className="font-medium capitalize">{r}</span>
                <span className="block text-[13px] text-stone-500">{ROLE_TEXT[r]}</span>
              </span>
            </label>
          ))}
        </div>
        {role === 'viewer' && (
          <>
            <p className="label mt-4">Websites they can see</p>
            <SitePicker sites={sites} value={siteIds} onChange={setSiteIds} />
          </>
        )}
        <button className="btn-dark mt-5" disabled={busy || !email || (role === 'viewer' && siteIds !== null && !siteIds.length)}>
          {busy ? 'Inviting…' : 'Invite'}
        </button>
      </form>

      {link && (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm">
          <p className="text-emerald-900">
            {link.emailed ? `Invite emailed to ${link.email}. You can also send them this link:` : `Send ${link.email} this link (email isn't set up, so nothing was sent):`}
          </p>
          <div className="mt-2">
            <CopyField value={link.url} />
          </div>
          <p className="hint">It works once, for 7 days. Anyone with the link can join as {link.email}, so send it privately.</p>
        </div>
      )}

      <ul className="mt-6 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-surface">
        <li className="px-4 py-3 text-sm">
          <p className="font-medium">You</p>
          <p className="text-[13px] text-stone-500">Owner · every website and setting</p>
        </li>
        {members?.map((m) => (
          <li key={m.id} className="px-4 py-3 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {m.name ? `${m.name} · ` : ''}
                  {m.email}
                </p>
                <p className="text-[13px] text-stone-500">
                  <span className="capitalize">{m.role}</span>
                  {m.role === 'viewer' && ` · ${siteNames(m.site_ids)}`}
                  {' · '}
                  {m.status === 'active'
                    ? m.last_login_at
                      ? `signed in ${fmtAgo(Date.now() - m.last_login_at)} ago`
                      : 'joined'
                    : m.status === 'invited'
                      ? 'invite sent'
                      : 'invite expired'}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                {m.status !== 'active' && (
                  <button className="btn-ghost text-xs" onClick={() => resend(m)}>
                    New link
                  </button>
                )}
                <button className="btn-ghost text-xs" onClick={() => setEditing(editing === m.id ? null : m.id)}>
                  Edit
                </button>
                <button className="btn-ghost text-xs text-red-600" onClick={() => remove(m)}>
                  Remove
                </button>
              </div>
            </div>
            {editing === m.id && <EditMember member={m} sites={sites} onSave={(patch) => update(m, patch).then(() => setEditing(null))} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function EditMember({ member, sites, onSave }: { member: Member; sites: Site[]; onSave: (p: Partial<Pick<Member, 'role' | 'site_ids'>>) => void }) {
  const [role, setRole] = useState(member.role);
  const [ids, setIds] = useState<string[] | null>(member.site_ids);
  return (
    <div className="mt-3 rounded-md bg-stone-50 p-3">
      <select className="input w-auto" value={role} onChange={(e) => setRole(e.target.value as Member['role'])}>
        <option value="viewer">Viewer</option>
        <option value="admin">Admin</option>
      </select>
      {role === 'viewer' && <SitePicker sites={sites} value={ids} onChange={setIds} />}
      <button className="btn-dark mt-3" disabled={role === 'viewer' && ids !== null && !ids.length} onClick={() => onSave({ role, site_ids: role === 'viewer' ? ids : null })}>
        Save
      </button>
    </div>
  );
}

/** Settings → Your password (team members). The owner's password lives in the server settings. */
export function AccountPanel({ email, toast }: { email: string; toast: Toast }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/auth/password', { method: 'POST', json: { current, next } });
      toast('Password changed. Your other devices are signed out.');
      setCurrent('');
      setNext('');
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h3 className="text-[17px] font-semibold tracking-tight">Your password</h3>
      <p className="mt-1 text-sm text-stone-500">Signed in as {email}. Changing your password signs out your other devices.</p>
      <form onSubmit={submit} className="mt-4 max-w-sm space-y-3">
        <input type="email" value={email} autoComplete="username" readOnly hidden />
        <div>
          <label className="label" htmlFor="pw-current">
            Current password
          </label>
          <input id="pw-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="pw-next">
            New password
          </label>
          <input id="pw-next" className="input" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
          <p className="hint">At least 10 characters.</p>
        </div>
        <button className="btn-dark" disabled={busy}>
          {busy ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </section>
  );
}
