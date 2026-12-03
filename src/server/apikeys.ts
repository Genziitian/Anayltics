/** Read-only API keys for /api/v1 and the MCP server. Only a SHA-256 of each key is stored. */
import { createHash, randomBytes } from 'node:crypto';
import type { Context, Next } from 'hono';
import { db as defaultDb, type Db } from './db';
import type { Site } from './env';
import { randomId } from './lib/crypto';

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  site_id: string | null;
  created_at: number;
  last_used_at: number | null;
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');

export async function createKey(db: Db, name: string, siteId: string | null) {
  const key = 'gi_' + randomBytes(24).toString('base64url');
  const k: ApiKey = { id: randomId(8), name: name.trim().slice(0, 60) || 'API key', prefix: key.slice(0, 9), site_id: siteId, created_at: Date.now(), last_used_at: null };
  await db
    .prepare('INSERT INTO api_keys (id, name, prefix, key_hash, site_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(k.id, k.name, k.prefix, hash(key), siteId, k.created_at)
    .run();
  return { ...k, key };
}

export async function listKeys(db: Db) {
  return (await db.prepare('SELECT id, name, prefix, site_id, created_at, last_used_at FROM api_keys ORDER BY created_at').all<ApiKey>()).results;
}

export async function deleteKey(db: Db, id: string) {
  await db.prepare('DELETE FROM api_keys WHERE id = ?').bind(id).run();
}

// A simple per-key limit: 300 requests a minute.
const hits = new Map<string, { n: number; reset: number }>();
function limited(id: string) {
  const now = Date.now();
  const h = hits.get(id);
  if (!h || h.reset < now) {
    hits.set(id, { n: 1, reset: now + 60_000 });
    return false;
  }
  return ++h.n > 300;
}

export type KeyEnv = { Variables: { apiKey: ApiKey; sites: Site[] } };

/** Bearer-key auth. Sets the key and the sites it can read. */
export function requireKey(db: Db = defaultDb) {
  return async (c: Context<KeyEnv>, next: Next) => {
    const raw = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim() || c.req.header('x-api-key')?.trim();
    if (!raw) return c.json({ error: 'Send an API key: Authorization: Bearer gi_… (create one in Settings → API & AI)' }, 401);
    const key = await db.prepare('SELECT id, name, prefix, site_id, created_at, last_used_at FROM api_keys WHERE key_hash = ?').bind(hash(raw)).first<ApiKey>();
    if (!key) return c.json({ error: 'Unknown or deleted API key' }, 401);
    if (limited(key.id)) return c.json({ error: 'Too many requests: 300 a minute per key' }, 429);
    if (!key.last_used_at || Date.now() - key.last_used_at > 60_000) {
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(Date.now(), key.id).run().catch(() => {});
    }
    const sites = key.site_id
      ? (await db.prepare('SELECT * FROM sites WHERE id = ?').bind(key.site_id).all<Site>()).results
      : (await db.prepare('SELECT * FROM sites ORDER BY created_at').all<Site>()).results;
    c.set('apiKey', key);
    c.set('sites', sites);
    await next();
  };
}

/** A site the key may read, by id or domain. */
export function siteFor(sites: Site[], ref: unknown): Site | null {
  const r = String(ref ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  if (!r && sites.length === 1) return sites[0];
  return sites.find((s) => s.id.toLowerCase() === r || s.domain === r) ?? null;
}
