import { AwsClient } from 'aws4fetch';
import {
  type Env,
  R2_KEYS,
  extractCanonicalEmail,
  getSubdomainSentToday,
  isEmailSuppressed,
  readR2Json,
  setRecipientSubscriptionSwitch,
  syncLeadSubscriptionStateInR2,
  uint8ArrayToBase64,
  writeR2Json,
} from './storage';

export interface SenderDefinition {
  id: string;
  email: string;
  name: string;
  domain: string;
  pool: 'POOL_1' | 'POOL_2';
  isYahooSubdomain: boolean;
  isSubdomain: boolean;
  isDefault: boolean;
}

export interface ReplyCtaButton {
  label: string;
  url: string;
  variant?: 'primary' | 'secondary';
}

export interface ReplyLayoutConfig {
  layoutStyle?: 'google-editorial' | 'universe-signature' | 'direct-note';
  bannerUrl?: string;
  headline?: string;
  calloutText?: string;
  signature?: string;
  buttons?: ReplyCtaButton[];
  includeUnsubscribe?: boolean;
  resubscribeRecipient?: boolean;
}

export interface OutboundAttachment {
  filename: string;
  content: Uint8Array;
  contentType?: string;
}

export interface SesSendResult {
  ok: boolean;
  messageId?: string;
  senderUsed: string;
  replyToUsed: string;
  isSandbox?: boolean;
  suppressed?: boolean;
  resubscribed?: boolean;
  bypassedAsTester?: boolean;
  error?: string;
}

export const DEFAULT_AWS_REGION = 'us-east-2';
export const PRIMARY_AUTHORIZED_EMAIL = 'insurance@jhnflife.net';
export const SECONDARY_AUTHORIZED_EMAIL = 'insurance@jhnfhealth.net';
export const TERTIARY_AUTHORIZED_EMAIL = 'jhnfinance@jacobhollingsworth.net';
export const DEFAULT_CENTRAL_REPLY_TO = 'insurance@jhnfinance.net';

// ============================================================================
// 12 OFFICIAL VERIFIED JHN FINANCE ROTATING SES IDENTITIES (POOL 1 & POOL 2)
// ============================================================================
const POOL_1_SENDERS: SenderDefinition[] = [
  {
    id: 'sub_p1_life_jhnfhealth',
    email: 'insurance@life.jhnfhealth.net',
    name: 'JHN Finance',
    domain: 'life.jhnfhealth.net',
    pool: 'POOL_1',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p1_outreach_jhnfinance',
    email: 'insurance@outreach.jhnfinance.com',
    name: 'JHN Finance',
    domain: 'outreach.jhnfinance.com',
    pool: 'POOL_1',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'root_p1_jhnfinance_com',
    email: 'insurance@jhnfinance.com',
    name: 'JHN Finance',
    domain: 'jhnfinance.com',
    pool: 'POOL_1',
    isYahooSubdomain: false,
    isSubdomain: false,
    isDefault: false,
  },
  {
    id: 'root_p1_jhnfhealth_net',
    email: SECONDARY_AUTHORIZED_EMAIL,
    name: 'JHN Finance',
    domain: 'jhnfhealth.net',
    pool: 'POOL_1',
    isYahooSubdomain: false,
    isSubdomain: false,
    isDefault: false,
  },
  {
    id: 'root_p1_jhnflife_net',
    email: PRIMARY_AUTHORIZED_EMAIL,
    name: 'JHN Finance',
    domain: 'jhnflife.net',
    pool: 'POOL_1',
    isYahooSubdomain: false,
    isSubdomain: false,
    isDefault: true,
  },
];

const POOL_2_SENDERS: SenderDefinition[] = [
  {
    id: 'sub_p2_info_jhnfinance',
    email: 'lifeinsurance@info.jhnfinance.com',
    name: 'JHN Finance',
    domain: 'info.jhnfinance.com',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p2_insurance_jhnfhealth',
    email: 'lifeinsurance@insurance.jhnfhealth.net',
    name: 'JHN Finance',
    domain: 'insurance.jhnfhealth.net',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p2_insurance_jhnflife',
    email: 'lifeinsurance@insurance.jhnflife.net',
    name: 'JHN Finance',
    domain: 'insurance.jhnflife.net',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p2_life_jhnflife',
    email: 'lifeinsurance@life.jhnflife.net',
    name: 'JHN Finance',
    domain: 'life.jhnflife.net',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p2_mortgage_jhnfhealth',
    email: 'lifeinsurance@mortgage.jhnfhealth.net',
    name: 'JHN Finance',
    domain: 'mortgage.jhnfhealth.net',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'sub_p2_mortgage_jhnflife',
    email: 'lifeinsurance@mortgage.jhnflife.net',
    name: 'JHN Finance',
    domain: 'mortgage.jhnflife.net',
    pool: 'POOL_2',
    isYahooSubdomain: true,
    isSubdomain: true,
    isDefault: false,
  },
  {
    id: 'root_p2_jacobhollingsworth',
    email: TERTIARY_AUTHORIZED_EMAIL,
    name: 'JHN Finance',
    domain: 'jacobhollingsworth.net',
    pool: 'POOL_2',
    isYahooSubdomain: false,
    isSubdomain: false,
    isDefault: false,
  },
];

function buildInterleavedSenders(): SenderDefinition[] {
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

export const ALL_SENDERS: SenderDefinition[] = buildInterleavedSenders();
const ALL_SENDER_EMAILS = new Set(ALL_SENDERS.map((s) => s.email));

const LEGACY_MOVED_DOMAIN_MAP: Record<string, string> = {
  'insurance@info.jhnfinance.com': 'lifeinsurance@info.jhnfinance.com',
  'insurance@insurance.jhnfhealth.net': 'lifeinsurance@insurance.jhnfhealth.net',
  'insurance@insurance.jhnflife.net': 'lifeinsurance@insurance.jhnflife.net',
  'insurance@life.jhnflife.net': 'lifeinsurance@life.jhnflife.net',
  'insurance@mortgage.jhnfhealth.net': 'lifeinsurance@mortgage.jhnfhealth.net',
  'insurance@mortgage.jhnflife.net': 'lifeinsurance@mortgage.jhnflife.net',
};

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
  'jhnflfie.net': PRIMARY_AUTHORIZED_EMAIL,
  'jacobhollingsworth.net': TERTIARY_AUTHORIZED_EMAIL,
};

const SENDER_ID_TO_EMAIL_MAP: Record<string, string> = {
  sub_p2_info_jhnfinance: 'lifeinsurance@info.jhnfinance.com',
  sender_info_jhnfinance: 'lifeinsurance@info.jhnfinance.com',
  sub_p2_insurance_jhnfhealth: 'lifeinsurance@insurance.jhnfhealth.net',
  sender_insurance_jhnfhealth: 'lifeinsurance@insurance.jhnfhealth.net',
  sub_p2_insurance_jhnflife: 'lifeinsurance@insurance.jhnflife.net',
  sender_insurance_jhnflife: 'lifeinsurance@insurance.jhnflife.net',
  sub_p2_life_jhnflife: 'lifeinsurance@life.jhnflife.net',
  sender_life_jhnflife: 'lifeinsurance@life.jhnflife.net',
  sub_p2_mortgage_jhnfhealth: 'lifeinsurance@mortgage.jhnfhealth.net',
  sender_mortgage_jhnfhealth: 'lifeinsurance@mortgage.jhnfhealth.net',
  sub_p2_mortgage_jhnflife: 'lifeinsurance@mortgage.jhnflife.net',
  sender_mortgage_jhnflife: 'lifeinsurance@mortgage.jhnflife.net',
  root_p2_jacobhollingsworth: TERTIARY_AUTHORIZED_EMAIL,
  tertiary_jacobhollingsworth: TERTIARY_AUTHORIZED_EMAIL,
  sender_tertiary_jacobhollingsworth: TERTIARY_AUTHORIZED_EMAIL,
  sub_p1_life_jhnfhealth: 'insurance@life.jhnfhealth.net',
  sender_life_jhnfhealth: 'insurance@life.jhnfhealth.net',
  sub_p1_outreach_jhnfinance: 'insurance@outreach.jhnfinance.com',
  sender_outreach_jhnfinance: 'insurance@outreach.jhnfinance.com',
  root_p1_jhnfinance_com: 'insurance@jhnfinance.com',
  sender_jhnfinance_com: 'insurance@jhnfinance.com',
  root_p1_jhnfhealth_net: SECONDARY_AUTHORIZED_EMAIL,
  secondary_jhnfhealth: SECONDARY_AUTHORIZED_EMAIL,
  sender_secondary_jhnfhealth: SECONDARY_AUTHORIZED_EMAIL,
  root_p1_jhnflife_net: PRIMARY_AUTHORIZED_EMAIL,
  primary_jhnflife: PRIMARY_AUTHORIZED_EMAIL,
  sender_primary_jhnflife: PRIMARY_AUTHORIZED_EMAIL,
};

