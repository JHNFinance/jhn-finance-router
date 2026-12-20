export interface Env {
  // Amazon SES v2 Credentials (us-east-2 / Ohio)
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_REGION?: string;
  SES_CONFIGURATION_SET?: string;

  // Centralized JHN Finance Reply-To & App URLs
  JHNFINANCE_REPLY_TO?: string; // Defaults to insurance@jhnfinance.net
  PUBLIC_APP_URL?: string; // Defaults to https://bc.jhnfinance.net
  PUBLIC_ASSET_BASE_URL?: string;

  // Security Gate & Webhook Secrets
  MASTER_PASSWORD?: string;
  ADMIN_PASSWORD?: string;
  JHN_MASTER_PASSWORD?: string;
  SESSION_SECRET?: string;
  UNSUB_SECRET?: string;
  ALLOWED_EMAILS?: string;
  INBOUND_SECRET?: string;
  EXCHANGE_WEBHOOK_SECRET?: string;
  ROUTER_API_KEY?: string;

  // External Search & Verification Keys (Optional)
  GEMINI_API_KEY?: string;
  GOOGLE_API_KEY?: string;
  GOOGLE_SEARCH_API_KEY?: string;
  GOOGLE_SEARCH_ENGINE_CX?: string;
  BRAVE_API_KEY?: string;
  BRAVE_SEARCH_API_KEY?: string;
  ZEROBOUNCE_API_KEY?: string;

  // Warm-Up Controls
  DAILY_WARMUP_CAP_PER_SUBDOMAIN?: string;

  // Native Cloudflare R2 Binding (supports either B2C_BUCKET or b2c_binding)
  B2C_BUCKET?: R2Bucket;
  b2c_binding?: R2Bucket;

  // Optional Legacy KV Fallback & Metadata
  SCHEDULED_CAMPAIGNS?: KVNamespace;
  R2_BUCKET_NAME?: string;
  R2_ENDPOINT?: string;
}

export type SiloBrand = 'jhnfinance';

export type SuppressionReason =
  | 'unsubscribe'
  | 'hard_bounce'
  | 'complaint'
  | 'manual'
  | 'pause_3_6'
  | 'pause_next_year';

export interface SuppressionRecord {
  email: string;
  brand: SiloBrand | 'all';
  reason: SuppressionReason;
  campaignId?: string;
  diagnosticCode?: string;
  createdAt: string;
}

export interface SubscriptionSwitchResult {
  email: string;
  subscribed: boolean;
  brand: SiloBrand | 'all';
  previousRecord?: SuppressionRecord;
  activeSuppression: SuppressionRecord | null;
  message: string;
}

export type DeliveryEventType =
  | 'Send'
  | 'Delivery'
  | 'Bounce'
  | 'Complaint'
  | 'Open'
  | 'Click'
  | 'Reject';

export interface DeliveryReceiptRecord {
  messageId: string;
  email: string;
  brand?: SiloBrand;
  campaignId?: string;
  senderEmail?: string;
  subject?: string;
  eventType: DeliveryEventType;
  bounceType?: string;
  bounceSubType?: string;
  diagnosticCode?: string;
  linkClicked?: string;
  timestamp: string;
}

export interface StoredUser {
  email: string;
  passwordHash?: string;
  salt?: string;
  name?: string;
  createdAt: string;
  lastLogin: string;
}

export interface LeadInteractionRecord {
  leadId: string;
  companyName: string;
  contactName?: string;
  contactTitle?: string;
  email: string;
  sentAt: string;
  subject: string;
  templateName: string;
  category: string;
  prefaceSummary: string;
  touchNumber: number;
  campaignId?: string;
  sesMessageId?: string;
  contactedEmails?: string[];
}

export interface CustomQueueRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  createdAt: string;
  leadIds: string[];
  color?: string;
}

export interface DispatchedLedgerEntry {
  sentAt: number;
  subject: string;
  campaignId?: string;
  senderUsed?: string;
}

export interface BinaryObjectResult {
  bytes: Uint8Array;
  contentType: string;
  size: number;
  uploadedAt: string;
}

