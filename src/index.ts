import {
  type Env,
  type SuppressionRecord,
  R2_KEYS,
  addSuppressedEmail,
  base64ToUint8Array,
  deleteR2Key,
  extractCanonicalEmail,
  getBinaryObject,
  getBucketDisplayName,
  getSubdomainSentToday,
  isEmailSuppressed,
  isR2Configured,
  listDeliveryReceipts,
  listObjectMeta,
  listSuppressedEmails,
  normalizeSesMessageId,
  putBinaryObject,
  readR2Json,
  recordDeliveryReceipt,
  recordDispatchedEmail24h,
  recordLeadInteractionInR2,
  setRecipientSubscriptionSwitch,
  syncLeadSubscriptionStateInR2,
  wasEmailSentWithin24h,
  writeR2Json,
} from './storage';
import {
  ALL_SENDERS,
  type OutboundAttachment,
  PRIMARY_AUTHORIZED_EMAIL,
  type SenderDefinition,
  buildOneClickApiUnsubscribeUrl,
  buildUnsubscribePortalUrl,
  dispatchB2cCampaignEmail,
  getAllConfiguredSenders,
  getDailyWarmupCap,
  getJhnFinanceReplyTo,
  getPublicAppBaseUrl,
  getSesRegion,
  getSubscriptionPortalBaseUrl,
  isLegacyJhnFinanceDomain,
  isSesConfigured,
  normalizeOfficialSenderEmail,
  pickRotatedSender,
  renderB2cOtpEmailHtml,
  renderBrokerMessageAlertHtml,
  renderExchangeApplicantHtml,
  renderExchangeBrokerAlertHtml,
  renderJhnEmailHtml,
  renderUnsubscribeHtmlPage,
  resolveMergeTags,
  sendEmailViaSesV2,
  sendInboxReplyViaSes,
  verifyUnsubscribeToken,
} from './mailer';
import {
  type ScheduledReplyPayload,
  getInboxRecordDirect,
  handleInboxRoutes,
  ingestRawMimeEmail,
  normalizePreferenceKey,
  recordSubscriptionPreferenceToInbox,
  saveInboxRecordDirect,
} from './inbox';

interface EmailLog {
  email: string;
  company: string;
  status: 'SUCCESS' | 'ERROR';
  message: string;
  senderUsed?: string;
  sesMessageId?: string;
  messageId?: string;
  timestamp: string;
}

interface ScheduledCampaign {
  id: string;
  kind?: 'CAMPAIGN_WAVE' | 'INBOX_REPLY';
  name: string;
  campaignTrack?: 'GENERAL' | 'FOLLOW_UP';
  scheduledTime: string;
  createdAt: string;
  updatedAt?: string;
  completedAt?: string;
  status: 'SCHEDULED' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
  testerEmail?: string;
  subdomainsOnly?: boolean;
  pinnedWaveSender?: boolean;
  template?: Record<string, any>;
  leads?: any[];
  inboxId?: string;
  replyPayload?: ScheduledReplyPayload;
  rawAttachments?: Array<{ filename: string; dataUrl: string; contentType?: string }>;
  totalRecipients: number;
  sentCount: number;
  logs: EmailLog[];
  error?: string;
}

interface WarmupMessageTemplate {
  id: number;
  subject: string;
  body: string;
  replyBody: string;
}

interface WarmupConfig {
  enabled: boolean;
  dailyLimitPerSender: number;
  intervalMinutes: number;
  enableReplies: boolean;
  activeSenders: string[];
  knownConfiguredSenders: string[];
  activeJunkers: string[];
  messages: WarmupMessageTemplate[];
  rotationCursor: number;
  senderCursor: number;
  junkerCursor: number;
  lastRunAt?: string;
}

interface WarmupLogEntry {
  id: string;
  timestamp: string;
  direction: 'SENDER_TO_JUNKER' | 'JUNKER_TO_SENDER';
  from: string;
  domain?: string;
  to: string;
  messageId: number;
  sesMessageId?: string;
  subject: string;
  status: 'SUCCESS' | 'ERROR';
  message: string;
}

interface WorkerInboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
}

const ALLOWED_SUBSCRIPTION_ORIGINS = new Set([
  'https://jhnfinance.net',
  'https://www.jhnfinance.net',
  'https://bc.jhnfinance.net',
  'https://exchange.jhnfinance.net',
  'https://underwriting.jhnfinance.net',
]);

const WARMUP_SEEDS = [
  { email: 'jlatimer94@yahoo.com', provider: 'Yahoo Mail' },
  { email: 'jhnexclusivenovels@gmail.com', provider: 'Gmail' },
  { email: 'fusionhahaha@gmail.com', provider: 'Gmail' },
  { email: 'jacobhollingsworth.net@gmail.com', provider: 'Gmail' },
];

const DEFAULT_WARMUP_MESSAGES: WarmupMessageTemplate[] = [
  {
    id: 1,
    subject: 'Quick check-in on this week’s schedule',
    body: 'Hi there,\n\nJust checking in to see how your week is shaping up. Let me know if Thursday afternoon still works to catch up on the notes we discussed.\n\nBest,\nJacob',
    replyBody:
      'Hey Jacob,\n\nThursday afternoon looks great on my end. I will have the notes ready before we connect. Talk soon!',
  },
  {
    id: 2,
    subject: 'Following up on the updated summary',
    body: 'Hello,\n\nWanted to make sure you received the updated summary from earlier. No rush at all—just reply whenever you have a spare minute to review.\n\nThanks,\nJacob',
    replyBody:
      'Got it, thanks for sending that over! Everything looks clear and well organized. I will follow up with any small edits tomorrow.',
  },
  {
    id: 3,
    subject: 'Coffee or quick call next week?',
    body: 'Hi,\n\nHope your week is going smoothly. Would you have 15 minutes next Tuesday or Wednesday morning for a quick sync?\n\nBest regards,\nJacob',
    replyBody:
      'Hi Jacob,\n\nTuesday morning works well for me. Let us aim for 10:00 AM if that is still open on your calendar.',
  },
  {
    id: 4,
    subject: 'Notes from our earlier conversation',
    body: 'Hello,\n\nThanks again for the helpful conversation earlier. I jotted down the key action items and wanted to keep this thread handy for reference.\n\nWarm regards,\nJacob',
    replyBody:
      'Appreciate you putting those action items together! Keeping everything in one thread makes it much easier to track.',
  },
  {
    id: 5,
    subject: 'Quick question about the upcoming timeline',
    body: 'Hi,\n\nBefore we finalize the calendar for next month, did you have any preferred dates we should block off?\n\nThanks,\nJacob',
    replyBody:
      'Hey Jacob,\n\nThe second week of the month is usually best on our side. Thanks for checking in ahead of time!',
  },
  {
    id: 6,
    subject: 'Checking in — hope all is well',
    body: 'Hello,\n\nJust wanted to say hello and see how everything has been going on your end this month. Let me know if there is anything I can help with.\n\nBest,\nJacob',
    replyBody:
      'Doing well over here, thanks for asking! Things have been busy in a good way. Hope everything is going great for you too.',
  },
  {
    id: 7,
    subject: 'Confirming contact details for our directory',
    body: 'Hi there,\n\nWe are doing a quick review of our internal contact directory this week. Just confirming this is still the best email address to reach you.\n\nThank you,\nJacob',
    replyBody:
      'Yes, this is still the best email to reach me directly. Thanks for keeping the directory up to date!',
  },
  {
    id: 8,
    subject: 'Sharing a quick update on next steps',
    body: 'Hello,\n\nEverything is moving along nicely on our side and we are right on track for the end of the week. I will send another brief update once we wrap up.\n\nBest,\nJacob',
    replyBody:
      'Sounds great—glad to hear everything is right on schedule. Looking forward to the next update.',
  },
  {
    id: 9,
    subject: 'Thoughts on the draft outline?',
    body: 'Hi,\n\nWhenever you get a chance, let me know your high-level thoughts on the outline we talked about. Happy to adjust anything before we move forward.\n\nRegards,\nJacob',
    replyBody:
      'I reviewed the outline and really like the direction. No major changes needed from my perspective—good to move forward!',
  },
  {
    id: 10,
    subject: 'Thanks again for your time today',
    body: 'Hello,\n\nJust a quick note to say thank you for making time earlier. Always appreciate the perspective and looking forward to staying in touch.\n\nBest,\nJacob',
    replyBody:
      'Likewise! Always great connecting with you. Have a wonderful rest of the week!',
  },
];

const hardStoppedCampaignIds = new Set<string>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================================================
// CORS, JSON & CALLER IDENTITY VERIFICATION HELPERS
// ============================================================================
function buildCorsHeaders(origin?: string | null): Record<string, string> {
  const allowOrigin =
    origin && ALLOWED_SUBSCRIPTION_ORIGINS.has(origin) ? origin : origin || '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-Webhook-Secret, X-Inbound-Secret, X-Router-Api-Key, X-Authenticated-Email',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(origin),
    },
  });
}

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (b64.length % 4)) % 4;
  return base64ToUint8Array(b64 + '='.repeat(pad));
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256HexStr(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function computeHmacBase64Url(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return uint8ArrayToBase64Url(new Uint8Array(sig));
}

function timingSafeStrEqual(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function resolveSessionSecrets(env: Env): Promise<string[]> {
  const secrets: string[] = [];
  if (env.SESSION_SECRET?.trim()) {
    secrets.push(env.SESSION_SECRET.trim());
  }
  const master =
    env.MASTER_PASSWORD?.trim() ||
    env.ADMIN_PASSWORD?.trim() ||
    env.JHN_MASTER_PASSWORD?.trim() ||
    'jhn-finance-persistent-session-secret-v1';
  secrets.push(await sha256HexStr(`jhn_session_key:${master}`));
  secrets.push(await sha256HexStr(`jhncorp:${master}`));
  return Array.from(new Set(secrets));
}

async function resolveAuthenticatedEmail(
  request: Request,
  env: Env
): Promise<string | null> {
  const forwardedEmail = extractCanonicalEmail(
    request.headers.get('x-authenticated-email')
  );
  const routerKey = (env.ROUTER_API_KEY || '').trim();
  const providedRouterKey = (request.headers.get('x-router-api-key') || '').trim();

  if (routerKey && providedRouterKey && timingSafeStrEqual(routerKey, providedRouterKey)) {
    return forwardedEmail || getJhnFinanceReplyTo(env);
  }

  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.startsWith('jhn_jwt_')) {
      const parts = token.slice(8).split('.');
      if (parts.length === 2) {
        const [payloadB64, sig] = parts;
        try {
          const decodedJson = new TextDecoder().decode(base64UrlToUint8Array(payloadB64));
          const parsed = JSON.parse(decodedJson);
          if (parsed?.email && (!parsed.exp || Number(parsed.exp) > Date.now())) {
            const candidateSecrets = await resolveSessionSecrets(env);
            for (const sec of candidateSecrets) {
              const expected = await computeHmacBase64Url(sec, payloadB64);
              if (timingSafeStrEqual(sig, expected)) {
                return extractCanonicalEmail(String(parsed.email));
              }
            }
          }
        } catch {}
      }
    }
  }

  if (forwardedEmail && forwardedEmail.includes('@') && !routerKey) {
    return forwardedEmail;
  }

  return null;
}

// ============================================================================
// B2C MULTI-EMAIL VALIDATION & USER-SAFE WAVE PARTITIONING HELPERS
// ============================================================================
function isStrictValidUploadedEmail(raw?: string | null): boolean {
  const clean = extractCanonicalEmail(raw);
  if (!clean || clean.length > 254) return false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return false;
  if (clean.includes('..') || clean.startsWith('.') || clean.endsWith('.')) return false;
  if (/(example\.com|test\.com|placeholder|homes\.com)$/i.test(clean)) return false;
  return true;
}

function isLeadUploadedByUser(lead: any): boolean {
  if (!lead || typeof lead !== 'object') return false;
  return Boolean(
    lead.isUserUploaded ||
      lead.uploadFolderId ||
      (Array.isArray(lead.uploadedEmails) && lead.uploadedEmails.length > 0) ||
      (Array.isArray(lead.primaryContact?.uploadedEmails) &&
        lead.primaryContact.uploadedEmails.length > 0)
  );
}

function extractLeadValidEmails(lead: any): string[] {
  const primary = extractCanonicalEmail(lead?.primaryContact?.email || lead?.email || '');
  if (!isLeadUploadedByUser(lead)) {
    return isStrictValidUploadedEmail(primary) ? [primary] : [];
  }

  const candidates = [
    primary,
    ...(Array.isArray(lead.uploadedEmails) ? lead.uploadedEmails : []),
    ...(Array.isArray(lead.emails) ? lead.emails : []),
    ...(Array.isArray(lead.primaryContact?.uploadedEmails)
      ? lead.primaryContact.uploadedEmails
      : []),
    ...(Array.isArray(lead.primaryContact?.emails) ? lead.primaryContact.emails : []),
  ];

  return Array.from(
    new Set(
      candidates
        .map((e) => extractCanonicalEmail(String(e || '')))
        .filter((e) => isStrictValidUploadedEmail(e))
    )
  ).slice(0, 5);
}

