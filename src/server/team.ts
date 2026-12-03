// Phase H: team members. The owner (ADMIN_EMAIL) invites people as admins (every site and setting) or viewers
// (read-only dashboards of chosen sites). Each sets a password from their invite link.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db';
import type { Principal, Role } from './env';
import { escapeHtml, sendEmail, emailConfigured } from './lib/email';
import { randomId } from './lib/crypto';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const INVITE_DAYS = 7;
export const MIN_PASSWORD = 10;

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: 'admin' | 'viewer';
  site_ids: string | null;
  password_hash: string | null;
  invite_hash: string | null;
  invite_expires: number | null;
  invited_at: number;
  last_login_at: number | null;
}

export class TeamError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

// ---------- passwords

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pw, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

/** A stored hash for an unknown email, so a wrong email takes as long to check as a wrong password. */
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function verifyPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const [kind, salt, hash] = (stored || DUMMY_HASH).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64url'), want.length, SCRYPT);
  return !!stored && got.length === want.length && timingSafeEqual(got, want);
}

/** Part of a member's session: changing their password (or removing them) signs out their devices. */
export const passwordTag = (u: Pick<UserRow, 'password_hash'>) => createHash('sha256').update(u.password_hash ?? '').digest('hex').slice(0, 16);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// ---------- who may see what

export function roleOf(p: Principal): Role {
  return p.kind === 'owner' ? 'owner' : p.user.role;
}

/** Sites this person may open: null means every site. */
export function siteScope(p: Principal): Set<string> | null {
  if (p.kind === 'owner' || p.user.role === 'admin' || !p.user.site_ids) return null;
  return new Set(p.user.site_ids.split(',').filter(Boolean));
}

export const canSeeSite = (p: Principal, siteId: string) => siteScope(p)?.has(siteId) ?? true;

// ---------- members

export const publicUser = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  site_ids: u.site_ids ? u.site_ids.split(',') : null,
  status: u.password_hash ? 'active' : u.invite_expires && u.invite_expires > Date.now() ? 'invited' : 'expired',
  invited_at: Number(u.invited_at),
  last_login_at: u.last_login_at == null ? null : Number(u.last_login_at),
});

export async function userByEmail(db: Db, email: string) {
  return db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
}
export async function userById(db: Db, id: string) {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
}

export async function listUsers(db: Db) {
  const r = await db.prepare('SELECT * FROM users ORDER BY invited_at').all<UserRow>();
  return r.results.map(publicUser);
}

interface MemberInput {
  email?: unknown;
  name?: unknown;
  role?: unknown;
  site_ids?: unknown;
}

async function cleanSites(db: Db, role: string, raw: unknown): Promise<string | null> {
  if (role !== 'viewer' || raw == null) return null;
  if (!Array.isArray(raw)) throw new TeamError('Choose the websites this person can see.');
  const ids = raw.filter((x): x is string => typeof x === 'string');
  if (!ids.length) throw new TeamError('Choose at least one website, or "All websites".');
  const known = await db.prepare('SELECT id FROM sites').all<{ id: string }>();
  const all = new Set(known.results.map((r) => r.id));
  const kept = [...new Set(ids)].filter((id) => all.has(id));
  if (!kept.length) throw new TeamError('Those websites no longer exist.');
  return kept.join(',');
}

const cleanRole = (r: unknown) => {
  if (r !== 'admin' && r !== 'viewer') throw new TeamError('The role must be admin or viewer.');
  return r;
};

/** A new invite token; only its hash is stored. */
function newInvite() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token), expires: Date.now() + INVITE_DAYS * 86_400_000 };
}

async function emailInvite(to: string, link: string, role: string, inviter: string) {
  if (!emailConfigured()) return false;
  const what = role === 'admin' ? 'manage websites' : 'view website stats';
  const signIn = new URL(link).origin + '/admin-login';
  const r = await sendEmail({
    to,
    subject: 'You’re invited to GI Tracker',
    text: `${inviter} invited you to ${what} in GI Tracker.\n\nSet your password here (the link works for ${INVITE_DAYS} days):\n${link}\n\nAfter that, sign in at ${signIn}\n`,
    html: `<p>${escapeHtml(inviter)} invited you to ${what} in GI Tracker.</p><p><a href="${escapeHtml(link)}">Set your password</a> (the link works for ${INVITE_DAYS} days).</p><p>After that, sign in at <a href="${escapeHtml(signIn)}">${escapeHtml(signIn)}</a>.</p><p style="color:#888;font-size:12px">${escapeHtml(link)}</p>`,
  });
  return r.ok;
}

