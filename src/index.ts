import { AwsClient } from 'aws4fetch';

export interface Env {
  // Amazon SES Credentials (set in Cloudflare Dashboard -> Variables and secrets)
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  AWS_REGION?: string; // Defaults to 'us-east-2' (Ohio)
  SES_CONFIGURATION_SET?: string;

  // Cloudflare R2 & KV
  R2_ENDPOINT?: string;
  PUBLIC_ASSET_BASE_URL?: string; // Optional override for banner images (defaults to https://bc.jhnfinance.net)
  SCHEDULED_CAMPAIGNS?: KVNamespace;

  // Optional auth / webhook secrets
  EXCHANGE_WEBHOOK_SECRET?: string;
  ROUTER_API_KEY?: string;
}

interface SenderDefinition {
  id: string;
  email: string;
  name: string;
  domain: string;
  pool: 'POOL_1' | 'POOL_2';
  isYahooSubdomain: boolean;
  isDefault?: boolean;
}

interface EmailLog {
  email: string;
  company: string;
  status: 'SUCCESS' | 'ERROR';
  message: string;
  senderUsed?: string;
  messageId?: string;
  timestamp?: string;
}

interface ScheduledCampaign {
  id: string;
  name: string;
  campaignTrack?: 'GENERAL' | 'FOLLOW_UP';
  scheduledTime: string;
  createdAt: string;
  updatedAt?: string;
  completedAt?: string;
  status: 'SCHEDULED' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
  template: Record<string, any>;
  leads: any[];
  totalRecipients: number;
  sentCount: number;
  logs: EmailLog[];
  error?: string;
}

const DEFAULT_AWS_REGION = 'us-east-2'; // Ohio
const PRIMARY_AUTHORIZED_EMAIL = 'insurance@jhnflife.net';
const SECONDARY_AUTHORIZED_EMAIL = 'insurance@jhnfhealth.net';
const TERTIARY_AUTHORIZED_EMAIL = 'jhnfinance@jacobhollingsworth.net';

// Exact 12 official JHN Finance rotating SES identities (Pool 1 & Pool 2 interleaved)
const POOL_1_SENDERS: SenderDefinition[] = [
  { id: 'sub_p1_life_jhnfhealth', email: 'insurance@life.jhnfhealth.net', name: 'JHN Finance', domain: 'life.jhnfhealth.net', pool: 'POOL_1', isYahooSubdomain: true },
  { id: 'sub_p1_outreach_jhnfinance', email: 'insurance@outreach.jhnfinance.com', name: 'JHN Finance', domain: 'outreach.jhnfinance.com', pool: 'POOL_1', isYahooSubdomain: true },
  { id: 'root_p1_jhnfinance_com', email: 'insurance@jhnfinance.com', name: 'JHN Finance', domain: 'jhnfinance.com', pool: 'POOL_1', isYahooSubdomain: false },
  { id: 'root_p1_jhnfhealth_net', email: SECONDARY_AUTHORIZED_EMAIL, name: 'JHN Finance', domain: 'jhnfhealth.net', pool: 'POOL_1', isYahooSubdomain: false },
  { id: 'root_p1_jhnflife_net', email: PRIMARY_AUTHORIZED_EMAIL, name: 'JHN Finance', domain: 'jhnflife.net', pool: 'POOL_1', isYahooSubdomain: false, isDefault: true },
];

const POOL_2_SENDERS: SenderDefinition[] = [
  { id: 'sub_p2_info_jhnfinance', email: 'lifeinsurance@info.jhnfinance.com', name: 'JHN Finance', domain: 'info.jhnfinance.com', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'sub_p2_insurance_jhnfhealth', email: 'lifeinsurance@insurance.jhnfhealth.net', name: 'JHN Finance', domain: 'insurance.jhnfhealth.net', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'sub_p2_insurance_jhnflife', email: 'lifeinsurance@insurance.jhnflife.net', name: 'JHN Finance', domain: 'insurance.jhnflife.net', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'sub_p2_life_jhnflife', email: 'lifeinsurance@life.jhnflife.net', name: 'JHN Finance', domain: 'life.jhnflife.net', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'sub_p2_mortgage_jhnfhealth', email: 'lifeinsurance@mortgage.jhnfhealth.net', name: 'JHN Finance', domain: 'mortgage.jhnfhealth.net', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'sub_p2_mortgage_jhnflife', email: 'lifeinsurance@mortgage.jhnflife.net', name: 'JHN Finance', domain: 'mortgage.jhnflife.net', pool: 'POOL_2', isYahooSubdomain: true },
  { id: 'root_p2_jacobhollingsworth', email: TERTIARY_AUTHORIZED_EMAIL, name: 'JHN Finance', domain: 'jacobhollingsworth.net', pool: 'POOL_2', isYahooSubdomain: false },
];

function getInterleavedSenders(): SenderDefinition[] {
  const p1Subs = POOL_1_SENDERS.filter((s) => s.isYahooSubdomain);
  const p2Subs = POOL_2_SENDERS.filter((s) => s.isYahooSubdomain);
  const p1Roots = POOL_1_SENDERS.filter((s) => !s.isYahooSubdomain);
  const p2Roots = POOL_2_SENDERS.filter((s) => !s.isYahooSubdomain);

  const interleaved: SenderDefinition[] = [];
  const maxSub = Math.max(p1Subs.length, p2Subs.length);
  for (let i = 0; i < maxSub; i++) {
    if (i < p2Subs.length) interleaved.push(p2Subs[i]);
    if (i < p1Subs.length) interleaved.push(p1Subs[i]);
  }
  const maxRoot = Math.max(p1Roots.length, p2Roots.length);
  for (let i = 0; i < maxRoot; i++) {
    if (i < p2Roots.length) interleaved.push(p2Roots[i]);
    if (i < p1Roots.length) interleaved.push(p1Roots[i]);
  }
  return interleaved;
}