// ============================================================================
// R2 OBJECT KEYS (ISOLATED INSIDE b2c-search-intelligence BUCKET)
// ============================================================================
export const R2_KEYS = {
  USERS: 'b2c/users.json',
  OTP_STORE: 'b2c/active-otps.json',
  TEMP_TOKENS: 'b2c/temp-tokens.json',
  LEADS: 'b2c/leads.json',
  UPLOAD_FOLDERS: 'b2c/upload-folders.json',
  SCHEDULED_CAMPAIGNS: 'b2c/scheduled-campaigns.json',
  CUSTOM_TEMPLATES: 'b2c/custom-templates.json',
  INTERACTIONS: 'b2c/interactions.json',
  CUSTOM_QUEUES: 'b2c/custom-queues.json',
  DISPATCHED_LEDGER: 'b2c/dispatched-ledger.json',
  ROTATION_STATE: 'b2c/rotation-state.json',
  WARMUP_STATE: 'b2c/warmup-state.json',
  SUPPRESSIONS: 'b2c/suppression-list.json',
  RECEIPTS: 'b2c/delivery-receipts.json',
  WARMUP_COUNTERS: 'b2c/warmup-daily-counters.json',
} as const;

// In-memory fallback map used only if neither R2 nor KV is bound in local dev
const memoryJsonFallback = new Map<string, string>();
const memoryBinaryFallback = new Map<string, BinaryObjectResult>();

export function getR2Bucket(env: Env): R2Bucket | null {
  return env.B2C_BUCKET ?? env.b2c_binding ?? null;
}

export function isR2Configured(env: Env): boolean {
  return Boolean(getR2Bucket(env));
}

export function getBucketDisplayName(env: Env): string {
  return (env.R2_BUCKET_NAME || 'b2c-search-intelligence').trim();
}

// ============================================================================
// EMAIL & BINARY ENCODING HELPERS (PURE WEB STANDARDS — ZERO NODE BUFFER)
// ============================================================================
export function extractCanonicalEmail(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const angleMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  if (angleMatch?.[1]) return angleMatch[1].trim().toLowerCase();
  const simpleMatch = trimmed.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (simpleMatch?.[0]) return simpleMatch[0].trim().toLowerCase();
  return trimmed.replace(/^["'<(\s]+|["'>)\s]+$/g, '').toLowerCase();
}

export function extractDomainFromEmail(raw?: string | null): string {
  const clean = extractCanonicalEmail(raw);
  const atIdx = clean.lastIndexOf('@');
  return atIdx > 0 ? clean.slice(atIdx + 1).trim().toLowerCase() : '';
}

export function base64ToUint8Array(base64Input: string): Uint8Array {
  const cleaned = base64Input.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

// ============================================================================
// CORE JSON & BINARY R2 READ / WRITE PRIMITIVES
// ============================================================================
export async function readR2Json<T>(env: Env, key: string, fallback: T): Promise<T> {
  const bucket = getR2Bucket(env);
  if (bucket) {
    try {
      const obj = await bucket.get(key);
      if (obj) {
        const text = await obj.text();
        if (text.trim()) {
          return JSON.parse(text) as T;
        }
      }
    } catch (err: any) {
      console.warn(`[R2 Storage] Failed reading JSON key "${key}":`, err?.message || err);
    }
  }

  if (env.SCHEDULED_CAMPAIGNS) {
    try {
      const kvRaw = await env.SCHEDULED_CAMPAIGNS.get(key);
      if (kvRaw) {
        return JSON.parse(kvRaw) as T;
      }
    } catch {}
  }

  const memRaw = memoryJsonFallback.get(key);
  if (memRaw) {
    try {
      return JSON.parse(memRaw) as T;
    } catch {}
  }

  return fallback;
}

export async function writeR2Json<T>(env: Env, key: string, data: T): Promise<void> {
  const serialized = JSON.stringify(data, null, 2);
  memoryJsonFallback.set(key, serialized);

  const bucket = getR2Bucket(env);
  if (bucket) {
    await bucket.put(key, serialized, {
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'private, no-store',
      },
    });
    return;
  }

  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(key, serialized);
  }
}

export async function deleteR2Key(env: Env, key: string): Promise<void> {
  memoryJsonFallback.delete(key);
  memoryBinaryFallback.delete(key);

  const bucket = getR2Bucket(env);
  if (bucket) {
    await bucket.delete(key).catch(() => {});
  }
  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.delete(key).catch(() => {});
  }
}

