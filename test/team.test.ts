import { describe, expect, it } from 'vitest';
import { canSeeSite, hashPassword, passwordTag, roleOf, siteScope, verifyPassword } from '../src/server/team';
import type { Principal } from '../src/server/env';

const member = (role: 'admin' | 'viewer', site_ids: string | null): Principal => ({
  kind: 'user',
  user: { id: 'u1', email: 'a@b.in', name: null, role, site_ids, password_hash: 'x' },
});

describe('team: passwords', () => {
  it('hashes with a fresh salt and verifies only the right password', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).toMatch(/^scrypt\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterY', a)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
    expect(passwordTag({ password_hash: a })).not.toBe(passwordTag({ password_hash: b }));
  });
});

describe('team: who sees which sites', () => {
  it('gives the owner and admins every site, and viewers only theirs', () => {
    expect(roleOf({ kind: 'owner' })).toBe('owner');
    expect(siteScope({ kind: 'owner' })).toBeNull();
    expect(siteScope(member('admin', 'a,b'))).toBeNull();
    expect(siteScope(member('viewer', null))).toBeNull();
    const v = member('viewer', 'site1,site2');
    expect(canSeeSite(v, 'site1')).toBe(true);
    expect(canSeeSite(v, 'site3')).toBe(false);
    expect(canSeeSite(member('viewer', '-'), 'site1')).toBe(false);
  });
});