const ALL_SENDERS = getInterleavedSenders();
const ALL_SENDER_EMAILS = new Set(ALL_SENDERS.map((s) => s.email));

const EXACT_DOMAIN_TO_SENDER_MAP: Record<string, string> = {
  'info.jhnfinance.com': 'lifeinsurance@info.jhnfinance.com',
  'insurance.jhnfhealth.net': 'lifeinsurance@insurance.jhnfhealth.net',
  'insurance.jhnflife.net': 'lifeinsurance@insurance.jhnflife.net',
  'life.jhnflife.net': 'lifeinsurance@life.jhnflife.net',
  'mortgage.jhnfhealth.net': 'lifeinsurance@mortgage.jhnfhealth.net',
  'mortgage.jhnflife.net': 'lifeinsurance@mortgage.jhnflife.net',
  'life.jhnfhealth.net': 'insurance@life.jhnfhealth.net',
  'outreach.jhnfinance.com': 'insurance@outreach.jhnfinance.com',
  'jhnfinance.com': 'insurance@jhnfinance.com',
  'jhnfhealth.net': SECONDARY_AUTHORIZED_EMAIL,
  'jhnflife.net': PRIMARY_AUTHORIZED_EMAIL,
  'jacobhollingsworth.net': TERTIARY_AUTHORIZED_EMAIL,
};

function extractBareEmail(raw?: string | null): string {
  const s = String(raw || '').trim();
  const angle = s.match(/<([^>]+)>/);
  const target = angle ? angle[1] : s;
  return target.trim().replace(/^["'<(\s]+|["'>)\s]+$/g, '').toLowerCase();
}

// Hard guard: never allow @jhnfinance.net (access-point only) on outbound mail
function isLegacyJhnFinanceDomain(raw?: string | null): boolean {
  if (!raw) return false;
  const bare = extractBareEmail(raw);
  return /(?:^|@|\.)jhnfinance\.net$/i.test(bare);
}

function normalizeOfficialSenderEmail(rawEmail?: string | null): string {
  const bare = extractBareEmail(rawEmail);
  if (!bare || isLegacyJhnFinanceDomain(bare)) return PRIMARY_AUTHORIZED_EMAIL;
  if (ALL_SENDER_EMAILS.has(bare)) return bare;
  const domainPart = bare.includes('@') ? bare.split('@')[1] : bare;
  if (domainPart && EXACT_DOMAIN_TO_SENDER_MAP[domainPart]) {
    return EXACT_DOMAIN_TO_SENDER_MAP[domainPart];
  }
  return PRIMARY_AUTHORIZED_EMAIL;
}

function isYahooRecipient(email: string): boolean {
  return /@(?:yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/i.test(email.trim());
}

// ============================================================================
// KV PERSISTENCE HELPERS (Campaigns, Rotation Cursor, 24h Duplicate Guard)
// ============================================================================
const KV_CAMPAIGNS_KEY = 'scheduled_campaigns_v1';
const KV_TEMPLATES_KEY = 'custom_email_templates_v1';
const KV_CURSOR_KEY = 'ses_rotation_cursor_v1';

let memoryCursor = 0;
let memoryCampaigns: ScheduledCampaign[] = [];
let memoryTemplates: any[] = [];
const memorySentLedger = new Map<string, number>();

async function getNextRotatedSender(
  env: Env,
  recipientEmail: string,
  preferredSender?: string,
  rotate = true
): Promise<SenderDefinition> {
  const yahoo = isYahooRecipient(recipientEmail);
  const pool = yahoo ? ALL_SENDERS.filter((s) => s.isYahooSubdomain) : ALL_SENDERS;

  if (!rotate && preferredSender) {
    const norm = normalizeOfficialSenderEmail(preferredSender);
    const exact = pool.find((s) => s.email === norm) || ALL_SENDERS.find((s) => s.email === norm);
    if (exact && (!yahoo || exact.isYahooSubdomain)) return exact;
  }

  let cursor = memoryCursor;
  if (env.SCHEDULED_CAMPAIGNS) {
    const raw = await env.SCHEDULED_CAMPAIGNS.get(KV_CURSOR_KEY);
    if (raw !== null && !Number.isNaN(Number(raw))) {
      cursor = Number(raw);
    }
  }

  const chosen = pool[cursor % pool.length];
  const nextCursor = (cursor + 1) % ALL_SENDERS.length;
  memoryCursor = nextCursor;

  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(KV_CURSOR_KEY, String(nextCursor));
  }
  return chosen;
}

async function wasRecentlySent24h(env: Env, email: string): Promise<{ sent: boolean; reason?: string }> {
  const clean = email.trim().toLowerCase();
  if (!clean) return { sent: false };

  // Check KV 24h TTL key
  if (env.SCHEDULED_CAMPAIGNS) {
    const hit = await env.SCHEDULED_CAMPAIGNS.get(`sent24h:${clean}`);
    if (hit) {
      return { sent: true, reason: `24h Cooldown Active (${hit})` };
    }
  }

  const memTs = memorySentLedger.get(clean);
  if (memTs && Date.now() - memTs < 24 * 60 * 60 * 1000) {
    return { sent: true, reason: '24h Cooldown Active' };
  }
  return { sent: false };
}

async function markSent24h(env: Env, email: string, campaignLabel: string): Promise<void> {
  const clean = email.trim().toLowerCase();
  if (!clean) return;
  memorySentLedger.set(clean, Date.now());
  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(
      `sent24h:${clean}`,
      `Sent via ${campaignLabel} at ${new Date().toISOString()}`,
      { expirationTtl: 86400 } // Auto-expires after 24 hours
    );
  }
}

async function isSuppressed(env: Env, email: string): Promise<boolean> {
  const clean = email.trim().toLowerCase();
  if (!clean || !env.SCHEDULED_CAMPAIGNS) return false;
  const hit = await env.SCHEDULED_CAMPAIGNS.get(`suppress:${clean}`);
  return Boolean(hit);
}

async function loadCampaigns(env: Env): Promise<ScheduledCampaign[]> {
  if (!env.SCHEDULED_CAMPAIGNS) return memoryCampaigns;
  try {
    const data = await env.SCHEDULED_CAMPAIGNS.get<ScheduledCampaign[]>(KV_CAMPAIGNS_KEY, 'json');
    if (Array.isArray(data)) {
      memoryCampaigns = data;
      return data;
    }
  } catch {}
  return memoryCampaigns;
}

async function saveCampaigns(env: Env, campaigns: ScheduledCampaign[]): Promise<void> {
  memoryCampaigns = campaigns;
  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(KV_CAMPAIGNS_KEY, JSON.stringify(campaigns));
  }
}