// ============================================================================
// CONFIGURATION & ADDRESS NORMALIZATION HELPERS
// ============================================================================
export function isSesConfigured(env: Env): boolean {
  return Boolean(env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim());
}

export function getSesRegion(env: Env): string {
  return (env.AWS_REGION || DEFAULT_AWS_REGION).trim() || DEFAULT_AWS_REGION;
}

export function getDailyWarmupCap(env: Env): number {
  return Math.max(1, Number(env.DAILY_WARMUP_CAP_PER_SUBDOMAIN) || 50);
}

export function getJhnFinanceReplyTo(env: Env): string {
  const configured = extractCanonicalEmail(env.JHNFINANCE_REPLY_TO);
  return configured && configured.includes('@') ? configured : DEFAULT_CENTRAL_REPLY_TO;
}

export function getPublicAppBaseUrl(env: Env, requestUrl?: string): string {
  const explicit = (env.PUBLIC_APP_URL || env.PUBLIC_ASSET_BASE_URL || '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  if (requestUrl) {
    try {
      const parsed = new URL(requestUrl);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {}
  }
  return 'https://bc.jhnfinance.net';
}

export function getSubscriptionPortalBaseUrl(): string {
  return 'https://jhnfinance.net/subscriptions';
}

// Blocks @jhnfinance.net from outbound marketing From headers (reserved for transactional portal & Reply-To inbox)
export function isLegacyJhnFinanceDomain(raw?: string | null): boolean {
  if (!raw) return false;
  const str = String(raw).trim();
  const bare = extractCanonicalEmail(str);
  return (
    /(?:^|@|\.)jhnfinance\.net(?:\b|>|$)/i.test(str) ||
    /(?:^|@|\.)jhnfinance\.net$/i.test(bare)
  );
}

export function normalizeOfficialSenderEmail(rawEmail?: string | null): string {
  const bare = extractCanonicalEmail(rawEmail);
  if (!bare || isLegacyJhnFinanceDomain(bare) || isLegacyJhnFinanceDomain(rawEmail)) {
    return PRIMARY_AUTHORIZED_EMAIL;
  }
  if (SENDER_ID_TO_EMAIL_MAP[bare]) return SENDER_ID_TO_EMAIL_MAP[bare];
  if (LEGACY_MOVED_DOMAIN_MAP[bare]) return LEGACY_MOVED_DOMAIN_MAP[bare];
  if (ALL_SENDER_EMAILS.has(bare)) return bare;

  const domainPart = bare.includes('@') ? bare.split('@')[1] : bare;
  if (domainPart && isLegacyJhnFinanceDomain(domainPart)) {
    return PRIMARY_AUTHORIZED_EMAIL;
  }
  if (domainPart && EXACT_DOMAIN_TO_SENDER_MAP[domainPart]) {
    return EXACT_DOMAIN_TO_SENDER_MAP[domainPart];
  }
  if (bare.startsWith('jhollingsworth@') || bare.startsWith('jhncorp@')) {
    return TERTIARY_AUTHORIZED_EMAIL;
  }
  return PRIMARY_AUTHORIZED_EMAIL;
}

export function isYahooRecipientEmail(rawEmail?: string | null): boolean {
  const clean = extractCanonicalEmail(rawEmail);
  return /@(?:yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/i.test(clean);
}

export function getAllConfiguredSenders(): SenderDefinition[] {
  return [...ALL_SENDERS];
}

// ============================================================================
// ROTATION ENGINE WITH R2 CURSOR & PER-DOMAIN DAILY WARM-UP CAP SUPPORT
// ============================================================================
let inMemoryRotationCursor: number | null = null;

async function readRotationCursor(env: Env): Promise<number> {
  if (inMemoryRotationCursor !== null) return inMemoryRotationCursor;
  const state = await readR2Json<{ cursor?: number }>(env, R2_KEYS.ROTATION_STATE, {});
  if (typeof state?.cursor === 'number' && !Number.isNaN(state.cursor)) {
    inMemoryRotationCursor = state.cursor;
    return inMemoryRotationCursor;
  }
  if (env.SCHEDULED_CAMPAIGNS) {
    const kvVal = await env.SCHEDULED_CAMPAIGNS.get('ses_rotation_cursor_v1');
    if (kvVal !== null && !Number.isNaN(Number(kvVal))) {
      inMemoryRotationCursor = Number(kvVal);
      return inMemoryRotationCursor;
    }
  }
  inMemoryRotationCursor = 0;
  return 0;
}

async function writeRotationCursor(env: Env, nextCursor: number): Promise<void> {
  inMemoryRotationCursor = nextCursor;
  await writeR2Json(env, R2_KEYS.ROTATION_STATE, {
    cursor: nextCursor,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});
}

export async function pickRotatedSender(
  env: Env,
  options?: {
    recipientEmail?: string;
    preferredSenderEmail?: string;
    rotate?: boolean;
    subdomainsOnly?: boolean;
    enforceWarmupCap?: boolean;
  }
): Promise<{ sender?: SenderDefinition; capReachedReason?: string }> {
  const isYahoo = isYahooRecipientEmail(options?.recipientEmail);
  const requireSubdomain = Boolean(isYahoo || options?.subdomainsOnly);
  const candidatePool = requireSubdomain
    ? ALL_SENDERS.filter((s) => s.isYahooSubdomain)
    : ALL_SENDERS;
  const pool = candidatePool.length > 0 ? candidatePool : ALL_SENDERS;
  const dailyCap = getDailyWarmupCap(env);

  if (!options?.rotate && options?.preferredSenderEmail) {
    const norm = normalizeOfficialSenderEmail(options.preferredSenderEmail);
    const exact =
      pool.find((s) => s.email === norm) ||
      (!isYahoo ? ALL_SENDERS.find((s) => s.email === norm) : undefined);
    if (exact) {
      if (!options.enforceWarmupCap) return { sender: exact };
      const sentToday = await getSubdomainSentToday(env, exact.domain);
      if (sentToday < dailyCap) return { sender: exact };
    }
  }

  const startCursor = await readRotationCursor(env);

  if (options?.enforceWarmupCap) {
    for (let offset = 0; offset < pool.length; offset++) {
      const candidate = pool[(startCursor + offset) % pool.length];
      const sentToday = await getSubdomainSentToday(env, candidate.domain);
      if (sentToday < dailyCap) {
        if (options.rotate !== false) {
          await writeRotationCursor(env, (startCursor + offset + 1) % ALL_SENDERS.length);
        }
        return { sender: candidate };
      }
    }
    return {
      capReachedReason: `All active JHN Finance sender domains reached today's ${dailyCap}/day warm-up cap.`,
    };
  }

  const chosen = pool[startCursor % pool.length];
  if (options?.rotate !== false) {
    await writeRotationCursor(env, (startCursor + 1) % ALL_SENDERS.length);
  }
  return { sender: chosen };
}

// ============================================================================
// WEB CRYPTO HMAC-SHA256 UNSUBSCRIBE TOKENS & RFC 8058 URL BUILDERS
// ============================================================================
function getUnsubSecret(env: Env): string {
  return (
    env.UNSUB_SECRET?.trim() ||
    env.SESSION_SECRET?.trim() ||
    env.MASTER_PASSWORD?.trim() ||
    'jhn-finance-b2c-unsub-secret-v2'
  );
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function generateUnsubscribeToken(env: Env, email: string): Promise<string> {
  const clean = extractCanonicalEmail(email);
  const hex = await hmacSha256Hex(getUnsubSecret(env), `${clean}:jhnfinance`);
  return hex.slice(0, 16);
}

export async function verifyUnsubscribeToken(
  env: Env,
  email: string,
  token: string
): Promise<boolean> {
  const cleanToken = String(token || '').trim().toLowerCase();
  if (!cleanToken) return false;
  const expected = await generateUnsubscribeToken(env, email);
  return timingSafeEqualStr(cleanToken, expected);
}

export async function buildUnsubscribePortalUrl(env: Env, email: string): Promise<string> {
  const clean = extractCanonicalEmail(email);
  if (!clean) return getSubscriptionPortalBaseUrl();
  const token = await generateUnsubscribeToken(env, clean);
  return `${getSubscriptionPortalBaseUrl()}?email=${encodeURIComponent(clean)}&brand=jhnfinance&token=${token}`;
}

export async function buildOneClickApiUnsubscribeUrl(
  env: Env,
  email: string,
  publicBaseUrl?: string
): Promise<string> {
  const clean = extractCanonicalEmail(email);
  const base = (publicBaseUrl || getPublicAppBaseUrl(env)).replace(/\/+$/, '');
  const token = await generateUnsubscribeToken(env, clean);
  return `${base}/api/unsubscribe?email=${encodeURIComponent(clean)}&brand=jhnfinance&token=${token}`;
}

// ============================================================================
// B2C HTML EMAIL TEMPLATES & STATUTORY COMPLIANCE FOOTERS (COLORS PRESERVED)
// ============================================================================
function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function resolveAssetUrl(
  rawUrl: string | undefined,
  defaultPath: string,
  assetBase: string
): string {
  const candidate = rawUrl && rawUrl.trim() ? rawUrl.trim() : defaultPath;
  if (!candidate) return '';
  if (/^https?:\/\//i.test(candidate) || candidate.startsWith('data:image/')) {
    return candidate;
  }
  const base = assetBase.replace(/\/+$/, '');
  const rel = candidate.startsWith('/') ? candidate : `/${candidate}`;
  return `${base}${rel}`;
}

export function resolveMergeTags(
  text: string,
  lead: any,
  lastInteraction?: Record<string, any> | null
): string {
  const homeAddr = lead?.homeAddress || lead?.address || lead?.companyName || 'your home';
  const contact = lead?.primaryContact?.name || lead?.contactName || lead?.name || 'Homeowner';
  const city = lead?.city || 'Maple Grove';
  const state = lead?.state || 'MN';
  const zip = lead?.zipCode || '55369';
  const county = lead?.county || (state === 'MO' ? 'St. Louis County' : 'Hennepin County');

  const inter = lead?.lastInteraction || lastInteraction;
  const lastCat = inter?.category || 'Homeowner Mortgage Protection';
  const lastSentDateFormatted = inter?.sentAt
    ? new Date(inter.sentAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : 'recently';
  const lastPref =
    inter?.prefaceSummary || 'our homeowner mortgage protection rate options review';
  const touchNum = String(inter ? (inter.touchNumber || 1) + 1 : 1);

  return String(text || '')
    .replace(/\{\{homeAddress\}\}/g, homeAddr)
    .replace(/\{\{address\}\}/g, homeAddr)
    .replace(/\{\{companyName\}\}/g, homeAddr)
    .replace(/\{\{company\}\}/g, homeAddr)
    .replace(/\{\{contactName\}\}/g, contact)
    .replace(/\{\{name\}\}/g, contact)
    .replace(/\{\{city\}\}/g, city)
    .replace(/\{\{county\}\}/g, county)
    .replace(/\{\{state\}\}/g, state)
    .replace(/\{\{zipCode\}\}/g, zip)
    .replace(/\{\{lastCategory\}\}/g, lastCat)
    .replace(/\{\{lastSentDate\}\}/g, lastSentDateFormatted)
    .replace(/\{\{lastPreface\}\}/g, lastPref)
    .replace(/\{\{touchNumber\}\}/g, touchNum);
}
export function renderJhnEmailHtml(
  lead: any,
  template: Record<string, any> = {},
  options?: {
    assetBase?: string;
    unsubscribeUrl?: string;
    lastInteraction?: Record<string, any> | null;
  }
): { html: string; text: string; subject: string } {
  const assetBase = (options?.assetBase || 'https://bc.jhnfinance.net').replace(/\/+$/, '');
  const lastInter = options?.lastInteraction || null;
  const recipientEmail = extractCanonicalEmail(lead?.primaryContact?.email || lead?.email || '');
  const unsubUrl =
    options?.unsubscribeUrl ||
    `${getSubscriptionPortalBaseUrl()}${recipientEmail ? `?email=${encodeURIComponent(recipientEmail)}` : ''}`;

  const subj = resolveMergeTags(
    template.subject || 'Making the Right Move for Your Home This Season | JHN Finance',
    lead,
    lastInter
  );

  if (typeof template.htmlBody === 'string' && template.htmlBody.trim().length > 40) {
    const mergedHtml = resolveMergeTags(template.htmlBody, lead, lastInter);
    return {
      subject: subj,
      html: mergedHtml,
      text: `${subj}\n\nUnsubscribe: ${unsubUrl}`,
    };
  }

  const headline = resolveMergeTags(
    template.headline || 'For New Homeowners...',
    lead,
    lastInter
  );
  const intro = resolveMergeTags(template.introParagraph || '', lead, lastInter);

  const b1Title = resolveMergeTags(
    template.bullet1Title || '❌ The Bank Gets Paid First, Heirs Receive Zero:',
    lead,
    lastInter
  );
  const b1 = resolveMergeTags(
    template.bullet1Text ||
      'The bank gets paid first, your household may not see any shares at all. There is just enough to cover the mortgage payment (not including additional interest or expense).',
    lead,
    lastInter
  );
  const b2Title = resolveMergeTags(
    template.bullet2Title || '❌ If Anything Rains On Your Parade:',
    lead,
    lastInter
  );
  const b2 = resolveMergeTags(
    template.bullet2Text ||
      'Anything can happen. Life is full of surprises. The best kind of safety is preparation.',
    lead,
    lastInter
  );
  const b3Title = resolveMergeTags(
    template.bullet3Title || '✔️ Direct Household Ownership:',
    lead,
    lastInter
  );
  const b3 = resolveMergeTags(
    template.bullet3Text ||
      "Your loan amounts may have been paid in on contract, and there's not a thing anyone can do to stop it, and heirs keep 100% of the principal and interest value.",
    lead,
    lastInter
  );
  const b4Title = resolveMergeTags(
    template.bullet4Title || '✔️ Quick Execution & Advancements:',
    lead,
    lastInter
  );
  const b4 = resolveMergeTags(
    template.bullet4Text ||
      'We have price points that borrow tech advancements other Minnesota agencies simply cannot touch. On top of that, plans are deeply monitored and evaluated in suitability and truth. All plans come with 0 hidden agencies or broker fees. Set your estimations, get your strategy professionally audited in 24-48 hours behind the scenes.',
    lead,
    lastInter
  );

  const ctaUrl = template.ctaUrl || 'https://exchange.jhnfinance.net/mortgage';
  const bottomBtnText = resolveMergeTags(
    template.bottomButtonText || template.ctaText || 'Review Your Hennepin County Rate Options',
    lead,
    lastInter
  );

  const showBanner1 = template.includeBanner1 !== false;
  const showBanner2 = template.includeBanner2 !== false;
  const banner1Src = showBanner1
    ? resolveAssetUrl(template.banner1Url, '/images/mortgage-protection-1.jpg', assetBase)
    : '';
  const banner2Src = showBanner2
    ? resolveAssetUrl(template.banner2Url, '/images/mortgage-protection-2.jpg', assetBase)
    : '';

  const html = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>${subj}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a; line-height: 1.5; -webkit-text-size-adjust: 100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="background-color: #ffffff; width: 100%; margin: 0; padding: 18px 0 32px 0;">
    <tr>
      <td align="center" style="padding: 0 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="max-width: 560px; width: 100%; margin: 0 auto; background-color: #ffffff;">
          
          ${
            showBanner1 && banner1Src
              ? `<!-- 1. Top Marketing Banner Graphic -->
          <tr>
            <td align="center" style="padding: 0 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner1Src}" alt="JHN Finance Marketing Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>`
              : ''
          }

          <!-- 2. Centered Headline & Divider -->
          <tr>
            <td align="center" style="padding: 2px 16px 6px 16px;">
              <h2 style="margin: 0 0 12px 0; font-size: 16px; font-weight: 700; color: #1e293b; text-align: center;">
                ${headline}
              </h2>
              ${
                intro
                  ? `<p style="margin: 0 auto 12px auto; font-size: 11.5px; color: #475569; text-align: center; max-width: 480px;">${intro}</p>`
                  : ''
              }
              <hr style="border: 0; border-top: 1px solid #cbd5e1; margin: 0 auto 14px auto; width: 92%;" />
            </td>
          </tr>

          <!-- 3. Four Centered Marketing Points (❌ / ❌ / ✔️ / ✔️) -->
          <tr>
            <td align="center" style="padding: 0 20px 10px 20px; text-align: center;">
              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">
                  ${b1Title}
                </div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">
                  ${b1}
                </div>
              </div>

              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">
                  ${b2Title}
                </div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">
                  ${b2}
                </div>
              </div>

              <div style="margin: 0 auto 10px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">
                  ${b3Title}
                </div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">
                  ${b3}
                </div>
              </div>

              <div style="margin: 0 auto 12px auto; max-width: 500px;">
                <div style="font-size: 11.5px; font-weight: 700; color: #0f172a; margin-bottom: 3px;">
                  ${b4Title}
                </div>
                <div style="font-size: 10.5px; color: #1e293b; line-height: 1.45;">
                  ${b4}
                </div>
              </div>
            </td>
          </tr>

          ${
            showBanner2 && banner2Src
              ? `<!-- 4. Second Marketing Banner Graphic -->
          <tr>
            <td align="center" style="padding: 4px 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner2Src}" alt="JHN Finance Secondary Marketing Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>`
              : ''
          }

          <!-- 5. Bottom Dark Navy Action Button -->
          <tr>
            <td align="center" style="padding: 2px 16px 14px 16px;">
              <a href="${ctaUrl}" target="_blank" style="display: inline-block; background-color: #1e1b4b; color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 700; padding: 7px 22px; border-radius: 4px; text-decoration: none; letter-spacing: 0.2px;">
                ${bottomBtnText}
              </a>
            </td>
          </tr>

          <!-- 6. Divider & Official JHN Finance Compliance Footer -->
          <tr>
            <td align="center" style="padding: 4px 20px 24px 20px; text-align: center;">
              <hr style="border: 0; border-top: 1px solid #cbd5e1; margin: 0 auto 18px auto; width: 92%;" />
              
              <div style="max-width: 500px; margin: 0 auto; font-size: 10px; color: #0f172a; line-height: 1.6; text-align: center;">
                <p style="margin: 0 0 8px 0; font-size: 11px; font-weight: 800; color: #0f172a;">
                  JHN FINANCE
                </p>
                <p style="margin: 0 0 4px 0;">Mailing Address:</p>
                <p style="margin: 0 0 4px 0;">PO Box 27503</p>
                <p style="margin: 0 0 6px 0;">Golden Valley, MN 55427</p>
                <p style="margin: 0 0 4px 0;">
                  <a href="tel:6122681231" style="color: #1d4ed8; text-decoration: underline;">(612) 268-1231</a>
                </p>
                <p style="margin: 0 0 6px 0;">
                  <a href="mailto:insurance@jhnflife.net" style="color: #1d4ed8; text-decoration: underline;">insurance@jhnflife.net</a>
                </p>
                <p style="margin: 0 0 14px 0;">
                  For the latest Performance Assessment, access <a href="https://web.ambest.com/home" target="_blank" style="color: #1d4ed8; text-decoration: underline;">www.ambest.com</a>.
                </p>

                <p style="margin: 0 0 14px 0;">
                  Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is a registered with the National Insurance Producer Registry (NIPR) under National Producer Number: 20403215. Consumers may independently verify our nationwide licensing status, active carrier appointments, and lines of authority by searching our NPN on the <a href="https://nipr.com/help/help-articles/find-a-national-producer-number-npn-" target="_blank" style="color: #1d4ed8; text-decoration: underline;">NIPR Producer Lookup Tool</a>. NIPR is an independent database and does not endorse, sponsor, or guarantee the products or services of any registered producer.
                </p>

                <p style="margin: 0 0 14px 0;">
                  JHN Finance is an independent Minnesota-licensed resident agency under the <a href="https://mn.gov/commerce/licensing/license-lookup/" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minnesota Department of Commerce</a> [MN License Number: 40816854] and abides in truth and best interest of its clients and all policy evaluations comply with Minn. Stat. § 72A.2032 best interest obligations and care obligations. The reference to licensing is not an endorsement, sponsorship, or implied endorsement or sponsorship of the licensee or its products, by the State of Minnesota, the Department of Commerce, or any other state agency.
                </p>

                <p style="margin: 0 0 14px 0;">
                  Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is a Registered Non-Residential Agency in the state of Missouri [MO License Number: 40816854].
                </p>

                <p style="margin: 0 0 14px 0;">
                  Licensed Professional Consumer Protection Notice: “You should never accept insurance advice, policy recommendations, or plan enrollments from an unlicensed producer, agent, or corporate representative.”
                </p>

                <p style="margin: 0 0 14px 0;">
                  State Regulatory Statutory Notice (<a href="https://www.revisor.mn.gov/statutes/cite/60K.32" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minn. Stat. § 60K.32</a>): Under Minnesota law (<a href="https://www.revisor.mn.gov/statutes/cite/60K.32" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minn. Stat. § 60K.32</a>), no individual may sell, solicit, or negotiate insurance in the State of Minnesota unless they hold an active Insurance Producer license issued by the Minnesota Department of Commerce for the specific line of authority. Acting or assuming to act as an insurance producer without an active license is a gross misdemeanor under state statute. JHN Finance operates as a fully licensed, independent insurance brokerage. All client guidance, plan analyses, and policy enrollments are conducted exclusively by state-credentialed insurance producers.
                </p>

                <p style="margin: 0 0 14px 0;">
                  JHN EXCLUSIVE™ Logo is the exclusive property Trademark of Jacob Hollingsworth Network Corporation in the state of Minnesota, and may not be used, distributed, or otherwise commercialized without the expressed written consent of Jacob Hollingsworth Network Corporation, or Jacob L. Hollingsworth.
                </p>

                <p style="margin: 0;">
                  <a href="${escapeHtml(unsubUrl)}" target="_blank" style="color: #334155; text-decoration: underline;">Unsubscribe</a>
                </p>
              </div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    headline,
    intro,
    `${b1Title}\n${b1}`,
    `${b2Title}\n${b2}`,
    `${b3Title}\n${b3}`,
    `${b4Title}\n${b4}`,
    `${bottomBtnText}: ${ctaUrl}`,
    '---',
    'JHN FINANCE • PO Box 27503, Golden Valley, MN 55427 • (612) 268-1231 • insurance@jhnflife.net',
    'NIPR NPN: 20403215 • MN License: 40816854 • MO License: 40816854',
    `Unsubscribe: ${unsubUrl}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { html, text, subject: subj };
}

export function renderB2cOtpEmailHtml(code: string): { html: string; text: string } {
  const text = `Your JHN Finance B2C Intelligence Terminal access code is: ${code}\n\nThis code expires in 10 minutes.\n\nIf you did not request this, please disregard.`;
  const html = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
    <h2 style="color: #0f172a; margin-top: 0; font-size: 20px;">JHN Finance Intelligence Terminal</h2>
    <p style="color: #475569; font-size: 14px;">Here is your single-use verification code to authenticate your session:</p>
    <div style="background-color: #f7fee7; border: 1.5px solid #65a30d; border-radius: 12px; padding: 18px; text-align: center; margin: 24px 0;">
      <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #365314; font-family: monospace;">${escapeHtml(code)}</span>
    </div>
    <p style="color: #64748b; font-size: 12px; margin-bottom: 4px;">This code will expire in <strong>10 minutes</strong>.</p>
    <p style="color: #94a3b8; font-size: 11px; margin-top: 20px; border-top: 1px solid #f1f5f9; padding-top: 12px;">Protected by JHN Finance Enterprise Security • Zero API Key Exposure</p>
  </div>`;
  return { html, text };
}

export function renderUnsubscribeHtmlPage(
  email: string,
  success: boolean,
  portalUrl = 'https://jhnfinance.net/subscriptions'
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Subscription Preferences • JHN Finance</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;padding:20px;">
  <div style="max-width:480px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:20px;padding:34px 28px;text-align:center;box-shadow:0 20px 50px rgba(15,23,42,0.08);">
    <div style="font-size:11px;font-weight:800;letter-spacing:2px;color:#65a30d;text-transform:uppercase;margin-bottom:10px;">
      JHN FINANCE SUBSCRIPTIONS
    </div>
    <h1 style="font-size:22px;margin:0 0 12px 0;color:#0f172a;">
      ${success ? 'You Are Unsubscribed' : 'Manage Your Subscription'}
    </h1>
    <p style="font-size:14px;line-height:1.6;color:#475569;margin:0 0 22px 0;">
      ${
        success
          ? `<strong>${escapeHtml(email)}</strong> has been removed from future JHN Finance email dispatches.`
          : 'Please confirm your email preferences on the official JHN Finance subscriptions portal.'
      }
    </p>
    ${
      portalUrl
        ? `<div style="margin-bottom:24px;">
            <a href="${escapeHtml(portalUrl)}" style="display:inline-block;padding:11px 24px;border-radius:10px;background:#0f172a;color:#ffffff;font-size:12px;font-weight:800;text-decoration:none;letter-spacing:0.4px;">
              Return to jhnfinance.net/subscriptions
            </a>
          </div>`
        : ''
    }
    <div style="font-size:11px;line-height:1.6;color:#64748b;border-top:1px solid #e2e8f0;padding-top:16px;">
      <div><strong>JHN FINANCE</strong> &nbsp;·&nbsp; PO Box 27503, Golden Valley, MN 55427</div>
      <div style="margin-top:4px;">(612) 268-1231 &nbsp;·&nbsp; insurance@jhnflife.net</div>
      <div style="margin-top:6px;font-size:10px;color:#94a3b8;">Jacob Hollingsworth Network Corporation, DBA JHN FINANCE · NIPR NPN: 20403215 · MN License: 40816854 · MO License: 40816854</div>
    </div>
  </div>
</body>
</html>`;
}

// Google-Layout 1-to-1 Inbox Reply Renderer styled strictly in B2C JHN Finance colors (White / Slate-900 / Lime-600 / Navy-950)
export function renderJhnFinanceReplyHtml(input: {
  subject: string;
  bodyText: string;
  senderName?: string;
  recipientEmail?: string;
  unsubscribeUrl?: string;
  includeUnsubscribe?: boolean;
  publicBaseUrl?: string;
  layout?: ReplyLayoutConfig;
}): { html: string; text: string } {
  const { subject, bodyText, senderName, layout } = input;
  const style = layout?.layoutStyle || 'google-editorial';
  const headline = String(layout?.headline || '').trim();
  const calloutText = String(layout?.calloutText || '').trim();
  const rawBanner = String(layout?.bannerUrl || '').trim();
  const publicBase = (input.publicBaseUrl || 'https://bc.jhnfinance.net').replace(/\/+$/, '');
  const bannerSrc =
    rawBanner && rawBanner.startsWith('/') ? `${publicBase}${rawBanner}` : rawBanner;

  const showUnsubscribe =
    input.includeUnsubscribe !== false && layout?.includeUnsubscribe !== false;
  const resolvedUnsubUrl =
    input.unsubscribeUrl ||
    `${getSubscriptionPortalBaseUrl()}${
      input.recipientEmail ? `?email=${encodeURIComponent(input.recipientEmail)}` : ''
    }`;
  const safeUnsubUrl = escapeHtml(resolvedUnsubUrl);

  const signature = String(
    layout?.signature ?? senderName ?? 'Jacob Hollingsworth · JHN Finance'
  ).trim();
  const buttons = (Array.isArray(layout?.buttons) ? layout!.buttons : []).filter(
    (b) => b && String(b.label || '').trim() && String(b.url || '').trim()
  );

  const renderParagraphs = (textColor: string) =>
    String(bodyText || '')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map(
        (p) =>
          `<p style="margin:0 0 16px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.68;color:${textColor};">${escapeHtml(
            p
          ).replace(/\n/g, '<br />')}</p>`
      )
      .join('');

  const textFallback = [
    headline,
    bodyText,
    calloutText,
    ...buttons.map((b) => `${b.label.trim()}: ${b.url.trim()}`),
    signature ? `— ${signature}` : '',
    '---',
    'JHN FINANCE · PO Box 27503, Golden Valley, MN 55427 · (612) 268-1231 · insurance@jhnflife.net',
    'NIPR NPN: 20403215 · MN License: 40816854 · MO License: 40816854',
    showUnsubscribe ? `Unsubscribe: ${resolvedUnsubUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  // 1. Direct Note (Clean 1-to-1 personal broker reply)
  if (style === 'direct-note') {
    const btnHtml = buttons.length
      ? `<div style="margin:22px 0 18px 0;">${buttons
          .map((b) => {
            const primary = b.variant !== 'secondary';
            return `<a href="${escapeHtml(
              b.url.trim()
            )}" target="_blank" style="display:inline-block;margin:0 10px 10px 0;padding:11px 22px;border-radius:6px;background-color:${
              primary ? '#1e1b4b' : '#f1f5f9'
            };color:${primary ? '#ffffff' : '#0f172a'};border:1px solid ${
              primary ? '#1e1b4b' : '#cbd5e1'
            };font-size:13px;font-weight:700;text-decoration:none;">${escapeHtml(
              b.label.trim()
            )}</a>`;
          })
          .join('')}</div>`
      : '';

    return {
      text: textFallback,
      html: `<!DOCTYPE html><html><head><meta charset="UTF-8" /><title>${escapeHtml(
        subject
      )}</title></head><body style="margin:0;padding:20px;background:#ffffff;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
        <div style="max-width:600px;">
          ${
            headline
              ? `<h2 style="margin:0 0 14px 0;font-size:19px;color:#0f172a;">${escapeHtml(
                  headline
                )}</h2>`
              : ''
          }
          ${renderParagraphs('#1e293b')}
          ${
            calloutText
              ? `<div style="margin:16px 0;padding:14px 16px;background:#f7fee7;border-left:3px solid #65a30d;color:#1e293b;font-size:14px;line-height:1.6;">${escapeHtml(
                  calloutText
                ).replace(/\n/g, '<br />')}</div>`
              : ''
          }
          ${btnHtml}
          ${
            signature
              ? `<p style="margin:20px 0 0 0;font-size:14px;font-weight:700;color:#0f172a;">${escapeHtml(
                  signature
                )}</p>`
              : ''
          }
          <div style="margin-top:28px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.6;color:#64748b;">
            <div><strong>JHN FINANCE</strong> &middot; PO Box 27503, Golden Valley, MN 55427 &middot; (612) 268-1231</div>
            <div>NIPR NPN: 20403215 &middot; MN License: 40816854 &middot; MO License: 40816854</div>
            ${
              showUnsubscribe
                ? `<div style="margin-top:8px;"><a href="${safeUnsubUrl}" target="_blank" style="color:#475569;font-weight:600;text-decoration:underline;">Unsubscribe</a></div>`
                : ''
            }
          </div>
        </div>
      </body></html>`,
    };
  }

  // 2. Dark Slate Executive Card ('universe-signature') or Crisp White Google Editorial ('google-editorial')
  const isDarkCard = style === 'universe-signature';
  const outerBg = isDarkCard ? '#0f172a' : '#f1f5f9';
  const cardBg = isDarkCard ? '#0f172a' : '#ffffff';
  const borderCol = isDarkCard ? '#334155' : '#e2e8f0';
  const bodyColor = isDarkCard ? '#e2e8f0' : '#334155';
  const titleColor = isDarkCard ? '#ffffff' : '#0f172a';
  const accentBar = '#65a30d';
  const primaryBtnBg = isDarkCard ? '#65a30d' : '#1e1b4b';

  const btnsHtml = buttons.length
    ? `<tr><td align="left" style="padding:6px 36px 28px 36px;">
        ${buttons
          .map((b) => {
            const primary = b.variant !== 'secondary';
            return `<a href="${escapeHtml(
              b.url.trim()
            )}" target="_blank" style="display:inline-block;margin:0 10px 10px 0;padding:12px 26px;background-color:${
              primary ? primaryBtnBg : 'transparent'
            };color:${
              primary ? '#ffffff' : titleColor
            };border:1.5px solid ${
              primary ? primaryBtnBg : borderCol
            };border-radius:8px;font-size:13px;font-weight:700;text-decoration:none;">${escapeHtml(
              b.label.trim()
            )}</a>`;
          })
          .join('')}
      </td></tr>`
    : '';

  return {
    text: textFallback,
    html: `<!DOCTYPE html><html><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /><title>${escapeHtml(
      subject
    )}</title></head><body style="margin:0;padding:0;background-color:${outerBg};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${outerBg}" style="background-color:${outerBg};padding:28px 12px;">
        <tr><td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" bgcolor="${cardBg}" style="width:100%;max-width:600px;background-color:${cardBg};border:1px solid ${borderCol};border-radius:14px;overflow:hidden;box-shadow:0 4px 20px rgba(15,23,42,0.08);">
            <tr><td bgcolor="${accentBar}" style="height:5px;line-height:5px;font-size:0;background-color:${accentBar};">&nbsp;</td></tr>
            ${
              bannerSrc
                ? `<tr><td style="padding:0;line-height:0;font-size:0;"><img src="${escapeHtml(
                    bannerSrc
                  )}" alt="JHN Finance Graphic" width="600" style="width:100%;max-width:600px;height:auto;display:block;border:0;" /></td></tr>`
                : ''
            }
            <tr><td style="padding:32px 36px 16px 36px;">
              <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:800;letter-spacing:1.6px;text-transform:uppercase;color:${accentBar};margin-bottom:10px;">
                JHN FINANCE &middot; CLIENT ADVISORY
              </div>
              ${
                headline
                  ? `<h1 style="margin:0 0 18px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:23px;line-height:1.3;color:${titleColor};font-weight:800;">${escapeHtml(
                      headline
                    )}</h1>`
                  : ''
              }
              ${renderParagraphs(bodyColor)}
              ${
                calloutText
                  ? `<div style="margin:18px 0;padding:16px 18px;background-color:${
                      isDarkCard ? '#1e293b' : '#f7fee7'
                    };border:1px solid ${
                      isDarkCard ? '#334155' : '#bef264'
                    };border-left:4px solid ${accentBar};border-radius:8px;font-size:14px;line-height:1.65;color:${titleColor};">${escapeHtml(
                      calloutText
                    ).replace(/\n/g, '<br />')}</div>`
                  : ''
              }
            </td></tr>
            ${btnsHtml}
            ${
              signature
                ? `<tr><td style="padding:0 36px 28px 36px;">
                    <div style="padding-top:16px;border-top:1px solid ${borderCol};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13.5px;font-weight:700;color:${titleColor};">
                      ${escapeHtml(signature)}
                    </div>
                  </td></tr>`
                : ''
            }
            <tr><td align="center" bgcolor="${
              isDarkCard ? '#020617' : '#f8fafc'
            }" style="padding:24px 28px 28px 28px;background-color:${
              isDarkCard ? '#020617' : '#f8fafc'
            };border-top:1px solid ${borderCol};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;line-height:1.65;color:#64748b;text-align:center;">
              <div><strong>JHN FINANCE</strong> &middot; PO Box 27503, Golden Valley, MN 55427</div>
              <div style="margin-top:4px;">(612) 268-1231 &middot; <a href="mailto:insurance@jhnflife.net" style="color:#64748b;text-decoration:none;">insurance@jhnflife.net</a></div>
              <div style="margin-top:6px;font-size:10.5px;color:#94a3b8;">Jacob Hollingsworth Network Corporation, DBA JHN FINANCE &middot; NIPR NPN: 20403215 &middot; MN License: 40816854 &middot; MO License: 40816854</div>
              ${
                showUnsubscribe
                  ? `<div style="margin-top:14px;"><a href="${safeUnsubUrl}" target="_blank" style="display:inline-block;padding:7px 20px;background-color:${
                      isDarkCard ? '#0f172a' : '#ffffff'
                    };border:1px solid ${borderCol};border-radius:6px;font-size:11px;font-weight:700;color:${
                      isDarkCard ? '#cbd5e1' : '#475569'
                    };text-decoration:none;">Unsubscribe</a></div>`
                  : ''
              }
            </td></tr>
          </table>
        </td></tr>
      </table>
    </body></html>`,
  };
}

export function renderExchangeApplicantHtml(params: {
  fullName: string;
  carrier: string;
  referenceNumber?: string;
  screeningUrl: string;
  flyerUrl?: string;
  unsubscribeUrl?: string;
}): string {
  const flyerSrc =
    params.flyerUrl || 'https://underwriting.jhnfinance.net/images/lifestyle-id-flyer.jpg';
  const unsub = params.unsubscribeUrl || 'https://jhnfinance.net/subscriptions';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f4f5;padding:20px 10px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
          <tr>
            <td align="center" style="padding:0;">
              <a href="${escapeHtml(params.screeningUrl)}" target="_blank" style="display:block;text-decoration:none;">
                <img src="${escapeHtml(flyerSrc)}" alt="JHN Finance — Complete Your Lifestyle I.D." width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;" />
              </a>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:28px 28px 32px 28px;text-align:center;">
              <div style="font-size:16px;font-weight:700;color:#1e293b;margin-bottom:14px;">
                Finalization Step-by-Step
              </div>
              <div style="font-size:20px;font-weight:800;font-style:italic;color:#0f172a;line-height:1.4;margin-bottom:22px;">
                ${escapeHtml(params.fullName)} Your request for ${escapeHtml(params.carrier)} has been received.
              </div>
              <a href="${escapeHtml(params.screeningUrl)}" target="_blank" style="display:inline-block;background-color:#262626;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 36px;border-radius:8px;letter-spacing:0.2px;">
                Complete Final Steps
              </a>
              ${
                params.referenceNumber
                  ? `<div style="margin-top:16px;font-size:11px;color:#64748b;">Application Reference: <strong>${escapeHtml(
                      params.referenceNumber
                    )}</strong></div>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:4px 20px 28px 20px;text-align:center;">
              <hr style="border:0;border-top:1px solid #cbd5e1;margin:0 auto 18px auto;width:92%;" />
              <div style="max-width:500px;margin:0 auto;font-size:10px;color:#0f172a;line-height:1.6;text-align:center;">
                <p style="margin:0 0 8px 0;font-size:11px;font-weight:800;color:#0f172a;">JHN FINANCE</p>
                <p style="margin:0 0 4px 0;">Mailing Address: PO Box 27503, Golden Valley, MN 55427</p>
                <p style="margin:0 0 4px 0;"><a href="tel:6122681231" style="color:#1d4ed8;text-decoration:underline;">(612) 268-1231</a> &middot; <a href="mailto:insurance@jhnflife.net" style="color:#1d4ed8;text-decoration:underline;">insurance@jhnflife.net</a></p>
                <p style="margin:0 0 12px 0;">Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is registered with NIPR under NPN: 20403215 &middot; MN License Number: 40816854 (Minn. Stat. &sect; 72A.2032 &amp; &sect; 60K.32) &middot; MO License Number: 3003313411.</p>
                <p style="margin:6px 0 0 0;"><a href="${escapeHtml(unsub)}" target="_blank" style="color:#334155;text-decoration:underline;">Unsubscribe</a></p>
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

