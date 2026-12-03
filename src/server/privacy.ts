// Phase G privacy options: cookieless visitor ids, masked buyer emails and phones, and per-site data retention.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Db } from './db';
import type { Site } from './env';

const DAY = 86_400_000;
const SESSION_MS = 30 * 60_000;
/** Yesterday's salt lives this long into the new day, so visits that cross midnight stay one visit. */
const SALT_GRACE_MS = 35 * 60_000;

// ---------- cookieless mode

const utcDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);
const salts = new Map<string, string>();

async function saltFor(db: Db, day: string, create: boolean): Promise<string | null> {
  const hit = salts.get(day);
  if (hit) return hit;
  if (create) {
    await db.prepare('INSERT INTO daily_salts (day, salt) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(day, randomBytes(32).toString('hex')).run();
  }
  const row = await db.prepare('SELECT salt FROM daily_salts WHERE day = ?').bind(day).first<{ salt: string }>();
  if (row) salts.set(day, row.salt);
  return row?.salt ?? null;
}

const idHash = (...parts: string[]) => createHash('sha256').update(parts.join('\n')).digest('base64url').slice(0, 32);

/**
 * Visitor and session ids for a site in cookieless mode: a hash of today's salt, the site, IP address and browser.
 * The same person gets a new id each day, and nothing is stored in their browser. A visit continues while the
 * same id was active in the last 30 minutes (including just across midnight).
 */
export async function cookielessIds(db: Db, site: Site, ip: string, ua: string, now = Date.now()) {
  const today = await saltFor(db, utcDay(now), true);
  const vid = 'c' + idHash(today!, site.id, ip, ua).slice(1);
  let previous = vid;
  if (now % DAY < SALT_GRACE_MS) {
    const yesterday = await saltFor(db, utcDay(now - DAY), false);
    if (yesterday) previous = 'c' + idHash(yesterday, site.id, ip, ua).slice(1);
  }
  const active = await db
    .prepare('SELECT id, visitor_id FROM sessions WHERE site_id = ? AND visitor_id IN (?, ?) AND last_seen_at > ? ORDER BY last_seen_at DESC LIMIT 1')
    .bind(site.id, vid, previous, now - SESSION_MS)
    .first<{ id: string; visitor_id: string }>();
  if (active) return { vid: active.visitor_id, sid: active.id };
  return { vid, sid: 's' + idHash(vid, String(now)).slice(1) };
}

/** Delete salts once their day (plus the grace period) is over: past ids can then never be recomputed. */
export async function rotateSalts(db: Db, now = Date.now()) {
  const keepFrom = utcDay(now - SALT_GRACE_MS);
  for (const day of salts.keys()) if (day < keepFrom) salts.delete(day);
  await db.prepare('DELETE FROM daily_salts WHERE day < ?').bind(keepFrom).run();
}

// ---------- masked emails and phones

let key: Buffer | null = null;

/** A random key kept in the database (never in the repo), so masked values match across restarts. */
async function piiKey(db: Db): Promise<Buffer> {
  if (key) return key;
  await db
    .prepare("INSERT INTO auth_state (key, value) VALUES ('pii_key', ?) ON CONFLICT DO NOTHING")
    .bind(randomBytes(32).toString('hex'))
    .run();
  const row = await db.prepare("SELECT value FROM auth_state WHERE key = 'pii_key'").first<{ value: string }>();
  key = Buffer.from(row!.value, 'hex');
  return key;
}

/** Masked values end in " ·<keyed hash>"; the hash keeps them unique, so payments still match on them. */
const MARK = ' ·';
export const isMasked = (v: string | null | undefined) => !!v && v.includes(MARK);

export function maskEmail(email: string): string {
  const [user, host = ''] = email.split('@');
  const dot = host.lastIndexOf('.');
  const [name, tld] = dot > 0 ? [host.slice(0, dot), host.slice(dot)] : [host, ''];
  return `${user.slice(0, 1)}***@${name.slice(0, 1)}***${tld}`;
}

export function maskPhone(phone: string): string {
  return '•'.repeat(Math.max(0, phone.length - 4)) + phone.slice(-4);
}

/**
 * The email and phone as this site stores them: unchanged, or masked when the site has "Mask buyer emails and
 * phones" on. Expects a normalized phone (digits). Already-masked values pass through.
 */
export async function protectContact(db: Db, site: Pick<Site, 'mask_pii'>, email: string | null | undefined, phone: string | null | undefined) {
  const e = email ?? null;
  const p = phone ?? null;
  if (!site.mask_pii) return { email: e, phone: p };
  const k = await piiKey(db);
  const tag = (kind: string, v: string) => MARK + createHmac('sha256', k).update(kind + ':' + v).digest('hex').slice(0, 10);
  return {
    email: e && !isMasked(e) ? maskEmail(e) + tag('e', e.toLowerCase()) : e,
    phone: p && !isMasked(p) ? maskPhone(p) + tag('p', p) : p,
  };
}

/** Turning masking on also masks what's already stored for the site. */
export async function maskStoredContacts(db: Db, site: Site) {
  const s = { mask_pii: true };
  let changed = 0;
  for (const table of ['visitors', 'payments']) {
    const rows = await db
      .prepare(`SELECT id, email, phone FROM ${table} WHERE site_id = ? AND (email IS NOT NULL OR phone IS NOT NULL)`)
      .bind(site.id)
      .all<{ id: string; email: string | null; phone: string | null }>();
    const stmts = [];
    for (const r of rows.results) {
      if ((!r.email || isMasked(r.email)) && (!r.phone || isMasked(r.phone))) continue;
      const m = await protectContact(db, s, r.email, r.phone);
      stmts.push(db.prepare(`UPDATE ${table} SET email = ?, phone = ? WHERE site_id = ? AND id = ?`).bind(m.email, m.phone, site.id, r.id));
    }
    for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500));
    changed += stmts.length;
  }
  return changed;
}

// ---------- data retention

/**
 * Delete visits, events, web vitals and errors older than each site's retention setting. Payments are kept: they
 * are financial records (their link to a deleted visit simply stops resolving).
 */
export async function applyRetention(db: Db, now = Date.now()) {
  const sites = await db
    .prepare('SELECT id, retention_months FROM sites WHERE retention_months IS NOT NULL AND retention_months > 0')
    .all<{ id: string; retention_months: number }>();
  for (const s of sites.results) {
    const cutoff = now - s.retention_months * 30.44 * DAY;
    await db.batch([
      db.prepare('DELETE FROM events WHERE site_id = ? AND ts < ?').bind(s.id, cutoff),
      db.prepare('DELETE FROM sessions WHERE site_id = ? AND last_seen_at < ?').bind(s.id, cutoff),
      db.prepare('DELETE FROM vitals WHERE site_id = ? AND ts < ?').bind(s.id, cutoff),
      db.prepare('DELETE FROM errors WHERE site_id = ? AND ts < ?').bind(s.id, cutoff),
      // Visitors with no visits left and no payments: nothing refers to them any more.
      db
        .prepare(
          `DELETE FROM visitors v WHERE v.site_id = ? AND v.first_seen < ?
             AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.site_id = v.site_id AND s.visitor_id = v.id)
             AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.site_id = v.site_id AND p.visitor_id = v.id)`,
        )
        .bind(s.id, cutoff),
    ]);
  }
}