export async function putBinaryObject(
  env: Env,
  params: {
    key: string;
    body: Uint8Array | ArrayBuffer | string;
    contentType: string;
    cacheControl?: string;
  }
): Promise<void> {
  const bytes =
    typeof params.body === 'string'
      ? new TextEncoder().encode(params.body)
      : params.body instanceof Uint8Array
      ? params.body
      : new Uint8Array(params.body);

  const bucket = getR2Bucket(env);
  if (bucket) {
    await bucket.put(params.key, bytes, {
      httpMetadata: {
        contentType: params.contentType,
        cacheControl: params.cacheControl || 'private, no-store',
      },
    });
    return;
  }

  memoryBinaryFallback.set(params.key, {
    bytes,
    contentType: params.contentType,
    size: bytes.byteLength,
    uploadedAt: new Date().toISOString(),
  });
}

export async function getBinaryObject(
  env: Env,
  key: string
): Promise<BinaryObjectResult | null> {
  const bucket = getR2Bucket(env);
  if (bucket) {
    const obj = await bucket.get(key);
    if (!obj) return null;
    const ab = await obj.arrayBuffer();
    return {
      bytes: new Uint8Array(ab),
      contentType: obj.httpMetadata?.contentType || 'application/octet-stream',
      size: obj.size,
      uploadedAt: obj.uploaded ? obj.uploaded.toISOString() : new Date().toISOString(),
    };
  }

  return memoryBinaryFallback.get(key) ?? null;
}

export async function listObjectMeta(
  env: Env,
  prefix: string,
  limit = 200
): Promise<Array<{ key: string; size: number; uploadedAt: string }>> {
  const bucket = getR2Bucket(env);
  if (bucket) {
    const listed = await bucket.list({ prefix, limit });
    return listed.objects.map((o) => ({
      key: o.key,
      size: o.size,
      uploadedAt: o.uploaded ? o.uploaded.toISOString() : new Date().toISOString(),
    }));
  }

  const out: Array<{ key: string; size: number; uploadedAt: string }> = [];
  for (const [k, v] of memoryBinaryFallback.entries()) {
    if (k.startsWith(prefix)) {
      out.push({ key: k, size: v.size, uploadedAt: v.uploadedAt });
    }
  }
  for (const k of memoryJsonFallback.keys()) {
    if (k.startsWith(prefix)) {
      out.push({
        key: k,
        size: memoryJsonFallback.get(k)?.length || 0,
        uploadedAt: new Date().toISOString(),
      });
    }
  }
  return out.slice(0, limit);
}

export async function listObjectKeys(
  env: Env,
  prefix: string,
  limit = 200
): Promise<string[]> {
  const items = await listObjectMeta(env, prefix, limit);
  return items.map((i) => i.key);
}

// ============================================================================
// DEFAULT B2C CUSTOM QUEUES SEEDER
// ============================================================================
export function getDefaultB2cQueues(): CustomQueueRecord[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'queue_uninsured_1',
      name: 'High Priority Uninsured',
      description: 'Homeowners & commercial prospects prime for Mortgage Protection and Health reviews.',
      category: 'Health Optimization',
      createdAt: now,
      leadIds: [],
      color: 'violet',
    },
    {
      id: 'queue_hra_2',
      name: 'Tax-Free HRA & Rate Audit',
      description: 'Prospects queued for direct household ownership and rate comparison audits.',
      category: 'Tax-Free HRA',
      createdAt: now,
      leadIds: [],
      color: 'emerald',
    },
    {
      id: 'queue_followup_3',
      name: 'Follow-Up Sequence Wave',
      description: 'Saved prospects with Category Memory enabled for secondary multi-touch sequences.',
      category: 'Follow-Up Sequence',
      createdAt: now,
      leadIds: [],
      color: 'sky',
    },
  ];
}