// ============================================================================
// JHN FINANCE EMAIL HTML RENDERER
// ============================================================================
function resolveAssetUrl(rawUrl: string | undefined, defaultPath: string, assetBase: string): string {
  const candidate = (rawUrl && rawUrl.trim()) ? rawUrl.trim() : defaultPath;
  if (!candidate) return '';
  if (/^https?:\/\//i.test(candidate) || candidate.startsWith('data:image/')) {
    return candidate;
  }
  const base = assetBase.replace(/\/+$/, '');
  const path = candidate.startsWith('/') ? candidate : `/${candidate}`;
  return `${base}${path}`;
}

function resolveMergeTags(text: string, lead: any): string {
  const homeAddr = lead?.homeAddress || lead?.address || lead?.companyName || 'your home';
  const contact = lead?.primaryContact?.name || lead?.name || 'Homeowner';
  const city = lead?.city || 'Maple Grove';
  const state = lead?.state || 'MN';
  const zip = lead?.zipCode || '55369';
  const county = lead?.county || (state === 'MO' ? 'St. Louis County' : 'Hennepin County');

  return (text || '')
    .replace(/{{homeAddress}}/g, homeAddr)
    .replace(/{{address}}/g, homeAddr)
    .replace(/{{companyName}}/g, homeAddr)
    .replace(/{{contactName}}/g, contact)
    .replace(/{{name}}/g, contact)
    .replace(/{{city}}/g, city)
    .replace(/{{county}}/g, county)
    .replace(/{{state}}/g, state)
    .replace(/{{zipCode}}/g, zip);
}

