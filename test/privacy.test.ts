import { describe, expect, it } from 'vitest';
import { detectSource, parseCsv, spread } from '../src/server/imports';
import { isMasked, maskEmail, maskPhone, protectContact } from '../src/server/privacy';
import { normalizePhone } from '../src/server/payments';

describe('imports: CSV', () => {
  it('reads quoted fields, CRLF, a BOM, and skips GA4 comment lines', () => {
    const text = '﻿# ----\n# Property: Gen-Z\n\nDate,Session source,Sessions\r\n20250101,"google, inc",12\r\n20250101,"say ""hi""",3\r\n';
    expect(parseCsv(text)).toEqual([
      { date: '20250101', 'session source': 'google, inc', sessions: '12' },
      { date: '20250101', 'session source': 'say "hi"', sessions: '3' },
    ]);
  });

  it('tells Plausible exports from GA4 explorations', () => {
    expect(detectSource([{ name: 'imported_visitors_20240101_20241231.csv', text: 'date,visitors\n2024-01-01,3' }])).toBe('plausible');
    expect(detectSource([{ name: 'data-export.csv', text: '# x\nDate,Sessions\n20240101,5' }])).toBe('ga4');
    expect(detectSource([{ name: 'other.csv', text: 'a,b\n1,2' }])).toBeNull();
  });
});

describe('imports: spreading daily totals over visits', () => {
  const r = () => 0.42;
  it('keeps each value’s share exactly when the counts add up', () => {
    const out = spread([{ v: 'Google', n: 6 }, { v: 'X', n: 3 }, { v: 'Direct', n: 1 }], 10, r);
    expect(out).toHaveLength(10);
    expect(out.filter((x) => x === 'Google')).toHaveLength(6);
    expect(out.filter((x) => x === 'X')).toHaveLength(3);
  });

  it('scales down when the counts exceed the visits, and fills gaps with null', () => {
    const down = spread([{ v: 'a', n: 30 }, { v: 'b', n: 10 }], 4, r);
    expect(down.filter((x) => x === 'a')).toHaveLength(3);
    expect(down.filter((x) => x === 'b')).toHaveLength(1);
    const up = spread([{ v: 'a', n: 2 }], 5, r);
    expect(up.filter((x) => x === null)).toHaveLength(3);
  });
});

describe('privacy: masking', () => {
  it('masks emails and phones for display', () => {
    expect(maskEmail('priya.sharma@gmail.com')).toBe('p***@g***.com');
    expect(maskPhone('9876543210')).toBe('••••••3210');
  });

  it('stores contacts masked with a stable hash only when the site asks, and leaves masked values alone', async () => {
    const state = new Map<string, string>();
    const db: any = {
      prepare: (sql: string) => ({
        first: async () => (/auth_state/.test(sql) ? { value: state.get('pii_key') } : null),
        bind: (...a: unknown[]) => ({
          run: async () => {
            if (!state.has('pii_key')) state.set('pii_key', String(a[0]));
          },
          first: async () => (/auth_state/.test(sql) ? { value: state.get('pii_key') } : null),
        }),
      }),
    };
    expect(await protectContact(db, { mask_pii: false }, 'a@b.in', '9876543210')).toEqual({ email: 'a@b.in', phone: '9876543210' });
    const one = await protectContact(db, { mask_pii: true }, 'priya@gmail.com', '9876543210');
    const two = await protectContact(db, { mask_pii: true }, 'priya@gmail.com', '9876543210');
    const other = await protectContact(db, { mask_pii: true }, 'pooja@gmail.com', null);
    expect(one.email).toMatch(/^p\*\*\*@g\*\*\*\.com ·[0-9a-f]{10}$/);
    expect(one.phone).toMatch(/^••••••3210 ·[0-9a-f]{10}$/);
    expect(two).toEqual(one);
    expect(other.email).not.toBe(one.email);
    expect(other.phone).toBeNull();
    expect(isMasked(one.email)).toBe(true);
    expect(await protectContact(db, { mask_pii: true }, one.email, one.phone)).toEqual(one);
    expect(normalizePhone(one.phone)).toBe(one.phone);
  });
});