export async function loadCustomQueues(env: Env): Promise<CustomQueueRecord[]> {
  const stored = await readR2Json<CustomQueueRecord[] | null>(env, R2_KEYS.CUSTOM_QUEUES, null);
  if (Array.isArray(stored) && stored.length > 0) {
    return stored;
  }
  const seeded = getDefaultB2cQueues();
  await writeR2Json(env, R2_KEYS.CUSTOM_QUEUES, seeded);
  return seeded;
}

export async function saveCustomQueues(env: Env, queues: CustomQueueRecord[]): Promise<void> {
  await writeR2Json(env, R2_KEYS.CUSTOM_QUEUES, queues);
}

// ============================================================================
// SUPPRESSION POOL & TWO-WAY RESUBSCRIBE SWITCH (R2 DURABLE)
// ============================================================================
export async function listSuppressedEmails(env: Env): Promise<SuppressionRecord[]> {
  const raw = await readR2Json<SuppressionRecord[]>(env, R2_KEYS.SUPPRESSIONS, []);
  const dedup = new Map<string, SuppressionRecord>();

  for (const item of Array.isArray(raw) ? raw : []) {
    const em = extractCanonicalEmail(item?.email);
    if (!em) continue;
    dedup.set(em, {
      ...item,
      email: em,
      brand: item.brand || 'all',
      createdAt: item.createdAt || new Date().toISOString(),
    });
  }

  return Array.from(dedup.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function addSuppressedEmail(
  env: Env,
  record: SuppressionRecord
): Promise<SuppressionRecord> {
  const cleanEmail = extractCanonicalEmail(record.email);
  const normalized: SuppressionRecord = {
    ...record,
    email: cleanEmail,
    brand: 'all',
    createdAt: record.createdAt || new Date().toISOString(),
  };
  if (!cleanEmail) return normalized;

  const current = await listSuppressedEmails(env);
  const map = new Map<string, SuppressionRecord>(current.map((r) => [r.email, r]));
  map.set(cleanEmail, normalized);

  await writeR2Json(env, R2_KEYS.SUPPRESSIONS, Array.from(map.values()));

  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(`suppress:${cleanEmail}`, normalized.createdAt).catch(
      () => {}
    );
  }
  return normalized;
}

export async function removeSuppressedEmail(env: Env, email: string): Promise<void> {
  const cleanEmail = extractCanonicalEmail(email);
  if (!cleanEmail) return;

  const current = await listSuppressedEmails(env);
  const filtered = current.filter((r) => r.email !== cleanEmail);
  await writeR2Json(env, R2_KEYS.SUPPRESSIONS, filtered);

  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.delete(`suppress:${cleanEmail}`).catch(() => {});
  }
}

export async function isEmailSuppressed(
  env: Env,
  email: string,
  options?: { bypassForTesterEmail?: string }
): Promise<{ suppressed: boolean; record?: SuppressionRecord; bypassedAsTester?: boolean }> {
  const cleanEmail = extractCanonicalEmail(email);
  if (!cleanEmail) return { suppressed: false };

  const cleanTester = extractCanonicalEmail(options?.bypassForTesterEmail);
  if (cleanTester && cleanEmail === cleanTester) {
    return { suppressed: false, bypassedAsTester: true };
  }

  const list = await listSuppressedEmails(env);
  const hit = list.find((r) => r.email === cleanEmail);
  if (hit) {
    return { suppressed: true, record: hit };
  }

  if (env.SCHEDULED_CAMPAIGNS) {
    const legacyHit = await env.SCHEDULED_CAMPAIGNS.get(`suppress:${cleanEmail}`);
    if (legacyHit) {
      return {
        suppressed: true,
        record: {
          email: cleanEmail,
          brand: 'all',
          reason: 'unsubscribe',
          createdAt: legacyHit,
        },
      };
    }
  }

  return { suppressed: false };
}