function renderJhnEmailHtml(lead: any, template: Record<string, any> = {}, assetBase: string): string {
  // If pre-rendered custom htmlBody was passed, merge tags and use it
  if (typeof template.htmlBody === 'string' && template.htmlBody.trim().length > 40) {
    return resolveMergeTags(template.htmlBody, lead);
  }

  const subj = resolveMergeTags(template.subject || 'Making the Right Move for Your Home This Season | JHN Finance', lead);
  const headline = resolveMergeTags(template.headline || 'For New Homeowners...', lead);
  const intro = resolveMergeTags(template.introParagraph || '', lead);

  const b1Title = resolveMergeTags(template.bullet1Title || '❌ The Bank Gets Paid First, Heirs Receive Zero:', lead);
  const b1 = resolveMergeTags(
    template.bullet1Text ||
      'The bank gets paid first, your household may not see any shares at all. There is just enough to cover the mortgage payment (not including additional interest or expense).',
    lead
  );
  const b2Title = resolveMergeTags(template.bullet2Title || '❌ If Anything Rains On Your Parade:', lead);
  const b2 = resolveMergeTags(
    template.bullet2Text || 'Anything can happen. Life is full of surprises. The best kind of safety is preparation.',
    lead
  );
  const b3Title = resolveMergeTags(template.bullet3Title || '✔️ Direct Household Ownership:', lead);
  const b3 = resolveMergeTags(
    template.bullet3Text ||
      "Your loan amounts may have been paid in on contract, and there's not a thing anyone can do to stop it, and heirs keep 100% of the principal and interest value.",
    lead
  );
  const b4Title = resolveMergeTags(template.bullet4Title || '✔️ Quick Execution & Advancements:', lead);
  const b4 = resolveMergeTags(
    template.bullet4Text ||
      'We have price points that borrow tech advancements other Minnesota agencies simply cannot touch. On top of that, plans are deeply monitored and evaluated in suitability and truth. All plans come with 0 hidden agencies or broker fees. Set your estimations, get your strategy professionally audited in 24-48 hours behind the scenes.',
    lead
  );

  const ctaUrl = template.ctaUrl || 'https://exchange.jhnfinance.net/mortgage';
  const bottomBtnText = resolveMergeTags(
    template.bottomButtonText || template.ctaText || 'Review Your Hennepin County Rate Options',
    lead
  );

  const showBanner1 = template.includeBanner1 !== false;
  const showBanner2 = template.includeBanner2 !== false;
  const banner1Src = showBanner1 ? resolveAssetUrl(template.banner1Url, '/images/mortgage-protection-1.jpg', assetBase) : '';
  const banner2Src = showBanner2 ? resolveAssetUrl(template.banner2Url, '/images/mortgage-protection-2.jpg', assetBase) : '';

  const recipientEmail = encodeURIComponent(String(lead?.primaryContact?.email || lead?.email || ''));
  const unsubUrl = `https://jhnfinance.net/subscriptions${recipientEmail ? `?email=${recipientEmail}` : ''}`;

  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>${subj}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a; line-height: 1.5;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="background-color: #ffffff; width: 100%; margin: 0; padding: 18px 0 32px 0;">
    <tr>
      <td align="center" style="padding: 0 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="max-width: 560px; width: 100%; margin: 0 auto; background-color: #ffffff;">
          ${showBanner1 && banner1Src ? `
          <tr>
            <td align="center" style="padding: 0 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner1Src}" alt="JHN Finance Marketing Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>` : ''}
          <tr>
            <td align="center" style="padding: 2px 16px 6px 16px;">
              <h2 style="margin: 0 0 12px 0; font-size: 16px; font-weight: 700; color: #1e293b; text-align: center;">${headline}</h2>
              ${intro ? `<p style="margin: 0 auto 12px auto; font-size: 11.5px; color: #475569; text-align: center; max-width: 480px;">${intro}</p>` : ''}
              <hr style="border: 0; border-top: 1px solid #cbd5e1; margin: 0 auto 14px auto; width: 92%;" />
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 0 20px 10px 20px; text-align: center;">
              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">${b1Title}</div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">${b1}</div>
              </div>
              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">${b2Title}</div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">${b2}</div>
              </div>
              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">${b3Title}</div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">${b3}</div>
              </div>
              <div style="margin: 0 auto 12px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">${b4Title}</div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">${b4}</div>
              </div>
            </td>
          </tr>
          ${showBanner2 && banner2Src ? `
          <tr>
            <td align="center" style="padding: 4px 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner2Src}" alt="JHN Finance Secondary Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>` : ''}
          <tr>
            <td align="center" style="padding: 2px 16px 14px 16px;">
              <a href="${ctaUrl}" target="_blank" style="display: inline-block; background-color: #1e1b4b; color: #ffffff; font-size: 11px; font-weight: 700; padding: 7px 22px; border-radius: 4px; text-decoration: none;">${bottomBtnText}</a>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 4px 20px 24px 20px; text-align: center;">
              <hr style="border: 0; border-top: 1px solid #cbd5e1; margin: 0 auto 18px auto; width: 92%;" />
              <div style="max-width: 500px; margin: 0 auto; font-size: 10px; color: #0f172a; line-height: 1.6; text-align: center;">
                <p style="margin: 0 0 8px 0; font-size: 11px; font-weight: 800;">JHN FINANCE</p>
                <p style="margin: 0 0 4px 0;">Mailing Address: PO Box 27503, Golden Valley, MN 55427</p>
                <p style="margin: 0 0 6px 0;"><a href="tel:6122681231" style="color: #1d4ed8;">(612) 268-1231</a> • <a href="mailto:insurance@jhnflife.net" style="color: #1d4ed8;">insurance@jhnflife.net</a></p>
                <p style="margin: 0 0 12px 0;">Jacob Hollingsworth Network Corporation, DBA JHN FINANCE • NIPR NPN: 20403215 • MN License: 40816854 • MO License: 40816854.</p>
                <p style="margin: 0;"><a href="${unsubUrl}" target="_blank" style="color: #334155; text-decoration: underline;">Unsubscribe</a></p>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ============================================================================
// AMAZON SES V2 HTTPS SENDER (via aws4fetch — Ohio / us-east-2)
// ============================================================================
async function sendEmailViaSesV2(
  env: Env,
  params: {
    fromName: string;
    fromEmail: string;
    replyTo?: string;
    to: string;
    subject: string;
    html: string;
    text?: string;
  }
): Promise<{ ok: boolean; messageId?: string; senderUsed: string; error?: string }> {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    return {
      ok: false,
      senderUsed: params.fromEmail,
      error: 'Missing AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY in jhn-finance-router secrets',
    };
  }

  const safeFromEmail = normalizeOfficialSenderEmail(params.fromEmail);
  const safeReplyTo = params.replyTo && !isLegacyJhnFinanceDomain(params.replyTo)
    ? extractBareEmail(params.replyTo)
    : safeFromEmail;

  const region = (env.AWS_REGION || DEFAULT_AWS_REGION).trim();
  const aws = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID.trim(),
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY.trim(),
    service: 'ses',
    region,
    retries: 0, // Prevent automatic POST retries from double-sending an email
  });

  const unsubUrl = `https://jhnfinance.net/subscriptions?email=${encodeURIComponent(params.to)}`;
  const cleanDisplayName = params.fromName.replace(/["<>]/g, '').trim() || 'JHN Finance';

  const payload: Record<string, any> = {
    FromEmailAddress: `"${cleanDisplayName}" <${safeFromEmail}>`,
    Destination: {
      ToAddresses: [params.to],
    },
    ReplyToAddresses: [safeReplyTo],
    Content: {
      Simple: {
        Subject: { Data: params.subject, Charset: 'UTF-8' },
        Body: {
          Html: { Data: params.html, Charset: 'UTF-8' },
          ...(params.text ? { Text: { Data: params.text, Charset: 'UTF-8' } } : {}),
        },
        Headers: [
          { Name: 'List-Unsubscribe', Value: `<${unsubUrl}>, <mailto:${safeFromEmail}?subject=unsubscribe>` },
          { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        ],
      },
    },
  };

  if (env.SES_CONFIGURATION_SET && env.SES_CONFIGURATION_SET.trim()) {
    payload.ConfigurationSetName = env.SES_CONFIGURATION_SET.trim();
  }

  try {
    const endpoint = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
    const res = await aws.fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.message || data?.Message || `SES HTTP ${res.status}`;
      return { ok: false, senderUsed: safeFromEmail, error: errMsg };
    }

    return {
      ok: true,
      messageId: data?.MessageId,
      senderUsed: safeFromEmail,
    };
  } catch (err: any) {
    return {
      ok: false,
      senderUsed: safeFromEmail,
      error: err?.message || 'SES v2 HTTPS network failure',
    };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function corsHeaders(origin?: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(origin),
    },
  });
}