export async function inviteUser(db: Db, b: MemberInput, origin: string, ownerEmail: string) {
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase().slice(0, 320) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new TeamError('Enter a valid email address.');
  if (email === ownerEmail) throw new TeamError('That’s the owner’s own email.', 409);
  if (await userByEmail(db, email)) throw new TeamError('This person is already on the team.', 409);
  const role = cleanRole(b.role);
  const sites = await cleanSites(db, role, b.site_ids);
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 100) : null;
  const inv = newInvite();
  const id = randomId(10);
  await db
    .prepare('INSERT INTO users (id, email, name, role, site_ids, invite_hash, invite_expires, invited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, email, name, role, sites, inv.hash, inv.expires, Date.now())
    .run();
  const link = `${origin}/invite#${inv.token}`;
  const emailed = await emailInvite(email, link, role, ownerEmail);
  return { user: publicUser((await userById(db, id))!), link, emailed };
}

/** A fresh link for someone who hasn't joined yet (or lost the email). The old link stops working. */
export async function reinvite(db: Db, id: string, origin: string, ownerEmail: string) {
  const u = await userById(db, id);
  if (!u) throw new TeamError('Not found.', 404);
  if (u.password_hash) throw new TeamError('This person has already joined.', 409);
  const inv = newInvite();
  await db.prepare('UPDATE users SET invite_hash = ?, invite_expires = ? WHERE id = ?').bind(inv.hash, inv.expires, id).run();
  const link = `${origin}/invite#${inv.token}`;
  return { link, emailed: await emailInvite(u.email, link, u.role, ownerEmail) };
}

export async function updateUser(db: Db, id: string, b: MemberInput) {
  const u = await userById(db, id);
  if (!u) throw new TeamError('Not found.', 404);
  const role = b.role === undefined ? u.role : cleanRole(b.role);
  const sites = b.site_ids === undefined && role === u.role ? u.site_ids : await cleanSites(db, role, b.site_ids ?? null);
  await db.prepare('UPDATE users SET role = ?, site_ids = ? WHERE id = ?').bind(role, sites, id).run();
  return publicUser((await userById(db, id))!);
}

export async function removeUser(db: Db, id: string) {
  const r = await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
  if (!r.changes) throw new TeamError('Not found.', 404);
}

/** When a site is deleted, it leaves every viewer's list (a viewer left with none can see nothing). */
export async function forgetSiteForUsers(db: Db, siteId: string) {
  const rows = await db.prepare("SELECT id, site_ids FROM users WHERE site_ids IS NOT NULL AND ',' || site_ids || ',' LIKE ?").bind(`%,${siteId},%`).all<{ id: string; site_ids: string }>();
  for (const r of rows.results) {
    const left = r.site_ids.split(',').filter((s) => s !== siteId);
    await db.prepare('UPDATE users SET site_ids = ? WHERE id = ?').bind(left.join(',') || '-', r.id).run();
  }
}

// ---------- accepting an invite

async function byInvite(db: Db, token: unknown) {
  if (typeof token !== 'string' || token.length < 20) return null;
  const u = await db.prepare('SELECT * FROM users WHERE invite_hash = ?').bind(sha256(token)).first<UserRow>();
  return u && !u.password_hash && Number(u.invite_expires) > Date.now() ? u : null;
}

export async function inviteInfo(db: Db, token: unknown) {
  const u = await byInvite(db, token);
  if (!u) throw new TeamError('This invite link has expired or was already used. Ask for a new one.', 404);
  return { email: u.email, name: u.name, role: u.role };
}

export async function acceptInvite(db: Db, token: unknown, b: { name?: unknown; password?: unknown }) {
  const u = await byInvite(db, token);
  if (!u) throw new TeamError('This invite link has expired or was already used. Ask for a new one.', 404);
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < MIN_PASSWORD || password.length > 200) throw new TeamError(`Choose a password of at least ${MIN_PASSWORD} characters.`);
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 100) : u.name;
  const hash = await hashPassword(password);
  const r = await db
    .prepare('UPDATE users SET password_hash = ?, name = ?, invite_hash = NULL, invite_expires = NULL, last_login_at = ? WHERE id = ? AND password_hash IS NULL')
    .bind(hash, name, Date.now(), u.id)
    .run();
  if (!r.changes) throw new TeamError('This invite link was already used.', 409);
  return (await userById(db, u.id))!;
}

export async function changePassword(db: Db, u: UserRow, current: unknown, next: unknown) {
  if (typeof current !== 'string' || !(await verifyPassword(current, u.password_hash))) throw new TeamError('Your current password is wrong.');
  if (typeof next !== 'string' || next.length < MIN_PASSWORD || next.length > 200) throw new TeamError(`Choose a password of at least ${MIN_PASSWORD} characters.`);
  await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(next), u.id).run();
  return (await userById(db, u.id))!;
}