export async function setRecipientSubscriptionSwitch(
  env: Env,
  params: {
    email: string;
    subscribed: boolean;
    reason?: SuppressionReason;
    note?: string;
  }
): Promise<SubscriptionSwitchResult> {
  const cleanEmail = extractCanonicalEmail(params.email);
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    throw new Error('A valid email address is required to toggle subscription status.');
  }

  if (params.subscribed) {
    const existing = await isEmailSuppressed(env, cleanEmail);
    if (!existing.suppressed || !existing.record) {
      return {
        email: cleanEmail,
        subscribed: true,
        brand: 'all',
        activeSuppression: null,
        message: `${cleanEmail} is already active and subscribed.`,
      };
    }

    await removeSuppressedEmail(env, cleanEmail);
    return {
      email: cleanEmail,
      subscribed: true,
      brand: 'all',
      previousRecord: existing.record,
      activeSuppression: null,
      message: `${cleanEmail} has been resubscribed and removed from the JHN Finance unsubscribe pool.`,
    };
  }

  const saved = await addSuppressedEmail(env, {
    email: cleanEmail,
    brand: 'all',
    reason: params.reason || 'manual',
    diagnosticCode: params.note || 'Opted out via JHN Finance subscription switch',
    createdAt: new Date().toISOString(),
  });

  return {
    email: cleanEmail,
    subscribed: false,
    brand: 'all',
    activeSuppression: saved,
    message: `${cleanEmail} is now unsubscribed and blocked from JHN Finance email dispatches.`,
  };
}

// Synchronizes lead campaignStage ('ice-cold' vs active) across leads.json and upload-folders.json
export async function syncLeadSubscriptionStateInR2(
  env: Env,
  rawEmail: string,
  subscribed: boolean
): Promise<number> {
  const cleanEmail = extractCanonicalEmail(rawEmail);
  if (!cleanEmail) return 0;

  const [leads, folders] = await Promise.all([
    readR2Json<any[]>(env, R2_KEYS.LEADS, []),
    readR2Json<any[]>(env, R2_KEYS.UPLOAD_FOLDERS, []),
  ]);

  let touchedCount = 0;

  const applyToLead = (lead: any) => {
    if (!lead || typeof lead !== 'object') return;
    const primary = extractCanonicalEmail(lead.primaryContact?.email || lead.email || '');
    const allEmails = Array.isArray(lead.emails)
      ? lead.emails.map((e: any) => extractCanonicalEmail(String(e)))
      : [];
    if (primary !== cleanEmail && !allEmails.includes(cleanEmail)) return;

    if (!subscribed) {
      if (lead.campaignStage && lead.campaignStage !== 'ice-cold') {
        lead.previousCampaignStage = lead.campaignStage;
      }
      lead.campaignStage = 'ice-cold';
      if (lead.primaryContact) {
        lead.primaryContact.isVerified = false;
        lead.primaryContact.verificationStatus = 'VERIFIED_INVALID';
      }
    } else {
      if (lead.campaignStage === 'ice-cold') {
        lead.campaignStage = lead.previousCampaignStage || 'never-contacted';
      }
      if (lead.primaryContact) {
        lead.primaryContact.isVerified = true;
        lead.primaryContact.verificationStatus = 'VERIFIED_VALID';
      }
    }
    touchedCount++;
  };

  for (const lead of leads) applyToLead(lead);
  for (const folder of folders) {
    if (Array.isArray(folder?.leads)) {
      for (const lead of folder.leads) applyToLead(lead);
    }
  }

  if (touchedCount > 0) {
    await Promise.all([
      writeR2Json(env, R2_KEYS.LEADS, leads),
      writeR2Json(env, R2_KEYS.UPLOAD_FOLDERS, folders),
    ]);
  }

  return touchedCount;
}

// ============================================================================
// PER-DOMAIN DAILY WARM-UP COUNTERS & SES DELIVERY RECEIPTS
// ============================================================================
function getTodayDomainKey(domain: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return `${day}::${domain.toLowerCase().trim()}`;
}

export async function getDailyDomainCountersMap(
  env: Env
): Promise<Record<string, number>> {
  return readR2Json<Record<string, number>>(env, R2_KEYS.WARMUP_COUNTERS, {});
}

export async function getSubdomainSentToday(env: Env, domain: string): Promise<number> {
  if (!domain) return 0;
  const counters = await getDailyDomainCountersMap(env);
  return Number(counters[getTodayDomainKey(domain)]) || 0;
}