// ============================================================================
// CRON BACKGROUND RUNNER FOR SCHEDULED CAMPAIGNS
// ============================================================================
async function processDueScheduledCampaigns(env: Env, assetBase: string): Promise<number> {
  const campaigns = await loadCampaigns(env);
  const now = Date.now();
  const due = campaigns
    .filter((c) => c.status === 'SCHEDULED' && new Date(c.scheduledTime).getTime() <= now)
    .sort((a, b) => new Date(a.scheduledTime).getTime() - new Date(b.scheduledTime).getTime());

  if (due.length === 0) return 0;

  // Process 1 due wave per cron tick (up to 40 leads per tick to stay well inside Worker subrequest limits)
  const wave = due[0];
  wave.status = 'PROCESSING';
  wave.updatedAt = new Date().toISOString();
  await saveCampaigns(env, campaigns);

  const leads = Array.isArray(wave.leads) ? wave.leads : [];
  const allowDupes = Boolean(wave.template?.allowDuplicateResend);
  const senderName = wave.template?.senderName || 'Jacob Hollingsworth | JHN Finance';

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const email = String(lead?.primaryContact?.email || lead?.email || '').trim().toLowerCase();
    const company = String(lead?.companyName || lead?.homeAddress || 'Homeowner');

    if (!email || !email.includes('@')) continue;

    // Skip if already processed in this wave
    if (wave.logs.some((l) => l.status === 'SUCCESS' && l.email.toLowerCase() === email)) {
      continue;
    }

    if (lead?.campaignStage === 'ice-cold') {
      wave.logs.push({ email, company, status: 'ERROR', message: 'BLOCKED: Lead is Ice Cold', timestamp: new Date().toISOString() });
      continue;
    }

    if (await isSuppressed(env, email)) {
      wave.logs.push({ email, company, status: 'ERROR', message: 'SKIPPED: Suppressed / Unsubscribed', timestamp: new Date().toISOString() });
      continue;
    }

    if (!allowDupes) {
      const recent = await wasRecentlySent24h(env, email);
      if (recent.sent) {
        wave.logs.push({ email, company, status: 'ERROR', message: `SKIPPED: ${recent.reason}`, timestamp: new Date().toISOString() });
        continue;
      }
    }

    const chosen = await getNextRotatedSender(env, email, wave.template?.senderEmail, true);
    const subject = resolveMergeTags(
      wave.template?.subject || 'Making the Right Move for Your Home This Season | JHN Finance',
      lead
    );
    const html = renderJhnEmailHtml(lead, wave.template || {}, assetBase);

    const res = await sendEmailViaSesV2(env, {
      fromName: senderName,
      fromEmail: chosen.email,
      replyTo: chosen.email,
      to: email,
      subject,
      html,
    });

    if (res.ok) {
      wave.sentCount = (wave.sentCount || 0) + 1;
      await markSent24h(env, email, wave.name);
      wave.logs.push({
        email,
        company,
        status: 'SUCCESS',
        message: `Delivered via Amazon SES (${res.senderUsed})`,
        senderUsed: res.senderUsed,
        messageId: res.messageId,
        timestamp: new Date().toISOString(),
      });
    } else {
      wave.logs.push({
        email,
        company,
        status: 'ERROR',
        message: res.error || 'SES send error',
        senderUsed: res.senderUsed,
        timestamp: new Date().toISOString(),
      });
    }

    // Gentle pacing (~350ms) to respect SES per-second rate limits inside Worker wall-time
    if (i < leads.length - 1) await sleep(350);
  }

  wave.status = 'COMPLETED';
  wave.completedAt = new Date().toISOString();
  wave.updatedAt = wave.completedAt;
  await saveCampaigns(env, campaigns);
  return wave.sentCount;
}