function getLeadUserWaveKey(lead: any): string {
  const normName = String(lead?.primaryContact?.name || lead?.contactName || '')
    .trim()
    .toLowerCase();
  const normAddr = String(lead?.homeAddress || lead?.address || lead?.companyName || '')
    .trim()
    .toLowerCase();
  if (normName && normName !== 'homeowner' && normAddr) {
    return `person:${normName}|${normAddr}`;
  }
  if (lead?.originalLeadId) return `lead:${lead.originalLeadId}`;
  return `id:${lead?.id || normAddr || normName}`;
}

function expandMultiEmailLeadsInWaveOrder(
  rawLeads: any[],
  expandMultiEmails = true
): any[] {
  if (!Array.isArray(rawLeads) || rawLeads.length === 0) return [];
  if (!expandMultiEmails) return rawLeads;

  const userSlotsMap = new Map<string, any[]>();
  const userOrder: string[] = [];
  const seenEmails = new Set<string>();

  for (const lead of rawLeads) {
    if (!lead) continue;
    const userKey = getLeadUserWaveKey(lead);

    if (
      lead._isExpandedEmailTarget &&
      (lead.emailSlotIndex || 1) > 1 &&
      !isLeadUploadedByUser(lead)
    ) {
      continue;
    }

    const singleCandidate = extractCanonicalEmail(
      lead.primaryContact?.email || lead.email || ''
    );
    const targetEmails = lead._isExpandedEmailTarget
      ? isStrictValidUploadedEmail(singleCandidate)
        ? [singleCandidate]
        : []
      : extractLeadValidEmails(lead);

    if (targetEmails.length === 0) continue;

    if (!userSlotsMap.has(userKey)) {
      userSlotsMap.set(userKey, []);
      userOrder.push(userKey);
    }

    const slots = userSlotsMap.get(userKey)!;
    const baseId = lead.originalLeadId || lead.id || `lead_${Date.now()}`;

    for (const slotEmail of targetEmails) {
      if (seenEmails.has(slotEmail)) continue;
      seenEmails.add(slotEmail);

      slots.push({
        ...lead,
        id: targetEmails.length > 1 ? `${baseId}::email::${slots.length + 1}` : lead.id,
        originalLeadId: baseId,
        email: slotEmail,
        emailSlotIndex: slots.length + 1,
        totalEmailSlots: Math.max(targetEmails.length, slots.length + 1),
        _isExpandedEmailTarget: true,
        primaryContact: {
          ...(lead.primaryContact || {}),
          email: slotEmail,
          emails: targetEmails,
        },
      });
    }
  }

  let maxSlots = 0;
  for (const slots of userSlotsMap.values()) {
    maxSlots = Math.max(maxSlots, slots.length);
    for (let i = 0; i < slots.length; i++) {
      slots[i].emailSlotIndex = i + 1;
      slots[i].totalEmailSlots = slots.length;
    }
  }

  const ordered: any[] = [];
  for (let pass = 0; pass < maxSlots; pass++) {
    for (const uKey of userOrder) {
      const slots = userSlotsMap.get(uKey)!;
      if (pass < slots.length) {
        ordered.push(slots[pass]);
      }
    }
  }
  return ordered;
}

function partitionLeadsIntoUserSafeWaves(
  validLeads: any[],
  maxBatchSize: number,
  enforcePerUserWaveSplit = true
): any[][] {
  const size = Math.min(Math.max(1, maxBatchSize || 35), 35);
  const waveBuckets: any[][] = [];
  let currentBucket: any[] = [];
  let usersInBucket = new Set<string>();

  for (const lead of validLeads) {
    const uKey = getLeadUserWaveKey(lead);
    if (
      currentBucket.length >= size ||
      (enforcePerUserWaveSplit && usersInBucket.has(uKey))
    ) {
      waveBuckets.push(currentBucket);
      currentBucket = [];
      usersInBucket = new Set<string>();
    }
    currentBucket.push(lead);
    usersInBucket.add(uKey);
  }
  if (currentBucket.length > 0) {
    waveBuckets.push(currentBucket);
  }
  return waveBuckets;
}

function pruneOverlappingScheduledWaves(
  campaigns: ScheduledCampaign[],
  newlyScheduledEmails: Set<string>
): void {
  for (const existing of campaigns) {
    if (
      existing.kind === 'INBOX_REPLY' ||
      existing.status !== 'SCHEDULED' ||
      !Array.isArray(existing.leads)
    ) {
      continue;
    }
    const beforeCount = existing.leads.length;
    existing.leads = existing.leads.filter((l: any) => {
      const em = extractCanonicalEmail(l?.primaryContact?.email || l?.email || '');
      return !em || !newlyScheduledEmails.has(em);
    });
    if (existing.leads.length !== beforeCount) {
      existing.totalRecipients = existing.leads.length;
      if (existing.leads.length === 0) {
        existing.status = 'CANCELLED';
        existing.logs = existing.logs || [];
        existing.logs.push({
          email: 'SYSTEM',
          company: existing.name,
          status: 'ERROR',
          message:
            'Superseded by newer scheduled wave containing the same recipients (Duplicate Interval Prevention).',
          timestamp: new Date().toISOString(),
        });
      }
    }
  }
}

// ============================================================================
// R2 SCHEDULED CAMPAIGNS & WARM-UP PERSISTENCE
// ============================================================================
async function loadScheduledCampaigns(env: Env): Promise<ScheduledCampaign[]> {
  const list = await readR2Json<ScheduledCampaign[]>(env, R2_KEYS.SCHEDULED_CAMPAIGNS, []);
  if (Array.isArray(list) && list.length > 0) return list;

  if (env.SCHEDULED_CAMPAIGNS) {
    try {
      const legacy = await env.SCHEDULED_CAMPAIGNS.get<ScheduledCampaign[]>(
        'scheduled_campaigns_v1',
        'json'
      );
      if (Array.isArray(legacy) && legacy.length > 0) {
        await writeR2Json(env, R2_KEYS.SCHEDULED_CAMPAIGNS, legacy);
        return legacy;
      }
    } catch {}
  }
  return [];
}

async function saveScheduledCampaigns(
  env: Env,
  campaigns: ScheduledCampaign[]
): Promise<void> {
  await writeR2Json(env, R2_KEYS.SCHEDULED_CAMPAIGNS, campaigns);
}

function getDefaultWarmupState(env: Env): { config: WarmupConfig; logs: WarmupLogEntry[] } {
  const allEmails = getAllConfiguredSenders().map((s) => s.email);
  return {
    config: {
      enabled: false,
      dailyLimitPerSender: Math.min(getDailyWarmupCap(env), 25),
      intervalMinutes: 30,
      enableReplies: false,
      activeSenders: allEmails,
      knownConfiguredSenders: allEmails,
      activeJunkers: WARMUP_SEEDS.map((s) => s.email),
      messages: DEFAULT_WARMUP_MESSAGES.map((m) => ({ ...m })),
      rotationCursor: 0,
      senderCursor: 0,
      junkerCursor: 0,
      lastRunAt: '',
    },
    logs: [],
  };
}

async function loadWarmupState(
  env: Env
): Promise<{ config: WarmupConfig; logs: WarmupLogEntry[] }> {
  const fallback = getDefaultWarmupState(env);
  const stored = await readR2Json<{
    config?: Partial<WarmupConfig>;
    logs?: WarmupLogEntry[];
  }>(env, R2_KEYS.WARMUP_STATE, fallback);

  const allEmails = getAllConfiguredSenders().map((s) => s.email);
  const validSet = new Set(allEmails);
  const activeSenders = Array.isArray(stored?.config?.activeSenders)
    ? stored.config!.activeSenders
        .map((s) => normalizeOfficialSenderEmail(s))
        .filter((s) => validSet.has(s))
    : allEmails;

  return {
    config: {
      ...fallback.config,
      ...(stored?.config || {}),
      activeSenders: activeSenders.length > 0 ? Array.from(new Set(activeSenders)) : allEmails,
      knownConfiguredSenders: allEmails,
      activeJunkers:
        Array.isArray(stored?.config?.activeJunkers) &&
        stored.config!.activeJunkers.length > 0
          ? stored.config!.activeJunkers
          : fallback.config.activeJunkers,
      messages:
        Array.isArray(stored?.config?.messages) &&
        stored.config!.messages.length === 10
          ? stored.config!.messages
          : fallback.config.messages,
    },
    logs: Array.isArray(stored?.logs) ? stored.logs.slice(0, 200) : [],
  };
}

async function saveWarmupState(
  env: Env,
  state: { config: WarmupConfig; logs: WarmupLogEntry[] }
): Promise<void> {
  await writeR2Json(env, R2_KEYS.WARMUP_STATE, {
    config: state.config,
    logs: state.logs.slice(0, 200),
  });
}