export async function incrementSubdomainSentToday(
  env: Env,
  domain: string
): Promise<number> {
  if (!domain) return 0;
  const counters = await getDailyDomainCountersMap(env);
  const todayPrefix = `${new Date().toISOString().slice(0, 10)}::`;
  const pruned: Record<string, number> = {};

  for (const [k, v] of Object.entries(counters)) {
    if (k.startsWith(todayPrefix)) {
      pruned[k] = Number(v) || 0;
    }
  }

  const key = getTodayDomainKey(domain);
  const next = (pruned[key] || 0) + 1;
  pruned[key] = next;

  await writeR2Json(env, R2_KEYS.WARMUP_COUNTERS, pruned);
  return next;
}

export function normalizeSesMessageId(rawId?: string | null): string {
  if (!rawId) return '';
  return String(rawId)
    .trim()
    .replace(/^<|>$/g, '')
    .replace(/@[a-z0-9.-]*amazonses\.com$/i, '')
    .replace(/[\/\\]/g, '_');
}

export async function recordDeliveryReceipt(
  env: Env,
  receipt: DeliveryReceiptRecord
): Promise<void> {
  const cleanMsgId = normalizeSesMessageId(receipt.messageId) || `msg_${Date.now()}`;
  const cleanEmail = extractCanonicalEmail(receipt.email);
  const existing = await readR2Json<DeliveryReceiptRecord[]>(env, R2_KEYS.RECEIPTS, []);

  const compositeKey = `${cleanMsgId}_${receipt.eventType}_${cleanEmail}`;
  const dedup = new Map<string, DeliveryReceiptRecord>();
  for (const r of Array.isArray(existing) ? existing : []) {
    const k = `${normalizeSesMessageId(r.messageId)}_${r.eventType}_${extractCanonicalEmail(r.email)}`;
    dedup.set(k, r);
  }

  const isNewSend = receipt.eventType === 'Send' && !dedup.has(compositeKey);
  const saved: DeliveryReceiptRecord = {
    ...receipt,
    brand: 'jhnfinance',
    messageId: cleanMsgId,
    email: cleanEmail,
    timestamp: receipt.timestamp || new Date().toISOString(),
  };

  dedup.set(compositeKey, saved);
  const trimmed = Array.from(dedup.values()).slice(-1500);
  await writeR2Json(env, R2_KEYS.RECEIPTS, trimmed);

  if (isNewSend && saved.senderEmail) {
    const domain = extractDomainFromEmail(saved.senderEmail);
    if (domain) {
      await incrementSubdomainSentToday(env, domain);
    }
  }
}

export async function listDeliveryReceipts(
  env: Env,
  limit = 250
): Promise<DeliveryReceiptRecord[]> {
  const list = await readR2Json<DeliveryReceiptRecord[]>(env, R2_KEYS.RECEIPTS, []);
  return (Array.isArray(list) ? list : [])
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, limit);
}

// ============================================================================
// 24-HOUR DUPLICATE SEND COOLDOWN LEDGER & INTERACTION TRACKING
// ============================================================================
const COOLDOWN_24H_MS = 24 * 60 * 60 * 1000;

export async function wasEmailSentWithin24h(
  env: Env,
  rawEmail: string,
  options?: { bypassForTesterEmail?: string }
): Promise<{ sent: boolean; reason?: string }> {
  const cleanEmail = extractCanonicalEmail(rawEmail);
  if (!cleanEmail) return { sent: false };

  const cleanTester = extractCanonicalEmail(options?.bypassForTesterEmail);
  if (cleanTester && cleanEmail === cleanTester) {
    return { sent: false };
  }

  if (env.SCHEDULED_CAMPAIGNS) {
    const kvHit = await env.SCHEDULED_CAMPAIGNS.get(`sent24h:${cleanEmail}`);
    if (kvHit) {
      return { sent: true, reason: `24h Cooldown Active (${kvHit})` };
    }
  }

  const ledger = await readR2Json<Record<string, DispatchedLedgerEntry>>(
    env,
    R2_KEYS.DISPATCHED_LEDGER,
    {}
  );
  const hit = ledger[cleanEmail];
  if (hit?.sentAt && Date.now() - hit.sentAt < COOLDOWN_24H_MS) {
    const hoursLeft = Math.max(
      1,
      Math.ceil((COOLDOWN_24H_MS - (Date.now() - hit.sentAt)) / (60 * 60 * 1000))
    );
    return {
      sent: true,
      reason: `24h Cooldown Active (${hoursLeft}h remaining until follow-up allowed)`,
    };
  }

  return { sent: false };
}