// ============================================================================
// MAIN WORKER ENTRYPOINT (HTTP + CRON)
// ============================================================================
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const origin = request.headers.get('Origin');
    const assetBase = (env.PUBLIC_ASSET_BASE_URL || `${url.protocol}//${url.host}`).trim();

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    // 0. Router Health & SES Readiness Check
    if (pathname === '/api/email/health' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        service: 'jhn-finance-router',
        sesConfigured: Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY),
        region: (env.AWS_REGION || DEFAULT_AWS_REGION).trim(),
        kvBound: Boolean(env.SCHEDULED_CAMPAIGNS),
        r2EndpointConfigured: Boolean(env.R2_ENDPOINT),
        totalSenders: ALL_SENDERS.length,
      }, 200, origin);
    }

    // 1. Get Configured Rotating Senders
    if (pathname === '/api/email/senders' && request.method === 'GET') {
      const hasSes = Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
      const senders = ALL_SENDERS.map((s) => ({
        id: s.id,
        email: s.email,
        name: s.name,
        domain: s.domain,
        credentialSlot: s.pool,
        isYahooSubdomain: s.isYahooSubdomain,
        isDefault: Boolean(s.isDefault),
        hasPassword: hasSes,
      }));
      return jsonResponse({
        success: true,
        senders,
        defaultSender: PRIMARY_AUTHORIZED_EMAIL,
        totalConfigured: senders.length,
      }, 200, origin);
    }

    // 2. Render Email Preview HTML
    if (pathname === '/api/email/preview' && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const html = renderJhnEmailHtml(body.lead || {}, body.template || {}, assetBase);
      return jsonResponse({ html }, 200, origin);
    }

    // 3. Send Test Email (Single, Rotation Test, or Test-All-12-Domains)
    if (pathname === '/api/email/send-test' && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const template = body.template || {};
      const leadSample = body.leadSample || {};
      const recipientEmail = (body.testRecipient && String(body.testRecipient).includes('@'))
        ? String(body.testRecipient).trim()
        : 'fusionhahaha@gmail.com';

      const baseSubject = resolveMergeTags(
        template.subject || 'Making the Right Move for Your Home This Season | JHN Finance',
        leadSample
      );
      const html = renderJhnEmailHtml(leadSample, template, assetBase);
      const senderName = template.senderName || 'Jacob Hollingsworth | JHN Finance';

      if (body.testRotation) {
        const count = Math.min(Math.max(1, Number(body.rotationCount) || 3), 12);
        const results = [];
        for (let i = 0; i < count; i++) {
          const acc = await getNextRotatedSender(env, recipientEmail, undefined, true);
          const res = await sendEmailViaSesV2(env, {
            fromName: senderName,
            fromEmail: acc.email,
            replyTo: acc.email,
            to: recipientEmail,
            subject: `[ROTATION TEST ${i + 1}/${count} • ${acc.domain}] ${baseSubject}`,
            html,
          });
          results.push({
            step: i + 1,
            sender: res.senderUsed,
            name: senderName,
            domain: acc.domain,
            success: res.ok,
            hasPassword: true,
            message: res.ok ? `Delivered via SES (${res.senderUsed})` : (res.error || 'SES error'),
          });
          if (i < count - 1) await sleep(300);
        }
        const allSuccess = results.every((r) => r.success);
        return jsonResponse({
          success: allSuccess,
          isRotationTest: true,
          results,
          message: allSuccess
            ? `Executed live SES domain rotation across ${results.length} email(s) to ${recipientEmail}!`
            : 'Rotation test completed with errors—check individual domain statuses.',
        }, 200, origin);
      }

      if (body.testAllSenders) {
        const results = [];
        for (const acc of ALL_SENDERS) {
          const res = await sendEmailViaSesV2(env, {
            fromName: senderName,
            fromEmail: acc.email,
            replyTo: acc.email,
            to: recipientEmail,
            subject: `[SES DOMAIN TEST • ${acc.domain}] ${baseSubject}`,
            html,
          });
          results.push({
            sender: acc.email,
            name: senderName,
            domain: acc.domain,
            success: res.ok,
            hasPassword: true,
            message: res.ok ? `Delivered via SES (${acc.email})` : (res.error || 'SES error'),
          });
          await sleep(250);
        }
        const allSuccess = results.every((r) => r.success);
        return jsonResponse({
          success: allSuccess,
          results,
          message: allSuccess
            ? `Tested all ${results.length} SES identities to ${recipientEmail}!`
            : 'Multi-sender SES test completed with warnings—check individual identities.',
        }, 200, origin);
      }

      const requested = normalizeOfficialSenderEmail(body.senderEmail || template.senderEmail);
      const chosen = await getNextRotatedSender(env, recipientEmail, requested, false);
      const res = await sendEmailViaSesV2(env, {
        fromName: senderName,
        fromEmail: chosen.email,
        replyTo: chosen.email,
        to: recipientEmail,
        subject: `[TEST PREVIEW] ${baseSubject}`,
        html,
      });

      return jsonResponse({
        success: res.ok,
        senderUsed: res.senderUsed,
        messageId: res.messageId,
        hasPassword: Boolean(env.AWS_ACCESS_KEY_ID),
        message: res.ok
          ? `Test email delivered via Amazon SES to ${recipientEmail} from ${res.senderUsed}`
          : `SES Error: ${res.error}`,
      }, res.ok ? 200 : 502, origin);
    }

    // 4. Batch Mail Merge Send (Immediate)
    if (pathname === '/api/email/send-batch' && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const template = body.template || {};
      const rawLeads = Array.isArray(body.leads) ? body.leads : [];
      if (rawLeads.length === 0) {
        return jsonResponse({ error: 'No recipient leads specified for mail merge.' }, 400, origin);
      }

      const rotateSenders = body.rotateSenders !== false;
      const allowDuplicateResend = Boolean(body.allowDuplicateResend);
      const requestedSender = normalizeOfficialSenderEmail(
        body.senderEmail || body.selectedSender || template.senderEmail
      );
      const senderName = template.senderName || 'Jacob Hollingsworth | JHN Finance';

      const logs: EmailLog[] = [];
      const seenInBatch = new Set<string>();
      let sentCount = 0;

      for (let i = 0; i < rawLeads.length; i++) {
        const lead = rawLeads[i];
        const email = String(lead?.primaryContact?.email || lead?.email || '').trim().toLowerCase();
        const company = String(lead?.companyName || lead?.homeAddress || 'Unknown Company');

        if (!email || !email.includes('@')) {
          logs.push({ email: email || 'N/A', company, status: 'ERROR', message: 'SKIPPED: Missing or invalid email' });
          continue;
        }
        if (seenInBatch.has(email)) {
          logs.push({ email, company, status: 'ERROR', message: 'SKIPPED: Duplicate email in batch' });
          continue;
        }
        seenInBatch.add(email);

        if (lead?.campaignStage === 'ice-cold') {
          logs.push({ email, company, status: 'ERROR', message: 'BLOCKED: Lead is marked Ice Cold' });
          continue;
        }

        if (await isSuppressed(env, email)) {
          logs.push({ email, company, status: 'ERROR', message: 'SKIPPED: Suppressed / Unsubscribed' });
          continue;
        }

        if (!allowDuplicateResend) {
          const dup = await wasRecentlySent24h(env, email);
          if (dup.sent) {
            logs.push({ email, company, status: 'ERROR', message: `SKIPPED: ${dup.reason}` });
            continue;
          }
        }

        const shouldRotate = rotateSenders && rawLeads.length > 1;
        const chosen = await getNextRotatedSender(env, email, requestedSender, shouldRotate);
        const subject = resolveMergeTags(
          template.subject || 'Making the Right Move for Your Home This Season | JHN Finance',
          lead
        );
        const html = renderJhnEmailHtml(lead, template, assetBase);

        const res = await sendEmailViaSesV2(env, {
          fromName: senderName,
          fromEmail: chosen.email,
          replyTo: chosen.email,
          to: email,
          subject,
          html,
        });

        if (res.ok) {
          sentCount++;
          await markSent24h(env, email, 'direct_batch');
          logs.push({
            email,
            company,
            status: 'SUCCESS',
            message: `Delivered via Amazon SES (${res.senderUsed})`,
            senderUsed: res.senderUsed,
            messageId: res.messageId,
          });
        } else {
          logs.push({
            email,
            company,
            status: 'ERROR',
            message: res.error || 'SES transmission failed',
            senderUsed: res.senderUsed,
          });
        }

        // Respect SES per-second rate quota cleanly without timing out the HTTP request
        if (i < rawLeads.length - 1) await sleep(250);
      }

      return jsonResponse({
        success: true,
        sentCount,
        totalRequested: rawLeads.length,
        logs,
      }, 200, origin);
    }

    // 5. Get Scheduled Campaigns
    if (pathname === '/api/email/scheduled' && request.method === 'GET') {
      const campaigns = await loadCampaigns(env);
      return jsonResponse({ success: true, campaigns }, 200, origin);
    }

    // 6. Schedule Single or Staggered Batch Waves into KV
    if ((pathname === '/api/email/schedule' || pathname === '/api/email/schedule-batches') && request.method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const rawLeads = Array.isArray(body.leads) ? body.leads : [];
      const startIso = body.startTime || body.scheduledTime;
      if (rawLeads.length === 0 || !startIso) {
        return jsonResponse({ error: 'leads array and scheduledTime/startTime are required.' }, 400, origin);
      }

      const startDate = new Date(startIso);
      if (Number.isNaN(startDate.getTime())) {
        return jsonResponse({ error: 'Invalid scheduled date/time.' }, 400, origin);
      }

      // Chunk waves to max 40 recipients per wave so each Cron execution finishes well within Worker limits
      const requestedBatchSize = pathname === '/api/email/schedule-batches' ? (Number(body.batchSize) || 35) : 35;
      const batchSize = Math.min(Math.max(1, requestedBatchSize), 40);
      const intervalMins = Math.max(1, Number(body.intervalMinutes) || 15);
      const track: 'GENERAL' | 'FOLLOW_UP' = body.campaignTrack === 'FOLLOW_UP' ? 'FOLLOW_UP' : 'GENERAL';

      const seen = new Set<string>();
      const validLeads = rawLeads.filter((l: any) => {
        const em = String(l?.primaryContact?.email || l?.email || '').trim().toLowerCase();
        if (!em || !em.includes('@') || seen.has(em) || l?.campaignStage === 'ice-cold') return false;
        seen.add(em);
        return true;
      });

      const campaigns = await loadCampaigns(env);
      const created: ScheduledCampaign[] = [];
      let rollingMs = startDate.getTime();

      for (let idx = 0, waveNum = 1; idx < validLeads.length; idx += batchSize, waveNum++) {
        const slice = validLeads.slice(idx, idx + batchSize);
        const totalWaves = Math.ceil(validLeads.length / batchSize);
        const waveTime = new Date(waveNum === 1 ? rollingMs : (rollingMs += intervalMins * 60 * 1000));
        const assignedSender = ALL_SENDERS[(waveNum - 1) % ALL_SENDERS.length];

        const camp: ScheduledCampaign = {
          id: `sched_${Date.now()}_${waveNum}_${Math.random().toString(36).slice(2, 6)}`,
          name: `${body.namePrefix || body.name || 'SES Wave'} [Batch ${waveNum}/${totalWaves} • ${slice.length} Leads]`,
          campaignTrack: track,
          scheduledTime: waveTime.toISOString(),
          createdAt: new Date().toISOString(),
          status: 'SCHEDULED',
          template: {
            ...(body.template || {}),
            senderEmail: assignedSender.email,
            rotateSenders: true,
            allowDuplicateResend: Boolean(body.allowDuplicateResend),
          },
          leads: slice,
          totalRecipients: slice.length,
          sentCount: 0,
          logs: [],
        };
        created.push(camp);
        campaigns.unshift(camp);
      }

      await saveCampaigns(env, campaigns);
      return jsonResponse({
        success: true,
        totalBatches: created.length,
        totalLeads: validLeads.length,
        campaign: created[0],
        campaigns: created,
        message: `Scheduled ${created.length} SES wave(s) for ${validLeads.length} unique recipients.`,
      }, 200, origin);
    }

    // 7. Hard Stop All Scheduled Campaigns
    if (pathname === '/api/email/scheduled/hard-stop-all' && request.method === 'POST') {
      const campaigns = await loadCampaigns(env);
      let stoppedCount = 0;
      for (const c of campaigns) {
        if (c.status === 'SCHEDULED' || c.status === 'PROCESSING') {
          c.status = 'CANCELLED';
          stoppedCount++;
        }
      }
      await saveCampaigns(env, campaigns);
      return jsonResponse({ success: true, stoppedCount }, 200, origin);
    }

    // 8. Clear All Scheduled Campaigns
    if (pathname === '/api/email/scheduled' && request.method === 'DELETE') {
      await saveCampaigns(env, []);
      return jsonResponse({ success: true }, 200, origin);
    }

    // 9. Single Scheduled Campaign Actions (cancel / hard-stop / trigger-now / delete)
    const schedMatch = pathname.match(/^\/api\/email\/scheduled\/([^/]+)(?:\/(cancel|hard-stop|trigger-now|retrigger))?$/);
    if (schedMatch) {
      const [, campId, action] = schedMatch;
      const campaigns = await loadCampaigns(env);
      const target = campaigns.find((c) => c.id === campId);

      if (request.method === 'DELETE' && !action) {
        await saveCampaigns(env, campaigns.filter((c) => c.id !== campId));
        return jsonResponse({ success: true }, 200, origin);
      }

      if (!target) return jsonResponse({ error: 'Campaign not found' }, 404, origin);

      if (request.method === 'POST' && (action === 'cancel' || action === 'hard-stop')) {
        target.status = 'CANCELLED';
        await saveCampaigns(env, campaigns);
        return jsonResponse({ success: true, campaign: target }, 200, origin);
      }

      if (request.method === 'POST' && (action === 'trigger-now' || action === 'retrigger')) {
        target.scheduledTime = new Date(Date.now() - 1000).toISOString();
        target.status = 'SCHEDULED';
        await saveCampaigns(env, campaigns);
        ctx.waitUntil(processDueScheduledCampaigns(env, assetBase));
        return jsonResponse({ success: true, campaign: target, message: 'Wave triggered immediately via SES.' }, 200, origin);
      }
    }

    // 10. Custom Email Templates Persistence
    if (pathname === '/api/email/templates') {
      if (request.method === 'GET') {
        if (env.SCHEDULED_CAMPAIGNS) {
          memoryTemplates = (await env.SCHEDULED_CAMPAIGNS.get<any[]>(KV_TEMPLATES_KEY, 'json')) || [];
        }
        return jsonResponse({ success: true, templates: memoryTemplates }, 200, origin);
      }
      if (request.method === 'POST') {
        const tmpl: any = await request.json().catch(() => ({}));
        const list = env.SCHEDULED_CAMPAIGNS
          ? ((await env.SCHEDULED_CAMPAIGNS.get<any[]>(KV_TEMPLATES_KEY, 'json')) || [])
          : memoryTemplates;
        const id = tmpl.id || `tmpl_${Date.now()}`;
        const saved = { ...tmpl, id, updatedAt: new Date().toISOString() };
        const idx = list.findIndex((t) => t.id === id);
        if (idx >= 0) list[idx] = saved;
        else list.unshift(saved);
        memoryTemplates = list;
        if (env.SCHEDULED_CAMPAIGNS) {
          await env.SCHEDULED_CAMPAIGNS.put(KV_TEMPLATES_KEY, JSON.stringify(list));
        }
        return jsonResponse({ success: true, template: saved }, 200, origin);
      }
    }

    // 11. One-Click Unsubscribe / Suppression Endpoint
    if (pathname === '/api/email/unsubscribe' && (request.method === 'POST' || request.method === 'GET')) {
      const email = (url.searchParams.get('email') || '').trim().toLowerCase();
      if (email && env.SCHEDULED_CAMPAIGNS) {
        await env.SCHEDULED_CAMPAIGNS.put(`suppress:${email}`, new Date().toISOString());
      }
      return jsonResponse({ ok: true, unsubscribed: email }, 200, origin);
    }

    return jsonResponse({ error: `Route not found on jhn-finance-router: ${request.method} ${pathname}` }, 404, origin);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const assetBase = (env.PUBLIC_ASSET_BASE_URL || 'https://bc.jhnfinance.net').trim();
    ctx.waitUntil(processDueScheduledCampaigns(env, assetBase));
  },
} satisfies ExportedHandler<Env>;