export function renderExchangeBrokerAlertHtml(params: {
  sourceApp: string;
  fullName: string;
  applicantPhone: string;
  recipientEmail: string;
  planType: string;
  carrier: string;
  estimateMonthly?: string | number | null;
  referenceNumber?: string;
  screeningUrl?: string;
  brokerOnly?: boolean;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:20px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
    <div style="background:#0f172a;color:#ffffff;padding:18px 24px;">
      <div style="font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#94a3b8;font-weight:700;">JHN Finance • ${escapeHtml(params.sourceApp)}</div>
      <div style="font-size:18px;font-weight:800;margin-top:4px;">New Submission: ${escapeHtml(params.fullName)}</div>
    </div>
    <div style="padding:22px 24px;font-size:14px;color:#1e293b;line-height:1.7;">
      <table role="presentation" width="100%" cellpadding="6" cellspacing="0" border="0" style="border-collapse:collapse;">
        <tr><td style="font-weight:700;color:#475569;width:150px;">Source App:</td><td style="font-weight:700;color:#4f46e5;">${escapeHtml(params.sourceApp)}</td></tr>
        <tr><td style="font-weight:700;color:#475569;">Lead Name:</td><td style="font-weight:700;color:#0f172a;">${escapeHtml(params.fullName)}</td></tr>
        <tr><td style="font-weight:700;color:#475569;">Phone Number:</td><td><a href="tel:${escapeHtml(params.applicantPhone.replace(/[^+\d]/g, ''))}" style="color:#1d4ed8;text-decoration:none;font-weight:600;">${escapeHtml(params.applicantPhone)}</a></td></tr>
        <tr><td style="font-weight:700;color:#475569;">Email Address:</td><td>${
          params.recipientEmail
            ? `<a href="mailto:${escapeHtml(params.recipientEmail)}" style="color:#1d4ed8;text-decoration:none;font-weight:600;">${escapeHtml(params.recipientEmail)}</a>`
            : 'Not provided'
        }</td></tr>
        <tr><td style="font-weight:700;color:#475569;">Plan Type:</td><td style="font-weight:600;">${escapeHtml(params.planType)}</td></tr>
        <tr><td style="font-weight:700;color:#475569;">Carrier / Org:</td><td>${escapeHtml(params.carrier)}${
          params.estimateMonthly ? ` (Est. $${escapeHtml(String(params.estimateMonthly))}/mo)` : ''
        }</td></tr>
        ${
          params.referenceNumber
            ? `<tr><td style="font-weight:700;color:#475569;">Reference ID:</td><td style="font-family:monospace;font-weight:700;">${escapeHtml(params.referenceNumber)}</td></tr>`
            : ''
        }
      </table>
      ${
        !params.brokerOnly && params.screeningUrl
          ? `<div style="margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:12px;color:#475569;">
              Custom Screening Link Sent to Lead:<br/>
              <a href="${escapeHtml(params.screeningUrl)}" target="_blank" style="color:#1d4ed8;word-break:break-all;">${escapeHtml(params.screeningUrl)}</a>
            </div>`
          : ''
      }
    </div>
  </div>
</body>
</html>`;
}

export function renderBrokerMessageAlertHtml(params: {
  clientName: string;
  brokerName: string;
  portalUrl: string;
  messagePreview?: string;
  referenceId?: string;
  unsubscribeUrl?: string;
}): string {
  const clientName = escapeHtml(params.clientName || 'Valued Client');
  const brokerName = escapeHtml(params.brokerName || 'Your JHN Finance Broker');
  const portalUrl = escapeHtml(
    params.portalUrl || 'https://jhnfinance.net/your-jhn-finance/portal'
  );
  const unsub = escapeHtml(params.unsubscribeUrl || 'https://jhnfinance.net/subscriptions');
  const refId = escapeHtml(
    params.referenceId || `JHN-MSG-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`
  );
  const previewBlock = params.messagePreview
    ? `<div style="margin:18px auto 22px auto;max-width:460px;padding:13px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-left:3px solid #4f46e5;border-radius:8px;font-size:13.5px;color:#334155;line-height:1.6;text-align:left;">
        ${escapeHtml(params.messagePreview)}
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>New Secure Message — Your JHN Finance</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="background-color:#ffffff;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">

          <!-- Signature JHN Finance Header Row -->
          <tr>
            <td style="padding:20px 28px 16px 28px;border-bottom:1px solid #e2e8f0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" style="font-size:14px;font-weight:800;color:#0f172a;letter-spacing:-0.1px;">
                    JHN Finance | Simple Plan Solutions
                  </td>
                  <td align="right" style="font-size:11.5px;font-weight:600;color:#64748b;">
                    Status: Confidential
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Centered Your JHN Finance Secure Portal Message Body -->
          <tr>
            <td align="center" style="padding:28px 28px 24px 28px;text-align:center;">
              <div style="display:inline-block;padding:4px 12px;border-radius:999px;background-color:#f1f5f9;border:1px solid #e2e8f0;font-size:10.5px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#4f46e5;margin-bottom:14px;">
                Your JHN Finance &middot; Secure Client Portal
              </div>

              <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:800;color:#0f172a;line-height:1.3;text-align:center;">
                New Secure Message from Your Broker
              </h1>

              <p style="margin:0 auto 10px auto;max-width:480px;font-size:15px;font-weight:700;color:#0f172a;text-align:center;">
                Hi ${clientName},
              </p>

              <p style="margin:0 auto 18px auto;max-width:480px;font-size:14.5px;line-height:1.65;color:#334155;text-align:center;">
                <strong>Please Check Your JHN Finance Portal.</strong> ${brokerName} has left a new secure message in your <strong>Your JHN Finance</strong> account.
              </p>

              ${previewBlock}

              <div style="margin:24px 0 16px 0;text-align:center;">
                <a href="${portalUrl}" target="_blank" style="display:inline-block;background-color:#4f46e5;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;padding:13px 32px;border-radius:999px;letter-spacing:0.2px;">
                  Sign In to Your JHN Finance Portal &rarr;
                </a>
              </div>

              <p style="margin:0 auto 22px auto;max-width:460px;font-size:12px;line-height:1.6;color:#64748b;text-align:center;">
                Use the button above to sign in directly to your <strong>Your JHN Finance</strong> portal and read or reply to your broker securely.
              </p>

              <!-- Direct Line & Reference ID Block (Matches Your JHN Finance Standard) -->
              <div style="margin:0 auto;max-width:480px;padding-top:18px;border-top:1px solid #e2e8f0;text-align:center;">
                <p style="margin:0 0 6px 0;font-size:12px;color:#475569;">
                  If you need immediate assistance, contact our office directly:
                </p>
                <p style="margin:0 0 10px 0;font-size:14px;font-weight:800;color:#0f172a;">
                  Main Line: <a href="tel:6122681231" style="color:#0f172a;text-decoration:none;">(612) 268-1231</a>
                </p>
                <p style="margin:0 0 10px 0;font-size:11px;color:#94a3b8;">
                  Reference ID: ${refId}
                </p>
                <p style="margin:0;font-size:10.5px;line-height:1.5;color:#94a3b8;">
                  Please note that unsubscribing from email may disable Your JHN Finance portal notifications until subscription is requested again via Your JHN Finance or direct request.
                </p>
              </div>
            </td>
          </tr>

          <!-- Signature JHN Finance Centered Footer -->
          <tr>
            <td align="center" style="padding:20px 28px 26px 28px;border-top:1px solid #e2e8f0;background-color:#ffffff;text-align:center;">
              <div style="max-width:520px;margin:0 auto;font-size:10.5px;line-height:1.65;color:#64748b;text-align:center;">
                <p style="margin:0 0 12px 0;font-size:11px;font-weight:600;color:#475569;">
                  A+ Rated Better Business Bureau Company | Finance &amp; Commerce Featured
                </p>

                <p style="margin:0 0 10px 0;">
                  Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is a registered Agency with the National Insurance Producer Registry (NIPR) National Producer Number: 20403215.
                </p>

                <p style="margin:0 0 10px 0;">
                  Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is a Registered Residential Insurance Agency in the state of Minnesota and Non-Residential Agency in the state of Missouri. Minnesota License Number: 40816854. Missouri License Number: 3003313411.
                </p>

                <p style="margin:0 0 14px 0;">
                  JHN EXCLUSIVE&trade; Logo is the exclusive property Trademark of Jacob Hollingsworth Network Corporation in the state of Minnesota, and may not be used, distributed, or otherwise commercialized without the expressed written consent of Jacob Hollingsworth Network Corporation, or Jacob L. Hollingsworth.
                </p>

                <p style="margin:0;">
                  <a href="${unsub}" target="_blank" style="color:#4f46e5;text-decoration:underline;font-weight:600;">Unsubscribe</a>
                </p>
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
// RAW RFC 5322 MIME BUILDER (USED WHEN OUTBOUND REPLY HAS FILE ATTACHMENTS)
// ============================================================================
function foldBase64(b64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function encodeUtf8Base64(text: string): string {
  return uint8ArrayToBase64(new TextEncoder().encode(text));
}

function buildRawMimeMessage(params: {
  fromHeader: string;
  to: string;
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  extraHeaders: Array<{ Name: string; Value: string }>;
  attachments: OutboundAttachment[];
}): string {
  const mixedBoundary = `jhn_mixed_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const altBoundary = `jhn_alt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const cleanSubjectB64 = encodeUtf8Base64(params.subject);

  const headerLines = [
    `From: ${params.fromHeader}`,
    `To: ${params.to}`,
    `Reply-To: ${params.replyTo}`,
    `Subject: =?UTF-8?B?${cleanSubjectB64}?=`,
    'MIME-Version: 1.0',
    ...params.extraHeaders.map((h) => `${h.Name}: ${h.Value}`),
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
  ];

  const sections: string[] = [
    `--${mixedBoundary}\r\nContent-Type: multipart/alternative; boundary="${altBoundary}"\r\n\r\n` +
      `--${altBoundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${foldBase64(
        encodeUtf8Base64(params.text || params.subject)
      )}\r\n` +
      `--${altBoundary}\r\nContent-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${foldBase64(
        encodeUtf8Base64(params.html)
      )}\r\n` +
      `--${altBoundary}--`,
  ];

  for (const att of params.attachments) {
    const safeName = att.filename.replace(/["\r\n]/g, '_') || 'attachment.bin';
    const ct = att.contentType || 'application/octet-stream';
    const b64 = foldBase64(uint8ArrayToBase64(att.content));
    sections.push(
      `--${mixedBoundary}\r\n` +
        `Content-Type: ${ct}; name="${safeName}"\r\n` +
        `Content-Disposition: attachment; filename="${safeName}"\r\n` +
        `Content-Transfer-Encoding: base64\r\n\r\n${b64}`
    );
  }

  sections.push(`--${mixedBoundary}--`);
  const fullMime = `${headerLines.join('\r\n')}\r\n\r\n${sections.join('\r\n')}\r\n`;
  return encodeUtf8Base64(fullMime);
}

// ============================================================================
// AMAZON SES V2 HTTPS TRANSPORT (aws4fetch — SIMPLE + RAW MIME)
// ============================================================================
export async function sendEmailViaSesV2(
  env: Env,
  params: {
    fromName: string;
    fromEmail: string;
    replyTo?: string;
    to: string;
    subject: string;
    html: string;
    text?: string;
    oneClickUnsubscribeUrl?: string;
    campaignId?: string;
    inReplyTo?: string;
    includeUnsubscribeHeaders?: boolean;
    allowTransactionalJhnFinanceDomain?: boolean;
    attachments?: OutboundAttachment[];
  }
): Promise<SesSendResult> {
  const bareRequestedFrom = extractCanonicalEmail(params.fromEmail);
  const safeFromEmail =
    params.allowTransactionalJhnFinanceDomain &&
    bareRequestedFrom &&
    /@jhnfinance\.net$/i.test(bareRequestedFrom)
      ? bareRequestedFrom
      : normalizeOfficialSenderEmail(params.fromEmail);

  const centralReplyTo = getJhnFinanceReplyTo(env);
  const explicitReplyTo = params.replyTo ? extractCanonicalEmail(params.replyTo) : '';
  const safeReplyTo =
    explicitReplyTo && explicitReplyTo.includes('@') ? explicitReplyTo : centralReplyTo;

  const cleanRecipient = extractCanonicalEmail(params.to);
  if (!cleanRecipient || !cleanRecipient.includes('@')) {
    return {
      ok: false,
      senderUsed: safeFromEmail,
      replyToUsed: safeReplyTo,
      error: 'Valid recipient email address is required.',
    };
  }

  if (!isSesConfigured(env)) {
    return {
      ok: false,
      senderUsed: safeFromEmail,
      replyToUsed: safeReplyTo,
      error: 'Missing AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY in jhn-finance-router secrets.',
    };
  }

  const region = getSesRegion(env);
  const aws = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID!.trim(),
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY!.trim(),
    service: 'ses',
    region,
    retries: 0,
  });

  const cleanDisplayName = params.fromName.replace(/["<>\r\n]/g, '').trim() || 'JHN Finance';
  const fromHeader = `"${cleanDisplayName}" <${safeFromEmail}>`;
  const oneClickUrl =
    params.oneClickUnsubscribeUrl ||
    (await buildOneClickApiUnsubscribeUrl(env, cleanRecipient));

  const extraHeaders: Array<{ Name: string; Value: string }> = [
    { Name: 'X-JHN-Brand', Value: 'jhnfinance' },
  ];

  if (params.campaignId) {
    extraHeaders.push({ Name: 'X-JHN-Campaign-Id', Value: params.campaignId });
  }

  if (params.includeUnsubscribeHeaders !== false) {
    extraHeaders.push(
      {
        Name: 'List-Unsubscribe',
        Value: `<${oneClickUrl}>, <mailto:${centralReplyTo}?subject=unsubscribe>`,
      },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }
    );
  }

  if (params.inReplyTo) {
    const cleanMsgId = params.inReplyTo.trim().startsWith('<')
      ? params.inReplyTo.trim()
      : `<${params.inReplyTo.trim().replace(/^<+|>+$/g, '')}>`;
    extraHeaders.push(
      { Name: 'In-Reply-To', Value: cleanMsgId },
      { Name: 'References', Value: cleanMsgId }
    );
  }

  const hasAttachments = Array.isArray(params.attachments) && params.attachments.length > 0;

  const payload: Record<string, any> = hasAttachments
    ? {
        FromEmailAddress: fromHeader,
        Destination: { ToAddresses: [cleanRecipient] },
        ReplyToAddresses: [safeReplyTo],
        Content: {
          Raw: {
            Data: buildRawMimeMessage({
              fromHeader,
              to: cleanRecipient,
              replyTo: safeReplyTo,
              subject: params.subject,
              html: params.html,
              text: params.text || params.subject,
              extraHeaders,
              attachments: params.attachments!,
            }),
          },
        },
      }
    : {
        FromEmailAddress: fromHeader,
        Destination: { ToAddresses: [cleanRecipient] },
        ReplyToAddresses: [safeReplyTo],
        Content: {
          Simple: {
            Subject: { Data: params.subject, Charset: 'UTF-8' },
            Body: {
              Html: { Data: params.html, Charset: 'UTF-8' },
              ...(params.text ? { Text: { Data: params.text, Charset: 'UTF-8' } } : {}),
            },
            Headers: extraHeaders,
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
      return {
        ok: false,
        senderUsed: safeFromEmail,
        replyToUsed: safeReplyTo,
        error: errMsg,
      };
    }

    return {
      ok: true,
      messageId: data?.MessageId,
      senderUsed: safeFromEmail,
      replyToUsed: safeReplyTo,
    };
  } catch (err: any) {
    return {
      ok: false,
      senderUsed: safeFromEmail,
      replyToUsed: safeReplyTo,
      error: err?.message || 'SES v2 HTTPS network failure',
    };
  }
}

// ============================================================================
// HIGH-LEVEL DISPATCHERS (CAMPAIGN MARKETING & 1-TO-1 INBOX REPLIES)
// ============================================================================
export async function dispatchB2cCampaignEmail(
  env: Env,
  options: {
    senderEmail: string;
    senderName?: string;
    recipientEmail: string;
    subject: string;
    html: string;
    text?: string;
    publicBaseUrl?: string;
    campaignId?: string;
    testerEmail?: string;
    resubscribeIfSuppressed?: boolean;
  }
): Promise<SesSendResult> {
  const cleanRecipient = extractCanonicalEmail(options.recipientEmail);
  const safeSender = normalizeOfficialSenderEmail(options.senderEmail);
  const centralReplyTo = getJhnFinanceReplyTo(env);

  if (!cleanRecipient) {
    return {
      ok: false,
      senderUsed: safeSender,
      replyToUsed: centralReplyTo,
      error: 'Missing recipient email address.',
    };
  }

  let resubscribed = false;
  let bypassedAsTester = false;

  if (options.resubscribeIfSuppressed) {
    await setRecipientSubscriptionSwitch(env, {
      email: cleanRecipient,
      subscribed: true,
      note: 'Resubscribed via outbound B2C dispatch switch',
    });
    await syncLeadSubscriptionStateInR2(env, cleanRecipient, true);
    resubscribed = true;
  } else {
    const supCheck = await isEmailSuppressed(env, cleanRecipient, {
      bypassForTesterEmail: options.testerEmail,
    });
    bypassedAsTester = Boolean(supCheck.bypassedAsTester);

    if (supCheck.suppressed) {
      const reason = supCheck.record?.reason || 'unsubscribe';
      return {
        ok: false,
        senderUsed: safeSender,
        replyToUsed: centralReplyTo,
        suppressed: true,
        error: `BLOCKED (Unsubscribe Pool - ${reason}): ${cleanRecipient} opted out of JHN Finance emails. Toggle the resubscribe switch to restore delivery.`,
      };
    }
  }

  const oneClickUrl = await buildOneClickApiUnsubscribeUrl(
    env,
    cleanRecipient,
    options.publicBaseUrl
  );

  const sent = await sendEmailViaSesV2(env, {
    fromName: options.senderName || 'Jacob Hollingsworth | JHN Finance',
    fromEmail: safeSender,
    replyTo: centralReplyTo,
    to: cleanRecipient,
    subject: options.subject,
    html: options.html,
    text: options.text,
    oneClickUnsubscribeUrl: oneClickUrl,
    campaignId: options.campaignId,
    includeUnsubscribeHeaders: true,
  });

  return {
    ...sent,
    resubscribed,
    bypassedAsTester,
  };
}

export async function sendInboxReplyViaSes(
  env: Env,
  payload: {
    fromEmail?: string;
    fromName?: string;
    to: string;
    subject: string;
    bodyText: string;
    bodyHtml?: string;
    layout?: ReplyLayoutConfig;
    includeUnsubscribe?: boolean;
    testerEmail?: string;
    resubscribeRecipient?: boolean;
    inReplyTo?: string;
    publicBaseUrl?: string;
    attachments?: OutboundAttachment[];
  }
): Promise<{ messageId?: string; senderUsed: string; resubscribed?: boolean }> {
  const cleanRecipient = extractCanonicalEmail(payload.to);
  if (!cleanRecipient) {
    throw new Error('Valid recipient email address is required.');
  }

  let resubscribed = false;
  if (payload.resubscribeRecipient || payload.layout?.resubscribeRecipient) {
    await setRecipientSubscriptionSwitch(env, {
      email: cleanRecipient,
      subscribed: true,
      note: 'Resubscribed via JHN Finance Inbox reply switch',
    });
    await syncLeadSubscriptionStateInR2(env, cleanRecipient, true);
    resubscribed = true;
  } else {
    const supCheck = await isEmailSuppressed(env, cleanRecipient, {
      bypassForTesterEmail: payload.testerEmail,
    });
    if (supCheck.suppressed) {
      const reason = supCheck.record?.reason || 'unsubscribe';
      throw new Error(
        `Blocked: ${cleanRecipient} is in the JHN Finance unsubscribe pool (${reason}). Toggle the resubscribe switch first to send email.`
      );
    }
  }

  const picked = await pickRotatedSender(env, {
    recipientEmail: cleanRecipient,
    preferredSenderEmail: payload.fromEmail,
    rotate: false,
  });
  const senderEmail = picked.sender?.email || normalizeOfficialSenderEmail(payload.fromEmail);
  const displayName = (payload.fromName || 'Jacob Hollingsworth | JHN Finance').trim();
  const includeUnsub =
    payload.includeUnsubscribe !== false && payload.layout?.includeUnsubscribe !== false;

  const unsubPortalUrl = await buildUnsubscribePortalUrl(env, cleanRecipient);
  const oneClickUrl = await buildOneClickApiUnsubscribeUrl(
    env,
    cleanRecipient,
    payload.publicBaseUrl
  );

  const rendered = payload.bodyHtml
    ? {
        html: payload.bodyHtml,
        text: payload.bodyText || payload.subject,
      }
    : renderJhnFinanceReplyHtml({
        subject: payload.subject,
        bodyText: payload.bodyText,
        senderName: displayName,
        recipientEmail: cleanRecipient,
        unsubscribeUrl: unsubPortalUrl,
        includeUnsubscribe: includeUnsub,
        publicBaseUrl: payload.publicBaseUrl,
        layout: payload.layout,
      });

  const sent = await sendEmailViaSesV2(env, {
    fromName: displayName,
    fromEmail: senderEmail,
    replyTo: getJhnFinanceReplyTo(env),
    to: cleanRecipient,
    subject: payload.subject,
    html: rendered.html,
    text: rendered.text,
    oneClickUnsubscribeUrl: oneClickUrl,
    inReplyTo: payload.inReplyTo,
    includeUnsubscribeHeaders: includeUnsub,
    attachments: payload.attachments,
  });

  if (!sent.ok) {
    throw new Error(sent.error || 'SES reply dispatch failed.');
  }

  return {
    messageId: sent.messageId,
    senderUsed: sent.senderUsed,
    resubscribed,
  };
}
