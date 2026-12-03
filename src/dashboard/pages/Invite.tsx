import { useEffect, useState } from 'react';
import { ADMIN_LOGIN, navigate } from '../App';
import { Mark } from '../components/Logo';
import { ThemeToggle } from '../components/ThemeToggle';
import { api } from '../lib/api';
import { BRAND } from '../lib/brand';

/** /invite#<token>: a person the owner invited sets their name and password, and is signed in. */
export function Invite({ onJoined }: { onJoined: () => void }) {
  const token = window.location.hash.slice(1);
  const [info, setInfo] = useState<{ email: string; name: string | null; role: string } | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ email: string; name: string | null; role: string }>('/api/invite/info', { method: 'POST', json: { token } })
      .then((i) => {
        setInfo(i);
        setName(i.name ?? '');
      })
      .catch((e) => setError((e as Error).message));
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/invite/accept', { method: 'POST', json: { token, name, password } });
      // The token is spent: keep it out of the history.
      navigate('/', { replace: true });
      onJoined();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col px-4">
      <div className="flex h-16 items-center justify-end">
        <ThemeToggle />
      </div>
      <div className="flex flex-1 items-start justify-center pt-[12vh]">
        <form onSubmit={submit} className="w-full max-w-[340px]">
          <span className="text-ink">
            <Mark size={36} />
          </span>
          <h1 className="mt-5 text-2xl font-semibold tracking-tight">Join {BRAND}</h1>
          {!info && !error && <p className="mt-1 text-sm text-stone-500">Checking your invite…</p>}
          {info && (
            <p className="mt-1 text-sm text-stone-500">
              You're invited as {info.role === 'admin' ? 'an admin' : 'a viewer'}. Choose a password for <b className="text-ink">{info.email}</b>.
            </p>
          )}
          {info && (
            <>
              <input type="email" value={info.email} autoComplete="username" readOnly hidden />
              <label className="label mt-7" htmlFor="name">
                Your name
              </label>
              <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="name" disabled={busy} />
              <label className="label mt-4" htmlFor="pw">
                Password
              </label>
              <input
                id="pw"
                type="password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={10}
                maxLength={200}
                autoComplete="new-password"
                autoFocus
                required
                disabled={busy}
              />
              <p className="hint">
                At least 10 characters. Next time, sign in at {window.location.origin}
                {ADMIN_LOGIN}.
              </p>
              <button className="btn-dark mt-6 w-full justify-center" disabled={busy || password.length < 10}>
                {busy ? 'Joining…' : 'Join and sign in'}
              </button>
            </>
          )}
          {error && (
            <p role="alert" className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
