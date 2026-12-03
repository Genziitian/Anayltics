import { config } from '../env';

export const emailConfigured = () => !!(config.resendKey && config.emailFrom);

/** Send one email through Resend (https://resend.com/docs/api-reference/emails/send-email). */
export async function sendEmail(msg: { to: string | string[]; subject: string; html: string; text: string }): Promise<{ ok: boolean; error?: string }> {
  if (!emailConfigured()) return { ok: false, error: 'Email is not set up: add RESEND_API_KEY and EMAIL_FROM to the server settings.' };
  try {
    const res = await fetch(`${config.emailApiBase}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.resendKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: config.emailFrom, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return { ok: false, error: `Email failed (${res.status}): ${body.message ?? res.statusText}` };
  } catch (e) {
    return { ok: false, error: `Email failed: ${(e as Error).message}` };
  }
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
