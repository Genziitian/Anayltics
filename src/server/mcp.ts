/**
 * MCP server (Streamable HTTP, stateless): POST /api/mcp with an API key. Lets Claude, Cursor, ChatGPT and other
 * AI tools read a site's analytics with the same read-only tools as the API and Ask AI.
 */
import type { Context } from 'hono';
import type { KeyEnv } from './apikeys';
import { siteFor } from './apikeys';
import { db } from './db';
import { TOOLS, toolByName, withSiteArg } from './tools';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: any };

const result = (id: Rpc['id'], r: unknown) => ({ jsonrpc: '2.0', id, result: r });
const error = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handle(c: Context<KeyEnv>, msg: Rpc) {
  const sites = c.get('sites');
  const ids = sites.map((s) => s.domain);
  switch (msg.method) {
    case 'initialize':
      return result(msg.id, {
        protocolVersion: PROTOCOLS.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'gi-tracker', title: 'GI Tracker', version: '1.0.0' },
        instructions: `Read-only web analytics and revenue for: ${ids.join(', ')}. Money is in each site's currency, major units. Start with get_stats, then get_breakdown to explain changes.`,
      });
    case 'ping':
      return result(msg.id, {});
    case 'tools/list':
      return result(msg.id, {
        tools: [
          {
            name: 'list_sites',
            description: 'The websites this key can read, with their currency and timezone.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
          },
          ...TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: withSiteArg(t, ids), annotations: { readOnlyHint: true } })),
        ],
      });
    case 'tools/call': {
      const name = msg.params?.name;
      const args = (msg.params?.arguments ?? {}) as Record<string, any>;
      const text = (v: unknown, isError = false) => result(msg.id, { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], isError });
      if (name === 'list_sites') return text(sites.map((s) => ({ site: s.domain, id: s.id, name: s.name, currency: s.currency, timezone: s.timezone })));
      const tool = toolByName.get(name);
      if (!tool) return error(msg.id, -32602, `Unknown tool: ${name}`);
      const site = siteFor(sites, args.site);
      if (!site) return text(`Unknown site "${args.site ?? ''}". Use one of: ${ids.join(', ')}`, true);
      const { site: _s, ...input } = args;
      try {
        return text(await tool.run(db, site, input));
      } catch (e) {
        return text(`Error: ${(e as Error).message}`, true);
      }
    }
    default:
      if (msg.method?.startsWith('notifications/')) return null;
      return error(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export async function handleMcp(c: Context<KeyEnv>) {
  let body: Rpc | Rpc[];
  try {
    body = await c.req.json();
  } catch {
    return c.json(error(null, -32700, 'Parse error'), 400);
  }
  const msgs = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(msgs.map((m) => handle(c, m)))).filter((r) => r !== null);
  // Only notifications: nothing to answer.
  if (!out.length) return c.body(null, 202);
  return c.json(Array.isArray(body) ? out : out[0]);
}
