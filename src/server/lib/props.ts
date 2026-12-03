/**
 * Event properties: at most 40, keys up to 60 characters, values strings (up to 500), numbers or booleans.
 * Anything else is dropped, so what's stored is always valid, small JSON.
 */
export function cleanProps(p: unknown): string | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const out: Record<string, string | number | boolean> = {};
  let n = 0;
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (n >= 40) break;
    const key = k.trim().slice(0, 60);
    if (!key) continue;
    if (typeof v === 'string') out[key] = v.slice(0, 500);
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
    else continue;
    n++;
  }
  return n ? JSON.stringify(out) : null;
}