export async function recordDispatchedEmail24h(
  env: Env,
  params: {
    email: string;
    subject: string;
    campaignId?: string;
    senderUsed?: string;
  }
): Promise<void> {
  const cleanEmail = extractCanonicalEmail(params.email);
  if (!cleanEmail) return;

  const now = Date.now();
  const ledger = await readR2Json<Record<string, DispatchedLedgerEntry>>(
    env,
    R2_KEYS.DISPATCHED_LEDGER,
    {}
  );

  // Prune entries older than 7 days to keep JSON compact
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const nextLedger: Record<string, DispatchedLedgerEntry> = {};
  for (const [em, meta] of Object.entries(ledger)) {
    if (meta?.sentAt && now - meta.sentAt < sevenDaysMs) {
      nextLedger[em] = meta;
    }
  }

  nextLedger[cleanEmail] = {
    sentAt: now,
    subject: params.subject,
    campaignId: params.campaignId,
    senderUsed: params.senderUsed,
  };

  await writeR2Json(env, R2_KEYS.DISPATCHED_LEDGER, nextLedger);

  if (env.SCHEDULED_CAMPAIGNS) {
    await env.SCHEDULED_CAMPAIGNS.put(
      `sent24h:${cleanEmail}`,
      `Sent via ${params.campaignId || 'SES'} at ${new Date(now).toISOString()}`,
      { expirationTtl: 86400 }
    ).catch(() => {});
  }
}

export async function recordLeadInteractionInR2(
  env: Env,
  lead: any,
  template: Record<string, any>,
  meta?: { campaignId?: string; sesMessageId?: string }
): Promise<void> {
  if (!lead) return;
  const rawEmail = extractCanonicalEmail(lead.primaryContact?.email || lead.email || '');
  const rawCompany = String(lead.companyName || lead.homeAddress || 'Homeowner').trim();
  const baseLeadId =
    lead.originalLeadId ||
    lead.id ||
    rawCompany.replace(/\s+/g, '-').toLowerCase() ||
    (rawEmail ? `email:${rawEmail}` : 'unknown');

  const interactions = await readR2Json<Record<string, LeadInteractionRecord>>(
    env,
    R2_KEYS.INTERACTIONS,
    {}
  );

  const existingByLead = interactions[baseLeadId];
  const existingByEmail = rawEmail ? interactions[`email:${rawEmail}`] : undefined;
  const existing = existingByEmail || existingByLead;
  const touchNumber = existing ? (existing.touchNumber || 1) + 1 : 1;

  const contactedEmails = Array.from(
    new Set([
      ...(existingByLead?.contactedEmails || []),
      ...(existingByLead?.email ? [existingByLead.email.toLowerCase()] : []),
      ...(rawEmail ? [rawEmail] : []),
    ])
  );

  const intro = String(template?.introParagraph || '');
  const prefaceSummary = intro.length > 140 ? `${intro.slice(0, 137)}...` : intro;

  const record: LeadInteractionRecord = {
    leadId: baseLeadId,
    companyName: rawCompany,
    contactName: lead.primaryContact?.name || lead.contactName || 'Homeowner',
    contactTitle: lead.primaryContact?.title || '',
    email: rawEmail,
    sentAt: new Date().toISOString(),
    subject: String(
      template?.subject || 'Making the Right Move for Your Home This Season | JHN Finance'
    ),
    templateName: String(template?.name || 'JHN Finance Homeowner Strategy'),
    category: String(template?.category || template?.name || 'Homeowner Mortgage Protection'),
    prefaceSummary,
    touchNumber,
    campaignId: meta?.campaignId,
    sesMessageId: meta?.sesMessageId,
    contactedEmails,
  };

  interactions[baseLeadId] = record;
  if (rawEmail) {
    interactions[`email:${rawEmail}`] = record;
  }
  if (rawCompany && rawCompany !== 'Unknown Company') {
    interactions[`company:${rawCompany.toLowerCase()}`] = record;
  }

  await writeR2Json(env, R2_KEYS.INTERACTIONS, interactions);
}