// ============================================================================
// CORE BATCH EXECUTION, QUEUE RUNNER & WARM-UP DISPATCHERS
// ============================================================================
async function executeSesBatchWave(params: {
  env: Env;
  template: Record<string, any>;
  leads: any[];
  assetBase: string;
  rotateSenders: boolean;
  subdomainsOnly?: boolean;
  enforceWarmupCap?: boolean;
  allowDuplicateResend: boolean;
  resubscribeIfSuppressed?: boolean;
  requestedSenderEmail?: string;
  testerEmail?: string;
  campaignId?: string;
  existingLogs?: EmailLog[];
  existingSentCount?: number;
  shouldAbort?: () => boolean;
}): Promise<{ sentCount: number; logs: EmailLog[] }> {
  const {
    env,
    template,
    leads,
    assetBase,
    rotateSenders,
    subdomainsOnly = false,
    enforceWarmupCap = false,
    allowDuplicateResend,
    resubscribeIfSuppressed = false,
    requestedSenderEmail,
    testerEmail,
    campaignId,
  } = params;

  const logs: EmailLog[] = Array.isArray(params.existingLogs)
    ? [...params.existingLogs]
    : [];
  let sentCount = params.existingSentCount || 0;
  const seenInRun = new Set<string>(
    logs
      .filter((l) => l.status === 'SUCCESS' && l.email && l.email !== 'SYSTEM')
      .map((l) => extractCanonicalEmail(l.email))
  );
  const cleanTester = extractCanonicalEmail(testerEmail);
  const senderName =
    String(template?.senderName || '').trim() || 'Jacob Hollingsworth | JHN Finance';

  for (let i = 0; i < leads.length; i++) {
    if (params.shouldAbort?.()) break;

    const lead = leads[i];
    const email = extractCanonicalEmail(lead?.primaryContact?.email || lead?.email || '');
    const company = String(
      lead?.companyName || lead?.homeAddress || lead?.primaryContact?.name || 'Homeowner'
    );
    const isTesterRecipient = Boolean(cleanTester && email === cleanTester);

    if (!email || (!isTesterRecipient && !isStrictValidUploadedEmail(email))) {
      logs.push({
        email: email || 'N/A',
        company,
        status: 'ERROR',
        message: 'SKIPPED (Bounce Guard): Missing or invalid email format',
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    if ((lead?.emailSlotIndex || 1) > 1 && !isLeadUploadedByUser(lead)) {
      logs.push({
        email,
        company,
        status: 'ERROR',
        message:
          'SKIPPED (Bounce Guard): Alternative email blocked because it was not uploaded by user',
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    if (
      Array.isArray(lead?.primaryContact?.invalidEmails) &&
      lead.primaryContact.invalidEmails
        .map((e: string) => extractCanonicalEmail(e))
        .includes(email)
    ) {
      logs.push({
        email,
        company,
        status: 'ERROR',
        message: 'SKIPPED (Bounce Guard): Email marked invalid / undeliverable',
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    if (seenInRun.has(email)) {
      continue;
    }
    seenInRun.add(email);

    if (lead?.campaignStage === 'ice-cold' && !isTesterRecipient && !resubscribeIfSuppressed) {
      logs.push({
        email,
        company,
        status: 'ERROR',
        message: 'BLOCKED: Lead is marked Ice Cold / Unsubscribed',
        timestamp: new Date().toISOString(),
      });
      continue;
    }

    if (!allowDuplicateResend && !isTesterRecipient) {
      const recent = await wasEmailSentWithin24h(env, email, {
        bypassForTesterEmail: cleanTester || undefined,
      });
      if (recent.sent) {
        logs.push({
          email,
          company,
          status: 'ERROR',
          message: `SKIPPED (Duplicate Guard): ${recent.reason}`,
          timestamp: new Date().toISOString(),
        });
        continue;
      }
    }

    const shouldRotateThisSend = Boolean(rotateSenders && (leads.length > 1 || campaignId));
    const picked = await pickRotatedSender(env, {
      recipientEmail: email,
      preferredSenderEmail: requestedSenderEmail || template?.senderEmail,
      rotate: shouldRotateThisSend,
      subdomainsOnly,
      enforceWarmupCap,
    });

    if (!picked.sender) {
      logs.push({
        email,
        company,
        status: 'ERROR',
        message: `PAUSED (Warm-Up Cap): ${
          picked.capReachedReason || 'Daily domain cap reached.'
        }`,
        timestamp: new Date().toISOString(),
      });
      break;
    }

    const unsubscribeUrl = await buildUnsubscribePortalUrl(env, email);
    const rendered = renderJhnEmailHtml(lead, template, {
      assetBase,
      unsubscribeUrl,
    });

    const out = await dispatchB2cCampaignEmail(env, {
      senderEmail: picked.sender.email,
      senderName,
      recipientEmail: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      publicBaseUrl: assetBase,
      campaignId,
      testerEmail: cleanTester || undefined,
      resubscribeIfSuppressed,
    });

    const nowIso = new Date().toISOString();
    if (out.ok) {
      sentCount++;
      await recordDispatchedEmail24h(env, {
        email,
        subject: rendered.subject,
        campaignId: campaignId || 'direct_batch',
        senderUsed: out.senderUsed,
      });
      await recordLeadInteractionInR2(env, lead, template, {
        campaignId,
        sesMessageId: out.messageId,
      });
      await recordDeliveryReceipt(env, {
        messageId: out.messageId || `ses_${Date.now()}`,
        email,
        campaignId,
        senderEmail: out.senderUsed,
        subject: rendered.subject,
        eventType: 'Send',
        timestamp: nowIso,
      });
      logs.push({
        email,
        company,
        status: 'SUCCESS',
        senderUsed: out.senderUsed,
        sesMessageId: out.messageId,
        messageId: out.messageId,
        message: `Delivered via Amazon SES (${out.senderUsed})`,
        timestamp: nowIso,
      });
    } else {
      logs.push({
        email,
        company,
        status: 'ERROR',
        senderUsed: out.senderUsed,
        message: out.error || 'SES transmission failure',
        timestamp: nowIso,
      });
    }

    if (i < leads.length - 1) {
      await sleep(240);
    }
  }

  return { sentCount, logs };
}

async function processDueScheduledCampaigns(
  env: Env,
  assetBase: string
): Promise<{ processedWaves: number; sentEmails: number }> {
  const campaigns = await loadScheduledCampaigns(env);
  const now = Date.now();
  let dirty = false;

  // Recover any wave stuck in PROCESSING for more than 3 minutes
  for (const c of campaigns) {
    if (c.status === 'PROCESSING' && !hardStoppedCampaignIds.has(c.id)) {
      const updatedMs = c.updatedAt ? new Date(c.updatedAt).getTime() : 0;
      if (!updatedMs || now - updatedMs > 180_000) {
        c.status = 'SCHEDULED';
        c.updatedAt = new Date().toISOString();
        dirty = true;
      }
    }
  }
  if (dirty) {
    await saveScheduledCampaigns(env, campaigns);
  }

  const due = campaigns
    .filter(
      (c) =>
        c.status === 'SCHEDULED' &&
        new Date(c.scheduledTime).getTime() <= now &&
        !hardStoppedCampaignIds.has(c.id)
    )
    .sort((a, b) => new Date(a.scheduledTime).getTime() - new Date(b.scheduledTime).getTime());

  if (due.length === 0) {
    return { processedWaves: 0, sentEmails: 0 };
  }

  // Process 1 wave per invocation to keep Worker execution fast and well inside subrequest budgets
  const wave = due[0];
  wave.status = 'PROCESSING';
  wave.updatedAt = new Date().toISOString();
  await saveScheduledCampaigns(env, campaigns);

  // 1-TO-1 SCHEDULED GOOGLE-LAYOUT INBOX REPLY
  if (wave.kind === 'INBOX_REPLY' && wave.replyPayload) {
    try {
      const parsedAtts: OutboundAttachment[] = (
        Array.isArray(wave.rawAttachments) ? wave.rawAttachments : []
      )
        .filter((a) => a?.filename && a?.dataUrl)
        .map((a) => ({
          filename: String(a.filename),
          content: base64ToUint8Array(String(a.dataUrl)),
          contentType: a.contentType || 'application/octet-stream',
        }));

      const sent = await sendInboxReplyViaSes(env, {
        ...wave.replyPayload,
        publicBaseUrl: assetBase,
        attachments: parsedAtts,
      });

      const completedAt = new Date().toISOString();
      wave.sentCount = 1;
      wave.status = 'COMPLETED';
      wave.completedAt = completedAt;
      wave.updatedAt = completedAt;
      wave.logs = [
        {
          email: wave.replyPayload.to,
          company: 'JHN Finance Inbox Reply',
          status: 'SUCCESS',
          senderUsed: sent.senderUsed,
          sesMessageId: sent.messageId,
          messageId: sent.messageId,
          message: `Scheduled Google-Layout reply dispatched (${sent.senderUsed})`,
          timestamp: completedAt,
        },
      ];

      await recordDeliveryReceipt(env, {
        messageId: sent.messageId || `ses_reply_${Date.now()}`,
        email: extractCanonicalEmail(wave.replyPayload.to),
        campaignId: wave.id,
        senderEmail: sent.senderUsed,
        subject: wave.replyPayload.subject,
        eventType: 'Send',
        timestamp: completedAt,
      }).catch(() => {});

      if (wave.inboxId) {
        const rec = await getInboxRecordDirect(env, wave.inboxId);
        if (rec) {
          const updatedHistory = (rec.replyHistory || []).map((h) =>
            h.status === 'SCHEDULED' && h.scheduledFor === wave.scheduledTime
              ? { ...h, status: 'SENT' as const, sentAt: completedAt }
              : h
          );
          await saveInboxRecordDirect(env, {
            ...rec,
            read: true,
            repliedAt: completedAt,
            scheduledReplyAt: undefined,
            scheduledJobId: undefined,
            replyHistory: updatedHistory,
          });
        }
      }
    } catch (err: any) {
      wave.status = 'CANCELLED';
      wave.updatedAt = new Date().toISOString();
      wave.logs = [
        {
          email: wave.replyPayload?.to || 'unknown',
          company: 'JHN Finance Inbox Reply',
          status: 'ERROR',
          message: err?.message || 'Scheduled SES reply failed',
          timestamp: new Date().toISOString(),
        },
      ];
    }

    await saveScheduledCampaigns(env, campaigns);
    return { processedWaves: 1, sentEmails: wave.sentCount };
  }

  // STANDARD CAMPAIGN WAVE DISPATCH
  const leads = Array.isArray(wave.leads) ? wave.leads : [];
  const template = wave.template || {};
  const hasPinnedSender = Boolean(wave.pinnedWaveSender && template.senderEmail);

  const outcome = await executeSesBatchWave({
    env,
    template,
    leads,
    assetBase,
    rotateSenders: !hasPinnedSender,
    subdomainsOnly: Boolean(wave.subdomainsOnly),
    enforceWarmupCap: Boolean(template.enforceWarmupCap),
    allowDuplicateResend: Boolean(template.allowDuplicateResend),
    requestedSenderEmail: template.senderEmail,
    testerEmail: wave.testerEmail,
    campaignId: wave.id,
    existingLogs: wave.logs,
    existingSentCount: wave.sentCount,
    shouldAbort: () => hardStoppedCampaignIds.has(wave.id),
  });

  const finishedIso = new Date().toISOString();
  wave.sentCount = outcome.sentCount;
  wave.logs = outcome.logs;
  wave.updatedAt = finishedIso;

  if (hardStoppedCampaignIds.has(wave.id)) {
    wave.status = 'CANCELLED';
  } else {
    wave.status =
      outcome.logs.some((l) => l.status === 'SUCCESS') || outcome.logs.length > 0
        ? 'COMPLETED'
        : 'FAILED';
    wave.completedAt = finishedIso;
  }

  // Auto-prep 2-day Follow-Up wave for completed GENERAL track waves
  const isGeneralTrack = (wave.campaignTrack || 'GENERAL') === 'GENERAL';
  const successfulEmails = new Set(
    wave.logs
      .filter((l) => l.status === 'SUCCESS' && l.email && l.email !== 'SYSTEM')
      .map((l) => extractCanonicalEmail(l.email))
  );

  if (isGeneralTrack && wave.status === 'COMPLETED' && successfulEmails.size > 0) {
    const followUpId = `sched_followup_${wave.id}`;
    const alreadyPrepped = campaigns.some((c) => c.id === followUpId);
    if (!alreadyPrepped) {
      const sentLeads = leads.filter((l: any) => {
        const em = extractCanonicalEmail(l?.primaryContact?.email || l?.email || '');
        return em && successfulEmails.has(em);
      });
      if (sentLeads.length > 0) {
        const followUpDate = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        campaigns.unshift({
          id: followUpId,
          kind: 'CAMPAIGN_WAVE',
          name: `[FOLLOW-UP] ${wave.name}`,
          campaignTrack: 'FOLLOW_UP',
          scheduledTime: followUpDate,
          createdAt: finishedIso,
          status: 'SCHEDULED',
          testerEmail: wave.testerEmail,
          template: {
            ...template,
            subject: template.subject ? `Re: ${template.subject}` : 'Following up | JHN Finance',
            allowDuplicateResend: false,
          },
          leads: sentLeads,
          totalRecipients: sentLeads.length,
          sentCount: 0,
          logs: [
            {
              email: 'SYSTEM',
              company: wave.name,
              status: 'SUCCESS',
              message: `Auto-prepped 2-day Follow-Up for ${sentLeads.length} sent contact(s).`,
              timestamp: finishedIso,
            },
          ],
        });
      }
    }
  }

  await saveScheduledCampaigns(env, campaigns);
  return { processedWaves: 1, sentEmails: wave.sentCount };
}

async function dispatchSingleWarmupEmail(
  env: Env,
  assetBase: string,
  options?: {
    senderEmail?: string;
    junkerEmail?: string;
    respectDailyLimit?: boolean;
    testerEmail?: string;
  }
): Promise<{
  success: boolean;
  skipped: boolean;
  reason?: string;
  entry?: WarmupLogEntry;
  logs: WarmupLogEntry[];
}> {
  const state = await loadWarmupState(env);
  const { config, logs } = state;
  const allSenders = getAllConfiguredSenders();
  const activeSet = new Set((config.activeSenders || []).map((e) => e.toLowerCase()));
  const filteredPool = allSenders.filter((s) => activeSet.has(s.email.toLowerCase()));
  const senderPool = filteredPool.length > 0 ? filteredPool : allSenders;

  const dailyLimit = Math.max(1, Number(config.dailyLimitPerSender) || 25);
  let chosenSender: SenderDefinition | undefined = options?.senderEmail
    ? allSenders.find(
        (s) => s.email.toLowerCase() === normalizeOfficialSenderEmail(options.senderEmail)
      )
    : undefined;

  if (!chosenSender) {
    for (let attempt = 0; attempt < senderPool.length; attempt++) {
      const candidate = senderPool[config.senderCursor++ % senderPool.length];
      if (!options?.respectDailyLimit) {
        chosenSender = candidate;
        break;
      }
      const sentToday = await getSubdomainSentToday(env, candidate.domain);
      if (sentToday < dailyLimit) {
        chosenSender = candidate;
        break;
      }
    }
  }

  if (!chosenSender) {
    await saveWarmupState(env, state);
    return {
      success: true,
      skipped: true,
      reason: `All active warm-up domains reached today's ${dailyLimit} email warm-up cap.`,
      logs,
    };
  }

  const seedPool =
    Array.isArray(config.activeJunkers) && config.activeJunkers.length > 0
      ? config.activeJunkers
      : WARMUP_SEEDS.map((s) => s.email);
  const targetSeed = options?.junkerEmail || seedPool[config.junkerCursor++ % seedPool.length];

  const msgPool =
    Array.isArray(config.messages) && config.messages.length > 0
      ? config.messages
      : DEFAULT_WARMUP_MESSAGES;
  const msg = msgPool[config.rotationCursor++ % msgPool.length];

  const unsubUrl = await buildUnsubscribePortalUrl(env, targetSeed);
  const warmupHtml = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:580px;font-size:14.5px;line-height:1.65;color:#0f172a;">
    <div style="white-space:pre-line;">${msg.body}</div>
    <div style="margin-top:28px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.6;color:#64748b;">
      JHN FINANCE &middot; PO Box 27503, Golden Valley, MN 55427<br />
      <a href="${unsubUrl}" target="_blank" style="color:#475569;text-decoration:underline;">Unsubscribe</a>
    </div>
  </div>`;
  const warmupText = `${msg.body}\n\n---\nJHN FINANCE · PO Box 27503, Golden Valley, MN 55427\nUnsubscribe: ${unsubUrl}`;

  const out = await dispatchB2cCampaignEmail(env, {
    senderEmail: chosenSender.email,
    senderName: 'Jacob Hollingsworth | JHN Finance',
    recipientEmail: targetSeed,
    subject: msg.subject,
    html: warmupHtml,
    text: warmupText,
    publicBaseUrl: assetBase,
    campaignId: 'warmup_jhnfinance',
    testerEmail: options?.testerEmail,
  });

  const nowIso = new Date().toISOString();
  config.lastRunAt = nowIso;

  if (out.ok) {
    await recordDeliveryReceipt(env, {
      messageId: out.messageId || `ses_wu_${Date.now()}`,
      email: extractCanonicalEmail(targetSeed),
      campaignId: 'warmup_jhnfinance',
      senderEmail: out.senderUsed,
      subject: msg.subject,
      eventType: 'Send',
      timestamp: nowIso,
    }).catch(() => {});
  }

  const entry: WarmupLogEntry = {
    id: `wu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowIso,
    direction: 'SENDER_TO_JUNKER',
    from: out.senderUsed,
    domain: chosenSender.domain,
    to: targetSeed,
    messageId: msg.id,
    sesMessageId: out.messageId,
    subject: msg.subject,
    status: out.ok ? 'SUCCESS' : 'ERROR',
    message: out.ok
      ? `AWS SES Warm-Up #${msg.id} delivered (${out.senderUsed} -> ${targetSeed})`
      : out.error || 'SES warm-up dispatch failed',
  };

  state.logs = [entry, ...logs].slice(0, 200);
  await saveWarmupState(env, state);

  return {
    success: out.ok,
    skipped: false,
    entry,
    logs: state.logs,
  };
}

async function processDueWarmupTick(
  env: Env,
  assetBase: string
): Promise<{ ran: boolean; reason?: string }> {
  const state = await loadWarmupState(env);
  if (!state.config.enabled) {
    return { ran: false };
  }
  const intervalMs = Math.max(5, Number(state.config.intervalMinutes) || 30) * 60 * 1000;
  const lastMs = state.config.lastRunAt ? new Date(state.config.lastRunAt).getTime() : 0;
  if (lastMs > 0 && Date.now() - lastMs < intervalMs) {
    return { ran: false };
  }

  const res = await dispatchSingleWarmupEmail(env, assetBase, {
    respectDailyLimit: true,
  });
  return { ran: !res.skipped, reason: res.reason };
}

function getMimeFromFilename(filename: string): string {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

async function streamToUint8Array(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return combined;
}
// ============================================================================
// MAIN CLOUDFLARE WORKER EXPORT (HTTP + CRON + NATIVE EMAIL ROUTING)
// ============================================================================
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const origin = request.headers.get('Origin');
    const cors = buildCorsHeaders(origin);
    const assetBase = getPublicAppBaseUrl(env, request.url);

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    // ------------------------------------------------------------------------
    // 0. ROUTER HEALTH & CRON QUEUE PROCESSOR
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/health' && method === 'GET') {
      const suppressions = await listSuppressedEmails(env).catch(() => []);
      return jsonResponse(
        {
          ok: true,
          service: 'jhn-finance-router',
          sesConfigured: isSesConfigured(env),
          region: getSesRegion(env),
          replyTo: getJhnFinanceReplyTo(env),
          r2Bound: isR2Configured(env),
          r2Bucket: getBucketDisplayName(env),
          kvBound: Boolean(env.SCHEDULED_CAMPAIGNS),
          totalSenders: ALL_SENDERS.length,
          dailyWarmupCapPerSubdomain: getDailyWarmupCap(env),
          suppressedCount: suppressions.length,
        },
        200,
        origin
      );
    }

    if (pathname === '/api/cron/process-queues' && (method === 'GET' || method === 'POST')) {
      const queueRes = await processDueScheduledCampaigns(env, assetBase);
      const warmupTick = await processDueWarmupTick(env, assetBase);
      return jsonResponse({ ok: true, ...queueRes, warmupTick }, 200, origin);
    }

    // ------------------------------------------------------------------------
    // 1. INTERNAL OTP EMAIL RELAY (CALLED BY b2c-search-intelligence AUTHGATE)
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/send-otp' && method === 'POST') {
      const routerKey = (env.ROUTER_API_KEY || '').trim();
      if (routerKey) {
        const provided = (request.headers.get('x-router-api-key') || '').trim();
        if (!timingSafeStrEqual(routerKey, provided)) {
          return jsonResponse({ error: 'Unauthorized router key for OTP dispatch.' }, 401, origin);
        }
      }

      const body: any = await request.json().catch(() => ({}));
      const cleanEmail = extractCanonicalEmail(body?.email);
      const code = String(body?.code || '').trim();
      if (!cleanEmail || !code) {
        return jsonResponse({ error: 'email and code are required.' }, 400, origin);
      }

      const rendered = renderB2cOtpEmailHtml(code);
      const sent = await sendEmailViaSesV2(env, {
        fromName: 'JHN Finance Security',
        fromEmail: PRIMARY_AUTHORIZED_EMAIL,
        replyTo: getJhnFinanceReplyTo(env),
        to: cleanEmail,
        subject: `${code} is your JHN Finance Terminal Verification Code`,
        html: rendered.html,
        text: rendered.text,
        includeUnsubscribeHeaders: false,
      });

      return jsonResponse(
        {
          success: sent.ok,
          senderUsed: sent.senderUsed,
          messageId: sent.messageId,
          error: sent.error,
        },
        sent.ok ? 200 : 502,
        origin
      );
    }

    // ------------------------------------------------------------------------
    // 2. PUBLIC UNSUBSCRIBE & PREFERENCE CENTER (RFC 8058 + PORTAL)
    // ------------------------------------------------------------------------
    if (
      pathname === '/api/unsubscribe' ||
      pathname === '/api/subscriptions/unsubscribe' ||
      pathname === '/api/email/unsubscribe'
    ) {
      if (method !== 'GET' && method !== 'POST') {
        return new Response('Method Not Allowed', { status: 405, headers: cors });
      }

      const body: any =
        method === 'POST'
          ? await request
              .clone()
              .json()
              .catch(async () => {
                const txt = await request.text().catch(() => '');
                return Object.fromEntries(new URLSearchParams(txt));
              })
          : {};

      const email = extractCanonicalEmail(
        url.searchParams.get('email') || body?.email || ''
      );
      const token = String(url.searchParams.get('token') || body?.token || '').trim();
      const preference = normalizePreferenceKey(
        url.searchParams.get('preference') || body?.preference
      );
      const comments = String(body?.comments || url.searchParams.get('comments') || '')
        .trim()
        .slice(0, 2000);
      const portalBase = getSubscriptionPortalBaseUrl();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        if (method === 'POST') {
          return jsonResponse({ ok: false, error: 'A valid email address is required.' }, 400, origin);
        }
        return new Response(renderUnsubscribeHtmlPage('', false, portalBase), {
          status: 400,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...cors },
        });
      }

      const hasValidToken = token ? await verifyUnsubscribeToken(env, email, token) : false;
      const isTrustedPortalPost =
        method === 'POST' &&
        ((origin && ALLOWED_SUBSCRIPTION_ORIGINS.has(origin)) || Boolean(body?.portalSubmit));
      const isLegacyDirectEndpoint = pathname === '/api/email/unsubscribe';

      if (!hasValidToken && !isTrustedPortalPost && !isLegacyDirectEndpoint) {
        if (method === 'POST') {
          return jsonResponse({ ok: false, error: 'Invalid unsubscribe signature.' }, 400, origin);
        }
        return new Response(renderUnsubscribeHtmlPage(email, false, portalBase), {
          status: 400,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...cors },
        });
      }

      const isOneClickHeaderPost =
        method === 'POST' &&
        !body?.portalSubmit &&
        String(
          body?.['List-Unsubscribe'] || url.searchParams.get('List-Unsubscribe') || ''
        ).includes('One-Click');

      const sourceLabel = isTrustedPortalPost
        ? 'jhnfinance.net/subscriptions Preference Center'
        : isOneClickHeaderPost
        ? 'RFC 8058 One-Click Email Header'
        : 'Email Footer Unsubscribe Link';

      if (preference !== 'more_info') {
        await addSuppressedEmail(env, {
          email,
          brand: 'all',
          reason:
            preference === 'pause_3_6' || preference === 'pause_next_year'
              ? preference
              : 'unsubscribe',
          diagnosticCode:
            preference === 'unsubscribe'
              ? sourceLabel
              : `${preference}${comments ? ` (${comments.slice(0, 120)})` : ''}`,
          createdAt: new Date().toISOString(),
        });
        await syncLeadSubscriptionStateInR2(env, email, false);
      }

      await recordSubscriptionPreferenceToInbox(env, {
        email,
        preference,
        comments,
        source: sourceLabel,
      });

      if (method === 'POST' || isLegacyDirectEndpoint) {
        return jsonResponse(
          {
            ok: true,
            unsubscribed: preference === 'more_info' ? null : email,
            preference,
            inboxNotified: true,
            portalUrl: portalBase,
          },
          200,
          origin
        );
      }

      if (
        url.searchParams.get('redirect') === '1' ||
        url.searchParams.get('redirect') === 'true'
      ) {
        return Response.redirect(
          `${portalBase}?unsubscribed=1&email=${encodeURIComponent(email)}`,
          302
        );
      }

      return new Response(renderUnsubscribeHtmlPage(email, true, portalBase), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...cors },
      });
    }

    // ------------------------------------------------------------------------
    // 3. AWS SNS -> SES DELIVERY, BOUNCE & COMPLAINT RECEIPT WEBHOOK
    // ------------------------------------------------------------------------
    if (pathname === '/api/webhooks/ses-receipts' && method === 'POST') {
      try {
        const rawText = await request.text();
        const payload: any = rawText ? JSON.parse(rawText) : {};
        const snsType = String(
          request.headers.get('x-amz-sns-message-type') || payload.Type || ''
        );

        if (snsType === 'SubscriptionConfirmation' && payload.SubscribeURL) {
          const subUrl = String(payload.SubscribeURL);
          if (/^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//i.test(subUrl)) {
            await fetch(subUrl);
            return jsonResponse({ ok: true, confirmed: true }, 200, origin);
          }
          return jsonResponse({ ok: false, error: 'Untrusted SubscribeURL host.' }, 400, origin);
        }

        const event =
          typeof payload.Message === 'string'
            ? JSON.parse(payload.Message)
            : payload.eventType || payload.notificationType
            ? payload
            : null;

        if (!event) {
          return jsonResponse({ ok: true, ignored: true }, 200, origin);
        }

        const rawEventType = String(event.eventType || event.notificationType || 'Delivery');
        const mail = event.mail || {};
        const messageId = normalizeSesMessageId(mail.messageId);
        const headersList: Array<{ name: string; value: string }> = Array.isArray(mail.headers)
          ? mail.headers
          : [];
        const campaignId =
          headersList.find((h) => h?.name?.toLowerCase() === 'x-jhn-campaign-id')?.value ||
          undefined;

        const destinations: string[] = Array.isArray(mail.destination) ? mail.destination : [];
        const timestamp =
          event.delivery?.timestamp ||
          event.bounce?.timestamp ||
          event.complaint?.timestamp ||
          event.open?.timestamp ||
          event.click?.timestamp ||
          mail.timestamp ||
          new Date().toISOString();

        if (rawEventType === 'Bounce' && event.bounce) {
          const bounceType = String(event.bounce.bounceType || '');
          const bounceSubType = String(event.bounce.bounceSubType || '');
          const bouncedList = Array.isArray(event.bounce.bouncedRecipients)
            ? event.bounce.bouncedRecipients
            : [];

          for (const recipient of bouncedList) {
            const em = extractCanonicalEmail(recipient?.emailAddress);
            if (!em) continue;
            await recordDeliveryReceipt(env, {
              messageId,
              email: em,
              campaignId,
              senderEmail: mail.source,
              eventType: 'Bounce',
              bounceType,
              bounceSubType,
              diagnosticCode: recipient?.diagnosticCode,
              timestamp,
            });

            if (bounceType === 'Permanent') {
              await addSuppressedEmail(env, {
                email: em,
                brand: 'all',
                reason: 'hard_bounce',
                campaignId,
                diagnosticCode: recipient?.diagnosticCode || bounceSubType,
                createdAt: new Date().toISOString(),
              });
              await syncLeadSubscriptionStateInR2(env, em, false);
            }
          }
        } else if (rawEventType === 'Complaint' && event.complaint) {
          const complainedList = Array.isArray(event.complaint.complainedRecipients)
            ? event.complaint.complainedRecipients
            : [];
          for (const recipient of complainedList) {
            const em = extractCanonicalEmail(recipient?.emailAddress);
            if (!em) continue;
            await recordDeliveryReceipt(env, {
              messageId,
              email: em,
              campaignId,
              senderEmail: mail.source,
              eventType: 'Complaint',
              diagnosticCode: event.complaint.complaintFeedbackType,
              timestamp,
            });
            await addSuppressedEmail(env, {
              email: em,
              brand: 'all',
              reason: 'complaint',
              campaignId,
              diagnosticCode: event.complaint.complaintFeedbackType || 'abuse',
              createdAt: new Date().toISOString(),
            });
            await syncLeadSubscriptionStateInR2(env, em, false);
          }
        } else {
          const mappedType = ['Delivery', 'Open', 'Click', 'Send', 'Reject'].includes(
            rawEventType
          )
            ? (rawEventType as any)
            : 'Delivery';

          for (const em of destinations) {
            await recordDeliveryReceipt(env, {
              messageId,
              email: extractCanonicalEmail(em),
              campaignId,
              senderEmail: mail.source,
              eventType: mappedType,
              linkClicked: event.click?.link,
              timestamp,
            });
          }
        }

        return jsonResponse({ ok: true, messageId, eventType: rawEventType }, 200, origin);
      } catch (err: any) {
        return jsonResponse({ ok: false, error: err?.message }, 200, origin);
      }
    }

    // ------------------------------------------------------------------------
    // 4. LIFE-INSURANCE-EXCHANGE -> JHN FINANCE SES RELAY WEBHOOK
    // ------------------------------------------------------------------------
    if (pathname === '/api/webhook/exchange-submission' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const expectedSecret = (env.EXCHANGE_WEBHOOK_SECRET || '').trim();
      if (expectedSecret) {
        const provided = String(
          request.headers.get('x-webhook-secret') || body?.webhookSecret || ''
        ).trim();
        if (!timingSafeStrEqual(expectedSecret, provided)) {
          return jsonResponse({ ok: false, error: 'Invalid exchange webhook secret.' }, 401, origin);
        }
      }

      const brokerOnly = Boolean(body.brokerOnly);
      const sourceApp = String(body.sourceApp || 'Life Insurance Exchange').trim();
      const fullName = String(
        body.fullName ||
          body.questionnaire?.fullName ||
          body['Full Name'] ||
          body.contactName ||
          body.companyName ||
          'Valued Client'
      ).trim();
      const recipientEmail = extractCanonicalEmail(
        body.email ||
          body.questionnaire?.email ||
          body['Email Address'] ||
          body.contactEmail ||
          ''
      );
      const applicantPhone = String(
        body.phone ||
          body.questionnaire?.phone ||
          body['Phone Number'] ||
          body.contactPhone ||
          'Not provided'
      ).trim();
      const referenceNumber = String(
        body.referenceNumber ||
          body.applicationId ||
          body.memberId ||
          body['Application ID (System Generated)'] ||
          ''
      ).trim();
      const carrier = String(
        body.carrier ||
          body.companyName ||
          body.plan?.carrier ||
          body.plan?.name ||
          body.selectedCarrierName ||
          'Life Insurance Coverage'
      ).trim();
      const planType = String(
        body.planType ||
          body.coverageType ||
          body.plan?.category ||
          body.planName ||
          body.plan?.name ||
          carrier
      ).trim();
      const estimateMonthly = body.estimateMonthly ?? body.plan?.monthlyRate ?? null;

      if (!brokerOnly && (!recipientEmail || !recipientEmail.includes('@'))) {
        return jsonResponse({ ok: false, error: 'Valid applicant email is required.' }, 400, origin);
      }

      const baseUnderwritingUrl = 'https://underwriting.jhnfinance.net/exchange/';
      const screeningUrl = String(
        body.screeningUrl ||
          body.customScreeningLink ||
          (referenceNumber
            ? `${baseUnderwritingUrl}${encodeURIComponent(referenceNumber)}?name=${encodeURIComponent(fullName)}&email=${encodeURIComponent(recipientEmail)}&carrier=${encodeURIComponent(carrier)}`
            : baseUnderwritingUrl)
      ).trim();

      const picked = await pickRotatedSender(env, {
        recipientEmail: recipientEmail || PRIMARY_AUTHORIZED_EMAIL,
        preferredSenderEmail: PRIMARY_AUTHORIZED_EMAIL,
        rotate: true,
      });
      let senderUsed = picked.sender?.email || PRIMARY_AUTHORIZED_EMAIL;

      if (!brokerOnly) {
        const unsubUrl = await buildUnsubscribePortalUrl(env, recipientEmail);
        const applicantHtml = renderExchangeApplicantHtml({
          fullName,
          carrier,
          referenceNumber,
          screeningUrl,
          unsubscribeUrl: unsubUrl,
        });
        const sentApplicant = await sendEmailViaSesV2(env, {
          fromName: 'Jacob Hollingsworth | JHN Finance',
          fromEmail: senderUsed,
          replyTo: getJhnFinanceReplyTo(env),
          to: recipientEmail,
          subject: `${fullName} — Complete Your Lifestyle I.D. (${carrier})`,
          html: applicantHtml,
        });
        if (!sentApplicant.ok) {
          return jsonResponse(
            { ok: false, error: sentApplicant.error || 'Failed to send applicant email.' },
            502,
            origin
          );
        }
        senderUsed = sentApplicant.senderUsed;
      }

      let brokerNotified = false;
      const centralInbox = getJhnFinanceReplyTo(env);
      const brokerPicked = await pickRotatedSender(env, {
        recipientEmail: centralInbox,
        preferredSenderEmail: PRIMARY_AUTHORIZED_EMAIL,
        rotate: true,
      });
      const brokerSender = brokerPicked.sender?.email || PRIMARY_AUTHORIZED_EMAIL;
      const brokerHtml = renderExchangeBrokerAlertHtml({
        sourceApp,
        fullName,
        applicantPhone,
        recipientEmail,
        planType,
        carrier,
        estimateMonthly,
        referenceNumber,
        screeningUrl,
        brokerOnly,
      });

      const brokerSent = await sendEmailViaSesV2(env, {
        fromName: 'JHN Finance Alerts',
        fromEmail: brokerSender,
        replyTo:
          recipientEmail && !isLegacyJhnFinanceDomain(recipientEmail)
            ? recipientEmail
            : centralInbox,
        to: centralInbox,
        subject: `[${sourceApp.toUpperCase()}] ${fullName} — ${planType}`,
        html: brokerHtml,
        includeUnsubscribeHeaders: false,
      });
      brokerNotified = brokerSent.ok;

      return jsonResponse(
        {
          ok: true,
          sent: !brokerOnly,
          brokerOnly,
          sourceApp,
          to: recipientEmail || centralInbox,
          senderUsed,
          brokerNotified,
          screeningUrl: brokerOnly ? null : screeningUrl,
        },
        200,
        origin
      );
    }

    // ------------------------------------------------------------------------
    // 4B. SECURE PORTAL -> BROKER-TO-CLIENT MESSAGE EMAIL ALERT WEBHOOK
    // ------------------------------------------------------------------------
    if (pathname === '/api/webhook/broker-message' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const expectedSecret = (
        (env as any).BROKER_MESSAGE_WEBHOOK_SECRET ||
        env.EXCHANGE_WEBHOOK_SECRET ||
        ''
      ).trim();
      if (expectedSecret) {
        const provided = String(
          request.headers.get('x-webhook-secret') || body?.webhookSecret || ''
        ).trim();
        if (!timingSafeStrEqual(expectedSecret, provided)) {
          return jsonResponse(
            { ok: false, error: 'Invalid broker message webhook secret.' },
            401,
            origin
          );
        }
      }

      const recipientEmail = extractCanonicalEmail(
        body?.to || body?.email || body?.recipientEmail || body?.clientEmail || ''
      );
      if (!recipientEmail || !recipientEmail.includes('@')) {
        return jsonResponse(
          { ok: false, error: 'Valid recipient email is required.' },
          400,
          origin
        );
      }

      const clientName = String(
        body?.clientName || body?.fullName || body?.name || 'Valued Client'
      ).trim();
      const brokerName = String(body?.brokerName || 'Your JHN Finance Broker').trim();

      const defaultPortalUrl = 'https://jhnfinance.net/your-jhn-finance/portal';
      const rawPortalUrl = String(body?.portalUrl || body?.accountUrl || '').trim();
      const portalUrl =
        !rawPortalUrl || /^https?:\/\/(www\.)?jhnfinance\.net\/?$/i.test(rawPortalUrl)
          ? defaultPortalUrl
          : rawPortalUrl;

      const messagePreview = body?.messagePreview
        ? String(body.messagePreview).trim().slice(0, 280)
        : '';

      const referenceId = String(
        body?.referenceId ||
          body?.threadId ||
          `JHN-MSG-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`
      ).trim();

      const transactionalSender = getJhnFinanceReplyTo(env);
      const unsubUrl = await buildUnsubscribePortalUrl(env, recipientEmail);

      const subject =
        String(body?.subject || '').trim() ||
        'Please Check Your JHN Finance Account — New Message from Your Broker';

      const html = renderBrokerMessageAlertHtml({
        clientName,
        brokerName,
        portalUrl,
        messagePreview,
        referenceId,
        unsubscribeUrl: unsubUrl,
      });

      const text = [
        'JHN Finance | Simple Plan Solutions — Status: Confidential',
        '',
        `Hi ${clientName},`,
        '',
        `Please Check Your JHN Finance Portal. ${brokerName} has left a new secure message in your Your JHN Finance account.`,
        messagePreview ? `\nMessage preview: ${messagePreview}` : '',
        '',
        `Sign in to Your JHN Finance Portal to read and reply securely: ${portalUrl}`,
        '',
        'Main Line: (612) 268-1231',
        `Reference ID: ${referenceId}`,
        '',
        '---',
        'A+ Rated Better Business Bureau Company | Finance & Commerce Featured',
        'Jacob Hollingsworth Network Corporation, DBA JHN FINANCE · NIPR NPN: 20403215 · MN License: 40816854 · MO License: 3003313411',
        `Unsubscribe: ${unsubUrl}`,
      ]
        .filter(Boolean)
        .join('\n');

      const sent = await sendEmailViaSesV2(env, {
        fromName: 'Your JHN Finance',
        fromEmail: transactionalSender,
        replyTo: transactionalSender,
        to: recipientEmail,
        subject,
        html,
        text,
        includeUnsubscribeHeaders: false,
        allowTransactionalJhnFinanceDomain: true,
      });

      if (!sent.ok) {
        return jsonResponse(
          { ok: false, error: sent.error || 'Failed to send broker message alert.' },
          502,
          origin
        );
      }

      return jsonResponse(
        {
          ok: true,
          sent: true,
          to: recipientEmail,
          senderUsed: sent.senderUsed,
          messageId: sent.messageId || null,
        },
        200,
        origin
      );
    }

    // ------------------------------------------------------------------------
    // 5. PUBLICLY SERVED UPLOADED EMAIL BANNER IMAGES FROM R2
    // ------------------------------------------------------------------------
    const publicImgMatch = pathname.match(/^\/uploads\/email-images\/([^/]+)$/);
    if (publicImgMatch && method === 'GET') {
      const safeName = decodeURIComponent(publicImgMatch[1]).replace(/[^a-zA-Z0-9._-]/g, '');
      if (!safeName) {
        return new Response('Not Found', { status: 404, headers: cors });
      }
      const stored = await getBinaryObject(env, `email-images/${safeName}`);
      if (!stored) {
        return new Response('Not Found', { status: 404, headers: cors });
      }
      return new Response(stored.bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': stored.contentType || getMimeFromFilename(safeName),
          'Cache-Control': 'public, max-age=86400',
          ...cors,
        },
      });
    }

    const callerEmail = await resolveAuthenticatedEmail(request, env);

    // ------------------------------------------------------------------------
    // 6. R2 INBOUND INBOX & 1-TO-1 GOOGLE-LAYOUT SES REPLIES
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/inbound' || pathname.startsWith('/api/email/inbox')) {
      const inboxRes = await handleInboxRoutes({
        request,
        env,
        pathname,
        authenticatedEmail: callerEmail,
        corsHeaders: cors,
        onInboxPoll: async () => {
          ctx.waitUntil(
            Promise.all([
              processDueScheduledCampaigns(env, assetBase),
              processDueWarmupTick(env, assetBase),
            ])
          );
        },
        scheduleReply: async ({ inboxId, scheduledTime, replyPayload, rawAttachments }) => {
          const jobId = `sched_reply_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const campaigns = await loadScheduledCampaigns(env);
          campaigns.unshift({
            id: jobId,
            kind: 'INBOX_REPLY',
            inboxId,
            name: `[INBOX REPLY] → ${replyPayload.to} (${replyPayload.subject})`,
            campaignTrack: 'FOLLOW_UP',
            scheduledTime,
            createdAt: new Date().toISOString(),
            status: 'SCHEDULED',
            replyPayload,
            rawAttachments: rawAttachments || [],
            totalRecipients: 1,
            sentCount: 0,
            logs: [],
          });
          await saveScheduledCampaigns(env, campaigns);
          return { jobId };
        },
      });

      if (inboxRes) return inboxRes;
    }

    // ------------------------------------------------------------------------
    // 7. EMAIL BANNER IMAGE MANAGEMENT (/api/email/images & /api/email/upload-image)
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/images' && method === 'GET') {
      const objects = await listObjectMeta(env, 'email-images/', 200);
      const images = objects
        .map((obj) => {
          const filename = obj.key.replace(/^email-images\//, '');
          return {
            filename,
            url: `${assetBase}/uploads/email-images/${filename}`,
            relativePath: `/uploads/email-images/${filename}`,
            size: obj.size,
            uploadedAt: obj.uploadedAt,
          };
        })
        .filter((item) => /\.(png|jpe?g|webp|gif)$/i.test(item.filename))
        .sort(
          (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
        );
      return jsonResponse({ success: true, images }, 200, origin);
    }

    if (pathname === '/api/email/upload-image' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const rawFilename = String(body?.filename || 'banner.png');
      const dataUrl = String(body?.dataUrl || '');
      const match = dataUrl.match(/^data:(image\/(?:png|jpe?g|webp|gif));base64,([\s\S]+)$/i);
      if (!match) {
        return jsonResponse(
          { error: 'Unsupported image format. Please upload PNG, JPG, WEBP, or GIF.' },
          400,
          origin
        );
      }

      const mimeType = match[1].toLowerCase();
      const bytes = base64ToUint8Array(match[2]);
      if (bytes.byteLength === 0) {
        return jsonResponse({ error: 'Uploaded image file is empty.' }, 400, origin);
      }
      if (bytes.byteLength > 15 * 1024 * 1024) {
        return jsonResponse({ error: 'Image exceeds 15MB maximum upload limit.' }, 413, origin);
      }

      const ext = mimeType.includes('png')
        ? 'png'
        : mimeType.includes('webp')
        ? 'webp'
        : mimeType.includes('gif')
        ? 'gif'
        : 'jpg';
      const stem =
        rawFilename
          .replace(/\.[^.]+$/, '')
          .replace(/[^a-zA-Z0-9_-]/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'email-graphic';
      const finalFilename = `img-${Date.now()}-${stem}.${ext}`;

      await putBinaryObject(env, {
        key: `email-images/${finalFilename}`,
        body: bytes,
        contentType: mimeType,
        cacheControl: 'public, max-age=31536000',
      });

      return jsonResponse(
        {
          success: true,
          filename: finalFilename,
          url: `${assetBase}/uploads/email-images/${finalFilename}`,
          relativePath: `/uploads/email-images/${finalFilename}`,
          size: bytes.byteLength,
          uploadedAt: new Date().toISOString(),
        },
        200,
        origin
      );
    }

    const delImgMatch = pathname.match(/^\/api\/email\/images\/([^/]+)$/);
    if (delImgMatch && method === 'DELETE') {
      const safeName = decodeURIComponent(delImgMatch[1]).replace(/[^a-zA-Z0-9._-]/g, '');
      if (!safeName || !/\.(png|jpe?g|webp|gif)$/i.test(safeName)) {
        return jsonResponse({ error: 'Invalid image filename.' }, 400, origin);
      }
      await deleteR2Key(env, `email-images/${safeName}`);
      return jsonResponse({ success: true, filename: safeName }, 200, origin);
    }

    // ------------------------------------------------------------------------
    // 8. SENDERS, RECEIPTS, SUPPRESSIONS & TWO-WAY RESUBSCRIBE SWITCH
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/senders' && method === 'GET') {
      const hasSes = isSesConfigured(env);
      const cap = getDailyWarmupCap(env);
      const centralReplyTo = getJhnFinanceReplyTo(env);

      const senders = await Promise.all(
        ALL_SENDERS.map(async (s) => ({
          id: s.id,
          email: s.email,
          name: s.name,
          domain: s.domain,
          replyTo: centralReplyTo,
          credentialSlot: s.pool,
          isYahooSubdomain: s.isYahooSubdomain,
          isSubdomain: s.isSubdomain,
          isDefault: Boolean(s.isDefault),
          hasPassword: hasSes,
          sentToday: await getSubdomainSentToday(env, s.domain),
          dailyWarmupCap: cap,
          unsubscribePortalUrl: getSubscriptionPortalBaseUrl(),
        }))
      );

      return jsonResponse(
        {
          success: true,
          testerEmail: callerEmail || undefined,
          replyTo: centralReplyTo,
          senders,
          defaultSender: PRIMARY_AUTHORIZED_EMAIL,
          totalConfigured: senders.length,
          sesConfigured: hasSes,
          dailyWarmupCapPerSubdomain: cap,
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/receipts' && method === 'GET') {
      const receipts = await listDeliveryReceipts(env, 250);
      return jsonResponse({ success: true, receipts }, 200, origin);
    }

    if (pathname === '/api/email/suppressions' && method === 'GET') {
      const suppressions = await listSuppressedEmails(env);
      return jsonResponse({ success: true, suppressions }, 200, origin);
    }

    if (pathname === '/api/email/suppressions' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const email = extractCanonicalEmail(body?.email);
      if (!email || !email.includes('@')) {
        return jsonResponse({ error: 'Valid email address is required.' }, 400, origin);
      }
      const outcome = await setRecipientSubscriptionSwitch(env, {
        email,
        subscribed: false,
        reason: 'manual',
        note: String(body?.note || 'Added manually in JHN Finance suppression manager').trim(),
      });
      const leadsUpdated = await syncLeadSubscriptionStateInR2(env, email, false);
      const suppressions = await listSuppressedEmails(env);
      return jsonResponse(
        {
          success: true,
          record: outcome.activeSuppression,
          leadsUpdated,
          suppressions,
        },
        200,
        origin
      );
    }

    if (
      (pathname === '/api/email/suppressions/switch' ||
        pathname === '/api/email/suppressions/resubscribe') &&
      method === 'POST'
    ) {
      const body: any = await request.json().catch(() => ({}));
      const email = extractCanonicalEmail(body?.email);
      if (!email || !email.includes('@')) {
        return jsonResponse({ error: 'Valid email address is required.' }, 400, origin);
      }

      let targetSubscribed: boolean;
      if (pathname.endsWith('/resubscribe')) {
        targetSubscribed = true;
      } else if (typeof body?.subscribed === 'boolean') {
        targetSubscribed = body.subscribed;
      } else {
        const current = await isEmailSuppressed(env, email);
        targetSubscribed = current.suppressed;
      }

      const outcome = await setRecipientSubscriptionSwitch(env, {
        email,
        subscribed: targetSubscribed,
        reason: body?.reason || 'manual',
        note:
          String(body?.note || '').trim() ||
          (targetSubscribed
            ? `Resubscribed by ${callerEmail || 'admin'}`
            : `Suppressed by ${callerEmail || 'admin'}`),
      });
      const leadsUpdated = await syncLeadSubscriptionStateInR2(env, email, outcome.subscribed);
      const suppressions = await listSuppressedEmails(env);
      return jsonResponse(
        {
          success: true,
          ...outcome,
          leadsUpdated,
          suppressions,
        },
        200,
        origin
      );
    }

    const delSupMatch = pathname.match(/^\/api\/email\/suppressions\/([^/]+)$/);
    if (delSupMatch && method === 'DELETE') {
      const email = extractCanonicalEmail(decodeURIComponent(delSupMatch[1]));
      const outcome = await setRecipientSubscriptionSwitch(env, {
        email,
        subscribed: true,
        note: `Resubscribed by ${callerEmail || 'admin'}`,
      });
      const leadsUpdated = await syncLeadSubscriptionStateInR2(env, email, true);
      const suppressions = await listSuppressedEmails(env);
      return jsonResponse(
        {
          success: true,
          ...outcome,
          leadsUpdated,
          suppressions,
        },
        200,
        origin
      );
    }

    // ------------------------------------------------------------------------
    // 9. EMAIL PREVIEW, TEST SEND & BATCH MAIL MERGE
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/preview' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const lead = body?.lead || {};
      const template = body?.template || {};
      const recipientEmail = extractCanonicalEmail(
        lead?.primaryContact?.email || lead?.email || ''
      );
      const unsubscribeUrl = recipientEmail
        ? await buildUnsubscribePortalUrl(env, recipientEmail)
        : getSubscriptionPortalBaseUrl();
      const rendered = renderJhnEmailHtml(lead, template, {
        assetBase,
        unsubscribeUrl,
      });
      return jsonResponse(rendered, 200, origin);
    }

    if (pathname === '/api/email/send-test' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const template = body?.template || {};
      const leadSample = body?.leadSample || {};
      const rawRecip = body?.testRecipient || body?.recipientEmail || '';
      const recipientEmail =
        rawRecip && String(rawRecip).includes('@')
          ? extractCanonicalEmail(String(rawRecip))
          : callerEmail || 'fusionhahaha@gmail.com';

      const unsubscribeUrl = await buildUnsubscribePortalUrl(env, recipientEmail);
      const rendered = renderJhnEmailHtml(
        { ...leadSample, email: recipientEmail },
        template,
        { assetBase, unsubscribeUrl }
      );
      const senderName =
        String(template.senderName || '').trim() || 'Jacob Hollingsworth | JHN Finance';
      const resubscribeIfSuppressed = Boolean(body?.resubscribeIfSuppressed);

      if (body?.testRotation) {
        const count = Math.min(Math.max(1, Number(body?.rotationCount) || 3), 12);
        const subdomainsOnly = Boolean(body?.subdomainsOnly);
        const results = [];

        for (let i = 0; i < count; i++) {
          const picked = await pickRotatedSender(env, {
            recipientEmail,
            rotate: true,
            subdomainsOnly,
          });
          const acc = picked.sender || ALL_SENDERS[i % ALL_SENDERS.length];
          const res = await dispatchB2cCampaignEmail(env, {
            senderEmail: acc.email,
            senderName,
            recipientEmail,
            subject: `[ROTATION TEST ${i + 1}/${count} • ${acc.domain}] ${rendered.subject}`,
            html: rendered.html,
            text: rendered.text,
            publicBaseUrl: assetBase,
            testerEmail: callerEmail || undefined,
            resubscribeIfSuppressed,
          });
          results.push({
            step: i + 1,
            sender: res.senderUsed,
            name: senderName,
            domain: acc.domain,
            success: res.ok,
            suppressed: res.suppressed,
            hasPassword: isSesConfigured(env),
            message: res.ok
              ? `Delivered via Amazon SES (${res.senderUsed} • Reply-To: ${res.replyToUsed})`
              : res.error || 'SES error',
          });
          if (i < count - 1) await sleep(260);
        }

        const allSuccess = results.every((r) => r.success);
        return jsonResponse(
          {
            success: allSuccess,
            isRotationTest: true,
            recipientEmail,
            testerEmail: callerEmail || undefined,
            results,
            message: allSuccess
              ? `Executed live SES domain rotation across ${results.length} email(s) to ${recipientEmail}!`
              : 'Rotation test completed with warnings—check individual domain statuses.',
          },
          200,
          origin
        );
      }

      if (body?.testAllSenders) {
        const results = [];
        for (const acc of ALL_SENDERS) {
          const res = await dispatchB2cCampaignEmail(env, {
            senderEmail: acc.email,
            senderName,
            recipientEmail,
            subject: `[SES DOMAIN TEST • ${acc.domain}] ${rendered.subject}`,
            html: rendered.html,
            text: rendered.text,
            publicBaseUrl: assetBase,
            testerEmail: callerEmail || undefined,
            resubscribeIfSuppressed,
          });
          results.push({
            sender: acc.email,
            name: senderName,
            domain: acc.domain,
            success: res.ok,
            suppressed: res.suppressed,
            hasPassword: isSesConfigured(env),
            message: res.ok
              ? `Delivered via Amazon SES (${acc.email} • Reply-To: ${res.replyToUsed})`
              : res.error || 'SES error',
          });
          await sleep(240);
        }

        const allSuccess = results.every((r) => r.success);
        return jsonResponse(
          {
            success: allSuccess,
            recipientEmail,
            testerEmail: callerEmail || undefined,
            results,
            message: allSuccess
              ? `Tested all ${results.length} SES identities to ${recipientEmail}!`
              : 'Multi-sender SES test completed with warnings—check individual identities.',
          },
          200,
          origin
        );
      }

      const requested = normalizeOfficialSenderEmail(body?.senderEmail || template.senderEmail);
      const picked = await pickRotatedSender(env, {
        recipientEmail,
        preferredSenderEmail: requested,
        rotate: false,
      });
      const chosen = picked.sender || ALL_SENDERS[0];

      const res = await dispatchB2cCampaignEmail(env, {
        senderEmail: chosen.email,
        senderName,
        recipientEmail,
        subject: `[TEST PREVIEW] ${rendered.subject}`,
        html: rendered.html,
        text: rendered.text,
        publicBaseUrl: assetBase,
        testerEmail: callerEmail || undefined,
        resubscribeIfSuppressed,
      });

      return jsonResponse(
        {
          success: res.ok,
          suppressed: res.suppressed,
          recipientEmail,
          testerEmail: callerEmail || undefined,
          senderUsed: res.senderUsed,
          replyToUsed: res.replyToUsed,
          messageId: res.messageId,
          hasPassword: isSesConfigured(env),
          message: res.ok
            ? `Test email delivered via Amazon SES to ${recipientEmail} from ${res.senderUsed} (Reply-To: ${res.replyToUsed})`
            : `SES Error: ${res.error}`,
        },
        res.ok ? 200 : 502,
        origin
      );
    }

    if (pathname === '/api/email/send-batch' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const template = body?.template || {};
      const rawBatchLeads = Array.isArray(body?.leads) ? body.leads : [];
      const leads = body?.expandMultiEmails
        ? expandMultiEmailLeadsInWaveOrder(rawBatchLeads, true)
        : rawBatchLeads;

      if (leads.length === 0) {
        return jsonResponse(
          { error: 'No recipient leads specified for mail merge.' },
          400,
          origin
        );
      }

      const campaignId = `batch_b2c_${Date.now()}`;
      const requestedSender = normalizeOfficialSenderEmail(
        body?.senderEmail ||
          body?.selectedSender ||
          body?.fromEmail ||
          body?.from ||
          template?.senderEmail ||
          template?.fromEmail ||
          template?.from
      );

      const outcome = await executeSesBatchWave({
        env,
        template,
        leads,
        assetBase,
        rotateSenders: body?.rotateSenders !== false,
        subdomainsOnly: Boolean(body?.subdomainsOnly),
        enforceWarmupCap: Boolean(body?.enforceWarmupCap),
        allowDuplicateResend: Boolean(body?.allowDuplicateResend),
        resubscribeIfSuppressed: Boolean(body?.resubscribeIfSuppressed),
        requestedSenderEmail: requestedSender,
        testerEmail: callerEmail || undefined,
        campaignId,
      });

      return jsonResponse(
        {
          success: true,
          campaignId,
          sentCount: outcome.sentCount,
          totalRequested: leads.length,
          logs: outcome.logs,
        },
        200,
        origin
      );
    }

    // ------------------------------------------------------------------------
    // 10. SCHEDULED CAMPAIGNS & MULTI-WAVE SCHEDULER (R2 + CRON)
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/scheduled' && method === 'GET') {
      ctx.waitUntil(
        Promise.all([
          processDueScheduledCampaigns(env, assetBase),
          processDueWarmupTick(env, assetBase),
        ])
      );
      const campaigns = await loadScheduledCampaigns(env);
      return jsonResponse({ success: true, campaigns }, 200, origin);
    }

    if (pathname === '/api/email/scheduled/sync' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const deletedSet = new Set<string>(
        Array.isArray(body?.deletedIds) ? body.deletedIds : []
      );
      const serverCampaigns = (await loadScheduledCampaigns(env)).filter(
        (c) => !deletedSet.has(c.id)
      );
      const serverMap = new Map(serverCampaigns.map((c) => [c.id, c]));
      let dirty = deletedSet.size > 0;

      if (Array.isArray(body?.clientCampaigns)) {
        for (const cc of body.clientCampaigns) {
          if (!cc?.id || deletedSet.has(cc.id)) continue;
          if (!serverMap.has(cc.id)) {
            serverCampaigns.push(cc);
            serverMap.set(cc.id, cc);
            dirty = true;
          } else {
            const existing = serverMap.get(cc.id)!;
            if ((cc.sentCount || 0) > (existing.sentCount || 0)) {
              existing.sentCount = cc.sentCount;
              dirty = true;
            }
            if (cc.status === 'COMPLETED' && existing.status !== 'COMPLETED') {
              existing.status = 'COMPLETED';
              existing.completedAt =
                cc.completedAt || existing.completedAt || new Date().toISOString();
              dirty = true;
            }
          }
        }
      }

      if (dirty) {
        await saveScheduledCampaigns(env, serverCampaigns);
      }
      return jsonResponse({ success: true, campaigns: serverCampaigns }, 200, origin);
    }

    if (
      (pathname === '/api/email/schedule' || pathname === '/api/email/schedule-batches') &&
      method === 'POST'
    ) {
      const body: any = await request.json().catch(() => ({}));
      const rawLeads = Array.isArray(body?.leads) ? body.leads : [];
      const startIso = body?.startTime || body?.scheduledTime;
      if (rawLeads.length === 0 || !startIso) {
        return jsonResponse(
          { error: 'leads array and scheduledTime/startTime are required.' },
          400,
          origin
        );
      }

      const startDate = new Date(startIso);
      if (Number.isNaN(startDate.getTime())) {
        return jsonResponse({ error: 'Invalid scheduled send date/time.' }, 400, origin);
      }

      const allowDuplicateResend = Boolean(body?.allowDuplicateResend);
      const expandMultiEmails = body?.expandMultiEmails !== false;
      const expanded = expandMultiEmailLeadsInWaveOrder(rawLeads, expandMultiEmails);

      const seenEmails = new Set<string>();
      const validLeads: any[] = [];
      let skippedDuplicates = 0;
      let skippedAlreadySent = 0;

      for (const l of expanded) {
        if (l?.campaignStage === 'ice-cold') continue;
        const em = extractCanonicalEmail(l?.primaryContact?.email || l?.email || '');
        if (!em || !em.includes('@')) continue;

        if (seenEmails.has(em)) {
          skippedDuplicates++;
          continue;
        }
        seenEmails.add(em);

        if (!allowDuplicateResend) {
          const recent = await wasEmailSentWithin24h(env, em, {
            bypassForTesterEmail: callerEmail || undefined,
          });
          if (recent.sent) {
            skippedAlreadySent++;
            continue;
          }
        }
        validLeads.push(l);
      }

      if (validLeads.length === 0) {
        return jsonResponse(
          {
            error:
              skippedAlreadySent > 0
                ? `All ${skippedAlreadySent} selected lead(s) were contacted within the last 24 hours.`
                : 'Cannot schedule campaign: No valid uncontacted leads remaining.',
          },
          400,
          origin
        );
      }

      const requestedSize =
        pathname === '/api/email/schedule-batches'
          ? Number(body?.batchSize) || 35
          : 35;
      const batchSize = Math.min(Math.max(1, requestedSize), 35);
      const intervalMins = Math.max(1, parseInt(String(body?.intervalMinutes), 10) || 45);
      const antiSpamJitter = body?.antiSpamJitter !== false;
      const jitterRangeMinutes = parseInt(String(body?.jitterRangeMinutes), 10) || 5;
      const intervalCadenceType = String(body?.intervalCadenceType || 'RANDOM_INTERVAL');
      const subdomainsOnly = Boolean(body?.subdomainsOnly);
      const pinWaveSender = Boolean(body?.pinWaveSender);
      const waveSenderOverrides = body?.waveSenderOverrides || {};
      const track: 'GENERAL' | 'FOLLOW_UP' =
        body?.campaignTrack === 'FOLLOW_UP' ? 'FOLLOW_UP' : 'GENERAL';

      const breakupEnabled = Boolean(
        body?.batchBreakup?.enabled && body?.batchBreakup?.resumeDateTime
      );
      const breakupAfterWaves = Math.max(
        1,
        parseInt(String(body?.batchBreakup?.wavesBeforeBreak), 10) || 1
      );
      const breakupResumeDate = breakupEnabled
        ? new Date(body.batchBreakup.resumeDateTime)
        : null;
      const hasValidBreakup = Boolean(
        breakupResumeDate && !Number.isNaN(breakupResumeDate.getTime())
      );

      const campaigns = await loadScheduledCampaigns(env);
      pruneOverlappingScheduledWaves(campaigns, seenEmails);

      const waveBuckets = partitionLeadsIntoUserSafeWaves(
        validLeads,
        batchSize,
        expandMultiEmails
      );
      const totalBatches = waveBuckets.length;
      const senderPool = subdomainsOnly
        ? ALL_SENDERS.filter((s) => s.isSubdomain)
        : ALL_SENDERS;
      const activePool = senderPool.length > 0 ? senderPool : ALL_SENDERS;

      const createdCampaigns: ScheduledCampaign[] = [];
      const prefix =
        body?.namePrefix ||
        body?.name ||
        `SES Wave (${batchSize} every ${intervalMins}m)`;
      let rollingMs = startDate.getTime();

      for (let i = 0; i < totalBatches; i++) {
        const bucket = waveBuckets[i];
        let waveDate: Date;

        if (i === 0) {
          waveDate = new Date(rollingMs);
        } else if (hasValidBreakup && i === breakupAfterWaves) {
          rollingMs = breakupResumeDate!.getTime();
          waveDate = new Date(rollingMs);
        } else {
          let stepMins = intervalMins;
          if (
            pathname === '/api/email/schedule-batches' &&
            (antiSpamJitter || intervalCadenceType === 'RANDOM_INTERVAL')
          ) {
            const maxJitter = Math.min(Math.floor(intervalMins * 0.4), jitterRangeMinutes);
            if (maxJitter > 0) {
              const jitter =
                Math.floor(Math.random() * (maxJitter * 2 + 1)) - maxJitter;
              stepMins = Math.max(2, intervalMins + jitter);
            }
          }
          rollingMs += stepMins * 60 * 1000;
          waveDate = new Date(rollingMs);
        }

        const assignedSender =
          waveSenderOverrides && waveSenderOverrides[i]
            ? normalizeOfficialSenderEmail(waveSenderOverrides[i])
            : activePool[i % activePool.length].email;

        const waveName =
          totalBatches > 1
            ? `${track === 'FOLLOW_UP' ? '[FOLLOW-UP] ' : ''}${prefix} [Batch ${
                i + 1
              }/${totalBatches} • ${bucket.length} Leads]`
            : `${track === 'FOLLOW_UP' ? '[FOLLOW-UP] ' : ''}${prefix}`;

        const camp: ScheduledCampaign = {
          id: `sched_${Date.now()}_${i + 1}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'CAMPAIGN_WAVE',
          name: waveName,
          campaignTrack: track,
          scheduledTime: waveDate.toISOString(),
          createdAt: new Date().toISOString(),
          status: 'SCHEDULED',
          testerEmail: callerEmail || undefined,
          subdomainsOnly,
          pinnedWaveSender: pinWaveSender,
          template: {
            ...(body?.template || {}),
            senderEmail: assignedSender,
            rotateSenders: !pinWaveSender,
            allowDuplicateResend,
          },
          leads: bucket,
          totalRecipients: bucket.length,
          sentCount: 0,
          logs: [],
        };

        createdCampaigns.push(camp);
        campaigns.unshift(camp);
      }

      await saveScheduledCampaigns(env, campaigns);
      return jsonResponse(
        {
          success: true,
          totalBatches,
          totalLeads: validLeads.length,
          skippedDuplicates,
          skippedAlreadySent,
          batchSize,
          intervalMinutes: intervalMins,
          antiSpamJitter,
          rotateSenders: !pinWaveSender,
          campaign: createdCampaigns[0],
          campaigns: createdCampaigns,
          message: `Scheduled ${totalBatches} SES wave(s) for ${validLeads.length} unique recipients.`,
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/scheduled/hard-stop-all' && method === 'POST') {
      const campaigns = await loadScheduledCampaigns(env);
      let stoppedCount = 0;
      for (const c of campaigns) {
        if (c.status === 'SCHEDULED' || c.status === 'PROCESSING') {
          hardStoppedCampaignIds.add(c.id);
          c.status = 'CANCELLED';
          c.logs.push({
            email: 'SYSTEM',
            company: c.name,
            status: 'ERROR',
            message: 'Campaign aborted via Global Hard Stop trigger.',
            timestamp: new Date().toISOString(),
          });
          stoppedCount++;
        }
      }
      await saveScheduledCampaigns(env, campaigns);
      return jsonResponse(
        {
          success: true,
          stoppedCount,
          message: `Emergency Hard Stop executed: ${stoppedCount} campaign(s) aborted.`,
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/scheduled/reignite-flow' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const intervalMins = Math.max(1, Number(body?.intervalMinutes) || 6);
      const requestedTrack =
        body?.campaignTrack === 'FOLLOW_UP'
          ? 'FOLLOW_UP'
          : body?.campaignTrack === 'GENERAL'
          ? 'GENERAL'
          : null;

      const campaigns = await loadScheduledCampaigns(env);
      const incomplete = campaigns.filter((c) => {
        if (c.status === 'COMPLETED' || c.status === 'PROCESSING') return false;
        if (requestedTrack) {
          return (c.campaignTrack || 'GENERAL') === requestedTrack;
        }
        return true;
      });

      if (incomplete.length === 0) {
        return jsonResponse(
          { error: 'No incomplete or stopped waves found to re-ignite.' },
          400,
          origin
        );
      }

      incomplete.sort((a, b) => {
        const matchA = a.name.match(/Batch\s+(\d+)\/(\d+)/i);
        const matchB = b.name.match(/Batch\s+(\d+)\/(\d+)/i);
        if (matchA && matchB) {
          return parseInt(matchA[1], 10) - parseInt(matchB[1], 10);
        }
        return (
          new Date(a.createdAt || a.scheduledTime).getTime() -
          new Date(b.createdAt || b.scheduledTime).getTime()
        );
      });

      const now = Date.now();
      let rollingMs = now;
      incomplete.forEach((camp, idx) => {
        hardStoppedCampaignIds.delete(camp.id);
        const sendDate =
          idx === 0
            ? new Date(now - 3000)
            : new Date((rollingMs += intervalMins * 60 * 1000));
        camp.scheduledTime = sendDate.toISOString();
        camp.status = 'SCHEDULED';
        camp.error = undefined;
        if (camp.template) {
          camp.template.senderEmail = normalizeOfficialSenderEmail(
            camp.template.senderEmail
          );
        }
        camp.logs.push({
          email: 'SYSTEM',
          company: camp.name,
          status: 'SUCCESS',
          message: `Flow Re-Ignited: Scheduled for ${sendDate.toISOString()}`,
          timestamp: new Date().toISOString(),
        });
      });

      await saveScheduledCampaigns(env, campaigns);
      ctx.waitUntil(processDueScheduledCampaigns(env, assetBase));

      return jsonResponse(
        {
          success: true,
          resumedCount: incomplete.length,
          completedCount: campaigns.filter((c) => c.status === 'COMPLETED').length,
          totalWaves: campaigns.length,
          nextWaveName: incomplete[0].name,
          message: `Flow Re-Ignited from "${incomplete[0].name}" across ${incomplete.length} wave(s).`,
          campaigns,
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/scheduled' && method === 'DELETE') {
      hardStoppedCampaignIds.clear();
      await saveScheduledCampaigns(env, []);
      return jsonResponse(
        { success: true, message: 'All scheduled campaigns cleared.' },
        200,
        origin
      );
    }

    const schedActionMatch = pathname.match(
      /^\/api\/email\/scheduled\/([^/]+)(?:\/(cancel|hard-stop|trigger-now|retrigger|remove-lead|reignite-from))?$/
    );
    if (schedActionMatch) {
      const [, campId, action] = schedActionMatch;
      const campaigns = await loadScheduledCampaigns(env);
      const target = campaigns.find((c) => c.id === campId);

      if (method === 'DELETE' && !action) {
        hardStoppedCampaignIds.delete(campId);
        await saveScheduledCampaigns(
          env,
          campaigns.filter((c) => c.id !== campId)
        );
        return jsonResponse({ success: true, message: 'Scheduled campaign removed.' }, 200, origin);
      }

      if (!target) {
        return jsonResponse({ error: 'Scheduled campaign not found.' }, 404, origin);
      }

      if (method === 'PATCH' && !action) {
        if (target.status === 'PROCESSING' || target.status === 'COMPLETED') {
          return jsonResponse(
            { error: `Cannot edit campaign while status is ${target.status}.` },
            400,
            origin
          );
        }
        const body: any = await request.json().catch(() => ({}));
        if (typeof body?.name === 'string' && body.name.trim()) {
          target.name = body.name.trim();
        }
        if (body?.scheduledTime) {
          const d = new Date(body.scheduledTime);
          if (Number.isNaN(d.getTime())) {
            return jsonResponse({ error: 'Invalid scheduledTime.' }, 400, origin);
          }
          target.scheduledTime = d.toISOString();
        }
        if (body?.campaignTrack === 'GENERAL' || body?.campaignTrack === 'FOLLOW_UP') {
          target.campaignTrack = body.campaignTrack;
        }
        target.template = target.template || {};
        if (typeof body?.subject === 'string') target.template.subject = body.subject;
        if (typeof body?.htmlBody === 'string') target.template.htmlBody = body.htmlBody;
        if (typeof body?.senderEmail === 'string' && body.senderEmail.trim()) {
          target.template.senderEmail = normalizeOfficialSenderEmail(body.senderEmail);
        }
        if (typeof body?.senderName === 'string') {
          target.template.senderName = body.senderName;
        }
        await saveScheduledCampaigns(env, campaigns);
        return jsonResponse({ success: true, campaign: target }, 200, origin);
      }

      if (method === 'POST' && (action === 'cancel' || action === 'hard-stop')) {
        hardStoppedCampaignIds.add(campId);
        target.status = 'CANCELLED';
        target.logs.push({
          email: 'SYSTEM',
          company: target.name,
          status: 'ERROR',
          message: 'Campaign halted via HARD STOP cancellation.',
          timestamp: new Date().toISOString(),
        });
        await saveScheduledCampaigns(env, campaigns);
        return jsonResponse(
          {
            success: true,
            campaign: target,
            message: `Emergency HARD STOP applied to "${target.name}".`,
          },
          200,
          origin
        );
      }

      if (method === 'POST' && (action === 'trigger-now' || action === 'retrigger')) {
        hardStoppedCampaignIds.delete(campId);
        target.testerEmail = callerEmail || target.testerEmail;
        target.scheduledTime = new Date(Date.now() - 2000).toISOString();
        target.status = 'SCHEDULED';
        await saveScheduledCampaigns(env, campaigns);
        ctx.waitUntil(processDueScheduledCampaigns(env, assetBase));
        return jsonResponse(
          {
            success: true,
            campaign: target,
            message: `Wave "${target.name}" triggered immediately via Amazon SES.`,
          },
          200,
          origin
        );
      }

      if (method === 'POST' && action === 'remove-lead') {
        const body: any = await request.json().catch(() => ({}));
        const targetEmail = extractCanonicalEmail(body?.email);
        const leadId = body?.leadId;
        const before = (target.leads || []).length;

        target.leads = (target.leads || []).filter((l: any) => {
          if (leadId && l.id === leadId) return false;
          const em = extractCanonicalEmail(l?.primaryContact?.email || l?.email || '');
          if (targetEmail && em === targetEmail) return false;
          return true;
        });
        target.totalRecipients = target.leads.length;
        await saveScheduledCampaigns(env, campaigns);

        return jsonResponse(
          {
            success: true,
            removedCount: before - target.totalRecipients,
            remainingRecipients: target.totalRecipients,
            campaign: target,
          },
          200,
          origin
        );
      }

      if (method === 'POST' && action === 'reignite-from') {
        const body: any = await request.json().catch(() => ({}));
        const stepMs = Math.max(1, Number(body?.intervalMinutes) || 6) * 60 * 1000;
        const pending = campaigns.filter(
          (c) => c.status !== 'COMPLETED' && c.status !== 'PROCESSING'
        );
        pending.sort((a, b) => {
          const matchA = a.name.match(/Batch\s+(\d+)\/(\d+)/i);
          const matchB = b.name.match(/Batch\s+(\d+)\/(\d+)/i);
          if (matchA && matchB) {
            return parseInt(matchA[1], 10) - parseInt(matchB[1], 10);
          }
          return (
            new Date(a.createdAt || a.scheduledTime).getTime() -
            new Date(b.createdAt || b.scheduledTime).getTime()
          );
        });

        const startIdx = pending.findIndex((c) => c.id === campId);
        const slice = startIdx >= 0 ? pending.slice(startIdx) : pending;
        const now = Date.now();
        slice.forEach((c, idx) => {
          hardStoppedCampaignIds.delete(c.id);
          c.status = 'SCHEDULED';
          c.scheduledTime = new Date(idx === 0 ? now - 2000 : now + idx * stepMs).toISOString();
        });

        await saveScheduledCampaigns(env, campaigns);
        ctx.waitUntil(processDueScheduledCampaigns(env, assetBase));
        return jsonResponse(
          {
            success: true,
            resumedCount: slice.length,
            campaigns,
            message: `Re-ignited ${slice.length} wave(s) starting from "${target.name}".`,
          },
          200,
          origin
        );
      }
    }

    // ------------------------------------------------------------------------
    // 11. CUSTOM EMAIL TEMPLATES PERSISTENCE (R2)
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/templates') {
      if (method === 'GET') {
        const templates = await readR2Json<any[]>(env, R2_KEYS.CUSTOM_TEMPLATES, []);
        return jsonResponse({ success: true, templates }, 200, origin);
      }
      if (method === 'POST') {
        const tmpl: any = await request.json().catch(() => ({}));
        if (!tmpl || !tmpl.subject) {
          return jsonResponse(
            { error: 'Valid template with subject is required.' },
            400,
            origin
          );
        }
        const templates = await readR2Json<any[]>(env, R2_KEYS.CUSTOM_TEMPLATES, []);
        const id = tmpl.id || `custom_tmpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const saved = {
          ...tmpl,
          id,
          updatedAt: new Date().toISOString(),
        };
        const idx = templates.findIndex((t) => t.id === id);
        if (idx >= 0) templates[idx] = saved;
        else templates.unshift(saved);

        await writeR2Json(env, R2_KEYS.CUSTOM_TEMPLATES, templates);
        return jsonResponse(
          {
            success: true,
            template: saved,
            message: 'Template draft saved to R2.',
          },
          200,
          origin
        );
      }
    }

    const delTmplMatch = pathname.match(/^\/api\/email\/templates\/([^/]+)$/);
    if (delTmplMatch && method === 'DELETE') {
      const id = decodeURIComponent(delTmplMatch[1]);
      const templates = await readR2Json<any[]>(env, R2_KEYS.CUSTOM_TEMPLATES, []);
      await writeR2Json(
        env,
        R2_KEYS.CUSTOM_TEMPLATES,
        templates.filter((t) => t.id !== id)
      );
      return jsonResponse({ success: true, message: 'Template draft removed.' }, 200, origin);
    }

    // ------------------------------------------------------------------------
    // 12. AWS SES MULTI-DOMAIN WARM-UP ENGINE (10 MESSAGES + 4 SEEDS, R2)
    // ------------------------------------------------------------------------
    if (pathname === '/api/email/warmup/status' && method === 'GET') {
      const state = await loadWarmupState(env);
      const hasSes = isSesConfigured(env);
      const senders = await Promise.all(
        getAllConfiguredSenders().map(async (s) => ({
          id: s.id,
          name: s.name,
          email: s.email,
          domain: s.domain,
          isSubdomain: s.isSubdomain,
          isDefault: s.isDefault,
          hasPassword: hasSes,
          sentToday: await getSubdomainSentToday(env, s.domain),
          dailyLimit: state.config.dailyLimitPerSender,
        }))
      );
      const junkers = WARMUP_SEEDS.map((j) => ({
        ...j,
        envVarName: 'AWS_SECRET_ACCESS_KEY (SES v2)',
        hasPassword: hasSes,
      }));

      return jsonResponse(
        {
          success: true,
          config: state.config,
          senders,
          junkers,
          logs: state.logs.slice(0, 100),
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/warmup/config' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const state = await loadWarmupState(env);
      const current = state.config;

      state.config = {
        ...current,
        enabled: typeof body?.enabled === 'boolean' ? body.enabled : current.enabled,
        dailyLimitPerSender: Math.min(
          50,
          Math.max(1, Number(body?.dailyLimitPerSender) || current.dailyLimitPerSender)
        ),
        intervalMinutes: Math.min(
          240,
          Math.max(5, Number(body?.intervalMinutes) || current.intervalMinutes)
        ),
        enableReplies:
          typeof body?.enableReplies === 'boolean'
            ? body.enableReplies
            : current.enableReplies,
        activeSenders: Array.isArray(body?.activeSenders)
          ? body.activeSenders.map((s: string) => normalizeOfficialSenderEmail(s))
          : current.activeSenders,
        activeJunkers: Array.isArray(body?.activeJunkers)
          ? body.activeJunkers
          : current.activeJunkers,
        messages:
          Array.isArray(body?.messages) && body.messages.length === 10
            ? body.messages.map((m: any, idx: number) => ({
                id: idx + 1,
                subject: String(m.subject || DEFAULT_WARMUP_MESSAGES[idx].subject).trim(),
                body: String(m.body || DEFAULT_WARMUP_MESSAGES[idx].body).trim(),
                replyBody: String(
                  m.replyBody || DEFAULT_WARMUP_MESSAGES[idx].replyBody
                ).trim(),
              }))
            : current.messages,
      };

      await saveWarmupState(env, state);
      if (state.config.enabled) {
        ctx.waitUntil(processDueWarmupTick(env, assetBase));
      }

      return jsonResponse(
        {
          success: true,
          config: state.config,
          message: 'Email warm-up configuration saved.',
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/warmup/run-now' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const outcome = await dispatchSingleWarmupEmail(env, assetBase, {
        senderEmail: body?.senderEmail || undefined,
        junkerEmail: body?.junkerEmail || undefined,
        respectDailyLimit: false,
        testerEmail: callerEmail || undefined,
      });

      return jsonResponse(
        {
          success: outcome.success,
          skipped: outcome.skipped,
          reason: outcome.reason,
          results: outcome.entry ? [outcome.entry] : [],
          logs: outcome.logs.slice(0, 100),
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/warmup/reset-messages' && method === 'POST') {
      const state = await loadWarmupState(env);
      state.config.messages = DEFAULT_WARMUP_MESSAGES.map((m) => ({ ...m }));
      await saveWarmupState(env, state);
      return jsonResponse(
        {
          success: true,
          config: state.config,
          message: 'Reset all 10 warm-up messages to defaults.',
        },
        200,
        origin
      );
    }

    if (pathname === '/api/email/warmup/logs' && method === 'DELETE') {
      const state = await loadWarmupState(env);
      state.logs = [];
      await saveWarmupState(env, state);
      return jsonResponse({ success: true, logs: [] }, 200, origin);
    }

    return jsonResponse(
      { error: `Route not found on jhn-finance-router: ${method} ${pathname}` },
      404,
      origin
    );
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const assetBase = getPublicAppBaseUrl(env);
    ctx.waitUntil(
      Promise.all([
        processDueScheduledCampaigns(env, assetBase),
        processDueWarmupTick(env, assetBase),
      ])
    );
  },

  async email(
    message: WorkerInboundEmailMessage,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const rawBytes = await streamToUint8Array(message.raw);
        if (rawBytes.byteLength > 0) {
          await ingestRawMimeEmail(env, rawBytes, {
            from: message.from,
            to: message.to,
            messageId: message.headers.get('message-id') || undefined,
          });
        }
      })()
    );
  },
};
