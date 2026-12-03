/**
 * Ask AI: questions about a site in plain words ("which campaign brought the most revenue last month?"),
 * answered by Claude using the same read-only tools as the API and MCP server (tools.ts).
 *
 * Each conversation is stored exactly as the model saw it, thinking and tool calls included, and sent back
 * unchanged with the next question: the model checks that earlier turns weren't edited, and an unchanged prefix
 * also keeps the prompt cache warm.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta';
import { db as defaultDb, type Db } from './db';
import { config, type Site } from './env';
import { randomId } from './lib/crypto';
import { TOOLS } from './tools';

const SYSTEM = `You are the analyst inside GI Tracker, a web analytics tool that links website visits to Razorpay, Dodo Payments and other payments. You answer the site owner's questions about their website using the tools, which read the site's real data.

How to work:
- Always get numbers from the tools; never guess or invent figures. If the data can't answer the question, say what is missing.
- Pick the period the question implies ("last month" → custom range for that calendar month; "this week" → 7d). Say which dates you used.
- Money from the tools is already in the site currency in major units (e.g. rupees). Format it with the currency symbol.
- Compare with the previous period when it helps, and point out what stands out: the biggest source of revenue, a page with high bounce, a campaign that brings visitors but no sales.
- Be brief: lead with the answer in one or two sentences, then a short list or a small markdown table if useful. No preamble.
- Payments marked unverified came from the page, not from the payment provider.
- Visitors are counted once per period; "customers" are first-time payers credited to a visit.`;

export function aiConfigured() {
  return !!config.anthropicKey;
}

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic({ apiKey: config.anthropicKey, baseURL: config.anthropicBaseUrl, maxRetries: 2, timeout: 120_000 }));

/** The site's tools as runnable tools for the tool runner. Built once per question, in a fixed order. */
function toolsFor(db: Db, site: Site) {
  return TOOLS.map((t) =>
    betaTool({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as any,
      run: async (input) => {
        try {
          return JSON.stringify(await t.run(db, site, (input ?? {}) as Record<string, any>));
        } catch (e) {
          // The model sees the error and can retry with other arguments.
          throw new Error(`Couldn't read that: ${(e as Error).message}`);
        }
      },
    }),
  );
}

interface Conversation {
  id: string;
  site_id: string;
  title: string;
  messages: string;
  input_tokens: number;
  output_tokens: number;
}

function today(site: Site) {
  return new Date().toLocaleDateString('en-CA', { timeZone: site.timezone });
}

/** Text of an assistant turn, for the dashboard. */
function textOf(content: BetaMessageParam['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => (b as { text: string }).text)
    .join('\n')
    .trim();
}

/** The conversation as the dashboard shows it: questions and answers only. */
export function transcript(messages: BetaMessageParam[]) {
  const out: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const t = typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type === 'text').map((b: any) => b.text).join('\n');
      if (t) out.push({ role: 'user', text: t.replace(/^\[[^\]]*\]\n\n/, '') });
    } else {
      const t = textOf(m.content);
      if (!t) continue;
      const last = out.at(-1);
      // Text written between tool calls and the final answer belong to the same reply.
      if (last?.role === 'assistant') last.text += '\n\n' + t;
      else out.push({ role: 'assistant', text: t });
    }
  }
  return out;
}

export async function listConversations(db: Db, site: Site) {
  return (await db.prepare('SELECT id, title, updated_at FROM ai_conversations WHERE site_id = ? ORDER BY updated_at DESC LIMIT 30').bind(site.id).all()).results;
}

export async function getConversation(db: Db, site: Site, id: string) {
  const c = await db.prepare('SELECT * FROM ai_conversations WHERE site_id = ? AND id = ?').bind(site.id, id).first<Conversation>();
  return c ? { id: c.id, title: c.title, messages: transcript(JSON.parse(c.messages)) } : null;
}

export async function deleteConversation(db: Db, site: Site, id: string) {
  await db.prepare('DELETE FROM ai_conversations WHERE site_id = ? AND id = ?').bind(site.id, id).run();
}

export class AiError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Ask a question, in a new conversation or as a follow-up. Returns the answer and the conversation id. */
export async function ask(site: Site, question: string, conversationId?: string | null, db: Db = defaultDb) {
  if (!aiConfigured()) throw new AiError('Ask AI needs ANTHROPIC_API_KEY in the server settings.', 400);
  const q = question.trim().slice(0, 2000);
  if (!q) throw new AiError('Type a question');

  let conv: Conversation | null = null;
  if (conversationId) {
    conv = await db.prepare('SELECT * FROM ai_conversations WHERE site_id = ? AND id = ?').bind(site.id, conversationId).first<Conversation>();
    if (!conv) throw new AiError('That conversation no longer exists', 404);
    if ((JSON.parse(conv.messages) as BetaMessageParam[]).filter((m) => m.role === 'user' && (typeof m.content === 'string' || m.content.some((b) => b.type === 'text'))).length >= 20) {
      throw new AiError('This conversation is long; start a new one.');
    }
  }
  const history: BetaMessageParam[] = conv ? JSON.parse(conv.messages) : [];
  // The site and date go with each question (not in the system prompt), so the system prompt and tools stay
  // identical across requests and cache.
  const user: BetaMessageParam = { role: 'user', content: `[Site: ${site.domain} · currency ${site.currency} · timezone ${site.timezone} · today ${today(site)}]\n\n${q}` };

  const runner = anthropic().beta.messages.toolRunner({
    model: config.aiModel,
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    // On a safety decline, the API retries on a model chosen for that kind of request.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools: toolsFor(db, site),
    messages: [...history, user],
    max_iterations: 10,
    thread: false,
  });

  let final;
  try {
    final = await runner.runUntilDone();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new AiError('The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.', 502);
    if (e instanceof Anthropic.RateLimitError) throw new AiError('Ask AI is busy (rate limited). Try again in a minute.', 429);
    if (e instanceof Anthropic.APIError) throw new AiError(`Ask AI failed: ${e.message}`, 502);
    throw e;
  }

  // Everything the model saw, plus its final reply, exactly as returned.
  const messages = [...runner.params.messages] as BetaMessageParam[];
  const last = messages.at(-1);
  if (!(last?.role === 'assistant' && JSON.stringify(last.content) === JSON.stringify(final.content))) {
    messages.push({ role: 'assistant', content: final.content as any });
  }

  let answer = textOf(final.content as any);
  if (final.stop_reason === 'refusal') answer ||= "I can't help with that question.";
  else if (final.stop_reason === 'max_tokens') answer += '\n\n(The answer was cut short.)';
  else if (!answer) answer = "I couldn't finish that in time. Try a narrower question.";

  const now = Date.now();
  const usage = final.usage;
  const tokensIn = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  if (conv) {
    await db
      .prepare('UPDATE ai_conversations SET messages = ?, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(messages), tokensIn, usage.output_tokens ?? 0, now, conv.id)
      .run();
  } else {
    conv = { id: randomId(8), site_id: site.id, title: q.slice(0, 80), messages: JSON.stringify(messages), input_tokens: tokensIn, output_tokens: usage.output_tokens ?? 0 };
    await db
      .prepare('INSERT INTO ai_conversations (id, site_id, title, messages, input_tokens, output_tokens, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(conv.id, site.id, conv.title, conv.messages, conv.input_tokens, conv.output_tokens, now, now)
      .run();
  }
  return { conversation: conv.id, answer, model: final.model };
}
