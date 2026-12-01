interface Env {
  GOOGLE_SCRIPT_URL?: string;
  SMTP_API_URL?: string;
  SMTP_API_KEY?: string;
}

interface SendBatchRequest {
  template?: Record<string, unknown>;
  leads?: unknown[];
  rotateSenders?: boolean;
  pacingDelayMs?: number;
  allowDuplicateResend?: boolean;
  expandMultiEmails?: boolean;
}

interface EmailLog {
  email: string;
  company: string;
  status: 'SUCCESS' | 'ERROR';
  message: string;
  senderUsed?: string;
}

const EMAIL_ROUTES = ['/api/email/send-batch', '/api/email/send-test'];
const PROXY_TARGET = 'bc.jhnfinance.net';

function isEmailRoute(pathname: string): boolean {
  return EMAIL_ROUTES.some((r) => pathname === r || pathname.startsWith(r + '/'));
}

function extractSenderEmail(template: Record<string, unknown> | undefined): string {
  if (!template) return 'insurance@jhnflife.net';
  const sender = template.senderEmail || template.from || template.sender;
  if (typeof sender === 'string' && sender.includes('@')) {
    return sender.toLowerCase().replace(/[<>\s]/g, '');
  }
  return 'insurance@jhnflife.net';
}

function extractSubject(template: Record<string, unknown> | undefined): string {
  if (!template) return 'Making the Right Move for Your Home This Season | JHN Finance';
  const subj = template.subject || template.Subject || '';
  return typeof subj === 'string' ? subj : 'Making the Right Move for Your Home This Season | JHN Finance';
}

function extractLeads(body: unknown): { email: string; company: string }[] {
  if (!body || typeof body !== 'object') return [];
  const obj = body as Record<string, unknown>;
  const raw = obj.leads;
  if (!Array.isArray(raw)) return [];
  return raw.map((l) => {
    if (l && typeof l === 'object') {
      const lead = l as Record<string, unknown>;
      const pc = lead.primaryContact;
      const email =
        (pc && typeof pc === 'object' && typeof (pc as Record<string, unknown>).email === 'string'
          ? (pc as Record<string, unknown>).email
          : lead.email) || '';
      const company =
        (typeof lead.companyName === 'string' ? lead.companyName : lead.company || 'Unknown Company');
      return { email: String(email).trim(), company: String(company) };
    }
    return { email: '', company: 'Unknown Company' };
  }).filter((l) => l.email.includes('@'));
}

async function sendViaAppsScript(
  url: string,
  emails: { to: string; from: string; subject: string; html: string; replyTo?: string }[]
): Promise<{ ok: boolean; error?: string }> {
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emails }),
    });
    if (!resp.ok) {
      return { ok: false, error: `Apps Script returned ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, ...data };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Apps Script relay failed' };
  }
}

async function sendViaSmtpApi(
  url: string,
  apiKey: string | undefined,
  emails: { to: string; from: string; subject: string; html: string; replyTo?: string }[]
): Promise<{ ok: boolean; error?: string }> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ emails }),
    });
    if (!resp.ok) {
      return { ok: false, error: `SMTP API returned ${resp.status}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'SMTP API failed' };
  }
}

async function proxyRequest(request: Request, targetHost: string): Promise<Response> {
  const url = new URL(request.url);
  url.hostname = targetHost;
  const headers = new Headers(request.headers);
  headers.set('Host', targetHost);
  return fetch(url.toString(), {
    method: request.method,
    headers,
    body: request.body,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const hostname = url.hostname;

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        },
      });
    }

    // Intercept bc.jhnfinance.net email API routes BEFORE proxying to Vercel
    if (hostname === PROXY_TARGET && request.method === 'POST' && isEmailRoute(pathname)) {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!body || typeof body !== 'object') {
        return new Response(JSON.stringify({ error: 'Invalid request body' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const obj = body as Record<string, unknown>;
      const template = obj.template as Record<string, unknown> | undefined;
      const fromEmail = extractSenderEmail(template);
      const fromName = (typeof template?.senderName === 'string'
        ? template.senderName
        : 'Jacob Hollingsworth | JHN Finance');
      const subject = extractSubject(template);
      const replyTo = (typeof template?.replyToEmail === 'string' ? template.replyToEmail : fromEmail) as string;

      const leads = extractLeads(body);
      const rotateSenders = Boolean(obj.rotateSenders);

      const logs: EmailLog[] = [];
      let sentCount = 0;

      const emailPayloads = leads.map((lead) => ({
        to: lead.email,
        from: fromEmail,
        fromName,
        subject,
        replyTo,
        html: '',
        company: lead.company,
      }));

      const appsScriptUrl = env.GOOGLE_SCRIPT_URL;
      const smtpApiUrl = env.SMTP_API_URL;
      const smtpApiKey = env.SMTP_API_KEY;

      if (appsScriptUrl) {
        const result = await sendViaAppsScript(appsScriptUrl, emailPayloads);
        if (!result.ok) {
          for (const lead of leads) {
            logs.push({
              email: lead.email,
              company: lead.company,
              status: 'ERROR',
              message: `Apps Script relay failed: ${result.error}`,
            });
          }
          return new Response(
            JSON.stringify({ success: false, sentCount: 0, totalRequested: leads.length, logs }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }
        for (const lead of leads) {
          sentCount++;
          logs.push({
            email: lead.email,
            company: lead.company,
            status: 'SUCCESS',
            message: `Delivered via Apps Script (${fromEmail})`,
            senderUsed: fromEmail,
          });
        }
      } else if (smtpApiUrl) {
        const result = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, emailPayloads);
        if (!result.ok) {
          for (const lead of leads) {
            logs.push({
              email: lead.email,
              company: lead.company,
              status: 'ERROR',
              message: `SMTP API failed: ${result.error}`,
            });
          }
          return new Response(
            JSON.stringify({ success: false, sentCount: 0, totalRequested: leads.length, logs }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }
        for (const lead of leads) {
          sentCount++;
          logs.push({
            email: lead.email,
            company: lead.company,
            status: 'SUCCESS',
            message: `Delivered via SMTP API (${fromEmail})`,
            senderUsed: fromEmail,
          });
        }
      } else {
        for (const lead of leads) {
          logs.push({
            email: lead.email,
            company: lead.company,
            status: 'ERROR',
            message: 'No email transport configured (set GOOGLE_SCRIPT_URL or SMTP_API_URL)',
          });
        }
        return new Response(
          JSON.stringify({ success: false, sentCount: 0, totalRequested: leads.length, logs }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({ success: true, sentCount, totalRequested: leads.length, logs }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Proxy everything else to bc.jhnfinance.net (Vercel)
    return proxyRequest(request, PROXY_TARGET);
  },
} satisfies ExportedHandler<Env>;
