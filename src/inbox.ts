import {
  type Env,
  type SiloBrand,
  R2_KEYS,
  base64ToUint8Array,
  deleteR2Key,
  extractCanonicalEmail,
  getBinaryObject,
  isEmailSuppressed,
  isR2Configured,
  listObjectKeys,
  putBinaryObject,
  readR2Json,
  recordDeliveryReceipt,
  writeR2Json,
} from './storage';
import {
  type OutboundAttachment,
  type ReplyLayoutConfig,
  getJhnFinanceReplyTo,
  getPublicAppBaseUrl,
  renderJhnFinanceReplyHtml,
  sendInboxReplyViaSes,
} from './mailer';

export type SubscriptionPreferenceKey =
  | 'unsubscribe'
  | 'pause_3_6'
  | 'pause_next_year'
  | 'more_info';

export interface InboundAttachmentMeta {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  storageKey: string;
}

export interface InboundReplyHistoryItem {
  sentAt: string;
  subject: string;
  to: string;
  fromEmail?: string;
  layoutStyle?: string;
  buttonCount?: number;
  scheduledFor?: string;
  status: 'SENT' | 'SCHEDULED';
}

export interface InboundEmailRecord {
  id: string;
  brand: SiloBrand;
  messageId: string;
  inReplyTo: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  snippet: string;
  textBody: string;
  htmlBody: string;
  receivedAt: string;
  read: boolean;
  repliedAt?: string;
  scheduledReplyAt?: string;
  scheduledJobId?: string;
  replyHistory?: InboundReplyHistoryItem[];
  attachments: InboundAttachmentMeta[];
  category?: 'INBOUND_EMAIL' | 'SUBSCRIPTION_PREFERENCE';
  preference?: SubscriptionPreferenceKey;
}

export interface ScheduledReplyPayload {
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
}

export interface ScheduledReplyRequest {
  inboxId: string;
  scheduledTime: string;
  replyPayload: ScheduledReplyPayload;
  rawAttachments?: Array<{ filename: string; dataUrl: string; contentType?: string }>;
}

const MAX_EPOCH_MS = 9_999_999_999_999;
const INBOX_META_PREFIX = 'b2c/inbox-meta/';
const INBOX_FILES_PREFIX = 'b2c/inbox-files/';

// ============================================================================
// WEB-STANDARD BINARY, RANDOM & MIME PARSING HELPERS (ZERO NODE DEPENDENCIES)
// ============================================================================
function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function uint8ArrayToLatin1(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let result = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    result += String.fromCharCode(...slice);
  }
  return result;
}

function latin1ToUint8Array(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function decodeQuotedPrintableToBytes(input: string): Uint8Array {
  const stripped = input.replace(/=[ \t]*\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < stripped.length; i++) {
    if (
      stripped[i] === '=' &&
      i + 2 < stripped.length &&
      /^[0-9A-Fa-f]{2}$/.test(stripped.slice(i + 1, i + 3))
    ) {
      out.push(parseInt(stripped.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(stripped.charCodeAt(i) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function decodeBytesWithCharset(bytes: Uint8Array, charsetRaw: string): string {
  const charset = (charsetRaw || 'utf-8').trim().toLowerCase();
  const normalizedLabel =
    charset.includes('iso-8859-1') ||
    charset.includes('latin1') ||
    charset.includes('windows-1252')
      ? 'windows-1252'
      : charset;

  try {
    return new TextDecoder(normalizedLabel, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function decodeRfc2047(rawHeader: string): string {
  if (!rawHeader) return '';
  const utf8Header = new TextDecoder('utf-8', { fatal: false }).decode(
    latin1ToUint8Array(rawHeader)
  );
  if (!utf8Header.includes('=?')) return utf8Header;

  return utf8Header
    .replace(/\?=[\t ]+=\?/g, '?==?')
    .replace(
      /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
      (_full, charsetRaw: string, encoding: string, encodedText: string) => {
        try {
          const bytes =
            encoding.toUpperCase() === 'B'
              ? base64ToUint8Array(encodedText)
              : decodeQuotedPrintableToBytes(encodedText.replace(/_/g, ' '));
          return decodeBytesWithCharset(bytes, charsetRaw);
        } catch {
          return encodedText;
        }
      }
    );
}

function splitHeadersAndBody(rawStr: string): { headerBlock: string; bodyBlock: string } {
  const crlfIdx = rawStr.indexOf('\r\n\r\n');
  const lfIdx = rawStr.indexOf('\n\n');
  if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
    return { headerBlock: rawStr.slice(0, crlfIdx), bodyBlock: rawStr.slice(crlfIdx + 4) };
  }
  if (lfIdx >= 0) {
    return { headerBlock: rawStr.slice(0, lfIdx), bodyBlock: rawStr.slice(lfIdx + 2) };
  }
  return { headerBlock: rawStr, bodyBlock: '' };
}

function parseHeadersMap(headerBlock: string): Record<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const map: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    map[key] = map[key] ? `${map[key]}, ${val}` : val;
  }
  return map;
}

function extractHeaderParam(headerVal: string, paramName: string): string {
  if (!headerVal) return '';
  const regex = new RegExp(`${paramName}\\*?\\s*=\\s*(?:"([^"]+)"|([^;\\s]+))`, 'i');
  const match = headerVal.match(regex);
  const rawVal = (match?.[1] || match?.[2] || '').trim();
  if (!rawVal) return '';
  const rfc5987 = rawVal.match(/^([^']*)'[^']*'(.*)$/);
  if (rfc5987) {
    try {
      return decodeURIComponent(rfc5987[2]);
    } catch {
      return rfc5987[2];
    }
  }
  return decodeRfc2047(rawVal);
}

function decodePartToBytes(rawLatin1Body: string, transferEncoding: string): Uint8Array {
  const enc = (transferEncoding || '').trim().toLowerCase();
  if (enc === 'base64') {
    try {
      return base64ToUint8Array(rawLatin1Body);
    } catch {
      return latin1ToUint8Array(rawLatin1Body);
    }
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintableToBytes(rawLatin1Body);
  }
  return latin1ToUint8Array(rawLatin1Body);
}

function splitMultipartSections(bodyBlock: string, boundary: string): string[] {
  const delim = `--${boundary}`;
  const endDelim = `--${boundary}--`;
  const lines = bodyBlock.split(/\r?\n/);
  const parts: string[] = [];
  let collecting = false;
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === delim) {
      if (collecting) parts.push(current.join('\r\n'));
      collecting = true;
      current = [];
      continue;
    }
    if (trimmed === endDelim) {
      if (collecting) parts.push(current.join('\r\n'));
      break;
    }
    if (collecting) {
      current.push(line);
    }
  }
  return parts;
}

interface ParsedMimeResult {
  from: { address: string; name: string };
  to: Array<{ address: string }>;
  subject: string;
  messageId: string;
  inReplyTo: string;
  text: string;
  html: string;
  attachments: Array<{ filename: string; mimeType: string; content: Uint8Array }>;
}

export function parseFullRfc822(rawBytes: Uint8Array): ParsedMimeResult {
  const rawLatin1 = uint8ArrayToLatin1(rawBytes);
  const { headerBlock, bodyBlock } = splitHeadersAndBody(rawLatin1);
  const headers = parseHeadersMap(headerBlock);

  const rawFrom = decodeRfc2047(headers['from'] || '');
  const angleMatch = rawFrom.match(/^(?:"?([^"<]*)"?\s*)?<([^>]+)>/);
  const fromAddress = angleMatch ? angleMatch[2].trim() : rawFrom.trim();
  const fromName = angleMatch
    ? (angleMatch[1] || '').trim().replace(/^"|"$/g, '') || fromAddress
    : fromAddress;

  const rawTo = decodeRfc2047(headers['to'] || '');
  const toAddresses = rawTo
    .split(',')
    .map((part) => {
      const m = part.match(/<([^>]+)>/);
      return (m ? m[1] : part).trim();
    })
    .filter(Boolean)
    .map((address) => ({ address }));

  const textChunks: string[] = [];
  const htmlChunks: string[] = [];
  const attachments: Array<{ filename: string; mimeType: string; content: Uint8Array }> = [];

  function walkEntity(entityHeaders: Record<string, string>, entityBody: string) {
    const ctHeader = entityHeaders['content-type'] || 'text/plain; charset="utf-8"';
    const mimeType = ctHeader.split(';')[0].trim().toLowerCase() || 'text/plain';
    const boundary = extractHeaderParam(ctHeader, 'boundary');
    const charset = extractHeaderParam(ctHeader, 'charset') || 'utf-8';
    const dispHeader = entityHeaders['content-disposition'] || '';
    const disposition = dispHeader.split(';')[0].trim().toLowerCase();
    const transferEnc = entityHeaders['content-transfer-encoding'] || '';

    if (mimeType.startsWith('multipart/') && boundary) {
      const subParts = splitMultipartSections(entityBody, boundary);
      for (const part of subParts) {
        const sub = splitHeadersAndBody(part);
        walkEntity(parseHeadersMap(sub.headerBlock), sub.bodyBlock);
      }
      return;
    }

    const filename =
      extractHeaderParam(dispHeader, 'filename') || extractHeaderParam(ctHeader, 'name');
    const isAttachment =
      disposition === 'attachment' ||
      (Boolean(filename) && mimeType !== 'text/plain' && mimeType !== 'text/html');

    const decodedBytes = decodePartToBytes(entityBody, transferEnc);

    if (isAttachment) {
      attachments.push({
        filename: filename || `attachment-${attachments.length + 1}.bin`,
        mimeType,
        content: decodedBytes,
      });
      return;
    }

    const textContent = decodeBytesWithCharset(decodedBytes, charset).trim();
    if (mimeType === 'text/html') {
      if (textContent) htmlChunks.push(textContent);
    } else if (mimeType === 'text/plain' || !entityHeaders['content-type']) {
      if (textContent) textChunks.push(textContent);
    }
  }

  walkEntity(headers, bodyBlock);

  return {
    from: { address: fromAddress, name: fromName },
    to: toAddresses,
    subject: decodeRfc2047(headers['subject'] || '') || '(No Subject)',
    messageId: (headers['message-id'] || '').trim(),
    inReplyTo: (headers['in-reply-to'] || '').trim(),
    text: textChunks.join('\n\n').trim(),
    html: htmlChunks.join('\n').trim(),
    attachments,
  };
}

function stripHtmlTags(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function healRawMultipartRecord(record: InboundEmailRecord): {
  record: InboundEmailRecord;
  healed: boolean;
} {
  const rawText = String(record.textBody || '').trim();
  const boundaryMatch = rawText.match(/^--([^\s\r\n]+)\r?\nContent-Type:/im);
  if (!boundaryMatch) {
    return { record, healed: false };
  }

  const boundary = boundaryMatch[1].trim();
  const syntheticRfc822 = new TextEncoder().encode(
    `Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n${rawText}`
  );
  const reparsed = parseFullRfc822(syntheticRfc822);
  if (!reparsed.text && !reparsed.html) {
    return { record, healed: false };
  }

  const cleanText = reparsed.text || stripHtmlTags(reparsed.html);
  return {
    healed: true,
    record: {
      ...record,
      textBody: cleanText,
      htmlBody: reparsed.html || record.htmlBody,
      snippet: cleanText.slice(0, 160) || '(No text preview)',
    },
  };
}

// ============================================================================
// R2 INBOX RECORD PERSISTENCE & CONCURRENT LISTING
// ============================================================================
export function generateSortableMessageId(): string {
  const now = Date.now();
  const inverted = String(MAX_EPOCH_MS - now).padStart(13, '0');
  return `inb_${inverted}_${now}_${randomHex(4)}`;
}

function sanitizeId(rawId: string): string {
  return String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function metaKey(id: string): string {
  return `${INBOX_META_PREFIX}${sanitizeId(id)}.json`;
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function saveInboxRecordDirect(
  env: Env,
  record: InboundEmailRecord
): Promise<void> {
  await writeR2Json(env, metaKey(record.id), {
    ...record,
    brand: 'jhnfinance',
  });
}

export async function getInboxRecordDirect(
  env: Env,
  id: string
): Promise<InboundEmailRecord | undefined> {
  const cleanId = sanitizeId(id);
  if (!cleanId) return undefined;

  const parsed = await readR2Json<InboundEmailRecord | null>(env, metaKey(cleanId), null);
  if (!parsed) return undefined;

  const check = healRawMultipartRecord(parsed);
  if (check.healed) {
    await saveInboxRecordDirect(env, check.record).catch(() => {});
  }
  return check.record;
}

export async function listInboxRecords(env: Env, limit = 200): Promise<InboundEmailRecord[]> {
  const keys = (await listObjectKeys(env, INBOX_META_PREFIX, limit)).filter((k) =>
    k.endsWith('.json')
  );

  const loaded = await mapConcurrent(keys, 15, async (key) => {
    const parsed = await readR2Json<InboundEmailRecord | null>(env, key, null);
    if (!parsed) return null;
    const check = healRawMultipartRecord(parsed);
    if (check.healed) {
      await saveInboxRecordDirect(env, check.record).catch(() => {});
    }
    return check.record;
  });

  return loaded
    .filter((item): item is InboundEmailRecord => Boolean(item))
    .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
}

// ============================================================================
// DIRECT CLOUDFLARE EMAIL ROUTING & MIME INGESTION HELPER
// ============================================================================
export async function ingestRawMimeEmail(
  env: Env,
  rawBytes: Uint8Array,
  envelope?: { from?: string; to?: string; messageId?: string }
): Promise<{ id: string; attachmentsStored: number }> {
  const id = generateSortableMessageId();
  const parsed = parseFullRfc822(rawBytes);
  const centralInbox = getJhnFinanceReplyTo(env);

  const fromAddress = parsed.from.address || envelope?.from || 'unknown@sender';
  const fromName = parsed.from.name || fromAddress;
  const toAddress =
    envelope?.to ||
    parsed.to.map((t) => t.address).filter(Boolean).join(', ') ||
    centralInbox;
  const subject = parsed.subject || '(No Subject)';
  const messageId = parsed.messageId || envelope?.messageId || id;
  const inReplyTo = parsed.inReplyTo || '';

  const storedAttachments: InboundAttachmentMeta[] = [];
  for (let i = 0; i < parsed.attachments.length; i++) {
    const item = parsed.attachments[i];
    const safeName = item.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
    const rand = randomHex(6);
    const storageKey = `${INBOX_FILES_PREFIX}${id}/${rand}_${safeName}`;
    const attId = `att_${i + 1}_${rand.slice(0, 6)}`;

    await putBinaryObject(env, {
      key: storageKey,
      body: item.content,
      contentType: item.mimeType,
      cacheControl: 'private, no-store',
    });

    storedAttachments.push({
      id: attId,
      filename: safeName,
      contentType: item.mimeType,
      size: item.content.byteLength,
      storageKey,
    });
  }

  const cleanText = parsed.text || stripHtmlTags(parsed.html);
  const record: InboundEmailRecord = {
    id,
    brand: 'jhnfinance',
    messageId,
    inReplyTo,
    from: fromAddress,
    fromName,
    to: toAddress,
    subject,
    snippet: cleanText.slice(0, 160) || '(No text preview)',
    textBody: cleanText,
    htmlBody: parsed.html,
    receivedAt: new Date().toISOString(),
    read: false,
    category: 'INBOUND_EMAIL',
    attachments: storedAttachments,
  };

  await saveInboxRecordDirect(env, record);
  return { id, attachmentsStored: storedAttachments.length };
}

// ============================================================================
// SUBSCRIPTION PREFERENCE CENTER -> B2C R2 INBOX NOTIFICATION
// ============================================================================
export function normalizePreferenceKey(raw?: unknown): SubscriptionPreferenceKey {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pause_3_6') return 'pause_3_6';
  if (s === 'pause_next_year') return 'pause_next_year';
  if (s === 'more_info') return 'more_info';
  return 'unsubscribe';
}

function describeSubscriptionPreference(pref: SubscriptionPreferenceKey): {
  badge: string;
  label: string;
  actionSummary: string;
} {
  switch (pref) {
    case 'pause_3_6':
      return {
        badge: 'PAUSED 3-6 MO',
        label: 'Contact Me in 3-6 Months',
        actionSummary:
          'Homeowner requested a 3-6 month pause on standard outreach (pooled in suppression guard).',
      };
    case 'pause_next_year':
      return {
        badge: 'PAUSED NEXT YEAR',
        label: 'Contact Me Next Year',
        actionSummary:
          'Homeowner paused standard outreach until next year (pooled in suppression guard).',
      };
    case 'more_info':
      return {
        badge: 'CLIENT INQUIRY',
        label: 'I Want More Info / Rate Review',
        actionSummary:
          'Client requested direct policy or rate information (kept active — NOT suppressed). You can reply directly below.',
      };
    default:
      return {
        badge: 'UNSUBSCRIBED',
        label: 'Unsubscribe from Marketing Emails',
        actionSummary:
          'Recipient opted out of promotional and marketing emails immediately (pooled in unsubscribe blocklist).',
      };
  }
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function recordSubscriptionPreferenceToInbox(
  env: Env,
  params: {
    email: string;
    preference: SubscriptionPreferenceKey;
    comments?: string;
    source: string;
  }
): Promise<void> {
  try {
    const cleanEmail = extractCanonicalEmail(params.email);
    if (!cleanEmail) return;

    const nowIso = new Date().toISOString();
    const cleanComments = String(params.comments || '').trim();
    const meta = describeSubscriptionPreference(params.preference);

    const leads = await readR2Json<any[]>(env, R2_KEYS.LEADS, []);
    const matchedLead = leads.find(
      (l) => extractCanonicalEmail(l?.primaryContact?.email || l?.email || '') === cleanEmail
    );

    const clientName =
      String(
        matchedLead?.primaryContact?.name ||
          matchedLead?.contactName ||
          matchedLead?.companyName ||
          ''
      ).trim() || cleanEmail;

    const centralAddress = getJhnFinanceReplyTo(env);
    const inboxId = generateSortableMessageId();
    const rfcMessageId = `<${inboxId}@jhnfinance.net>`;
    const subject = `[${meta.badge}] ${meta.label} — ${cleanEmail}`;
    const snippet = cleanComments
      ? `${meta.label} • Note: "${cleanComments.slice(0, 110)}"`
      : `${meta.label} (${params.source})`;

    const textBody = [
      'JHN Finance Preference Center Notification',
      '------------------------------------------------------------',
      `Client: ${clientName} <${cleanEmail}>`,
      `Selected Preference: ${meta.label}`,
      `Status: ${meta.actionSummary}`,
      `Source: ${params.source}`,
      `Timestamp: ${nowIso}`,
      cleanComments ? `\nClient Note / Additional Comments:\n${cleanComments}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const htmlBody = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:600px;color:#0f172a;line-height:1.6;">
      <div style="font-size:11px;font-weight:800;letter-spacing:1.4px;text-transform:uppercase;color:#65a30d;margin-bottom:6px;">
        JHN FINANCE &middot; SUBSCRIPTION PREFERENCE CENTER
      </div>
      <h2 style="margin:0 0 14px 0;font-size:18px;color:#0f172a;">
        ${escapeHtml(meta.label)}
      </h2>
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;padding:14px 16px;font-size:13.5px;">
        <tr>
          <td style="padding:4px 0;color:#64748b;width:130px;font-weight:600;">Client:</td>
          <td style="padding:4px 0;color:#0f172a;font-weight:700;">${escapeHtml(clientName)} &lt;${escapeHtml(cleanEmail)}&gt;</td>
        </tr>
        <tr>
          <td style="padding:4px 0;color:#64748b;font-weight:600;">Action Taken:</td>
          <td style="padding:4px 0;color:#334155;">${escapeHtml(meta.actionSummary)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;color:#64748b;font-weight:600;">Channel:</td>
          <td style="padding:4px 0;color:#334155;">${escapeHtml(params.source)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;color:#64748b;font-weight:600;">Recorded At:</td>
          <td style="padding:4px 0;color:#334155;">${escapeHtml(nowIso)}</td>
        </tr>
      </table>
      ${
        cleanComments
          ? `<div style="margin-top:16px;padding:14px 16px;background:#f7fee7;border:1px solid #bef264;border-left:4px solid #65a30d;border-radius:8px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#365314;margin-bottom:6px;">
                Additional Comments / Note from Client
              </div>
              <div style="font-size:14px;color:#0f172a;white-space:pre-line;">${escapeHtml(cleanComments)}</div>
            </div>`
          : ''
      }
    </div>`;

    await saveInboxRecordDirect(env, {
      id: inboxId,
      brand: 'jhnfinance',
      messageId: rfcMessageId,
      inReplyTo: '',
      from: cleanEmail,
      fromName: clientName,
      to: centralAddress,
      subject,
      snippet,
      textBody,
      htmlBody,
      receivedAt: nowIso,
      read: false,
      category: 'SUBSCRIPTION_PREFERENCE',
      preference: params.preference,
      attachments: [],
      replyHistory: [],
    });
  } catch (err: any) {
    console.warn('[Unsubscribe -> Inbox] Could not write preference notice:', err?.message || err);
  }
}

// ============================================================================
// HTTP INBOX ROUTES HANDLER FOR CLOUDFLARE WORKER
// ============================================================================
function timingSafeMatch(expected: string, provided: string): boolean {
  const a = expected.trim();
  const b = provided.trim();
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function verifyInboundWebhookAuth(request: Request, env: Env): boolean {
  const configuredInbound = (env.INBOUND_SECRET || '').trim();
  const configuredRouterKey = (env.ROUTER_API_KEY || '').trim();
  const provided =
    request.headers.get('x-inbound-secret') ||
    request.headers.get('x-router-api-key') ||
    new URL(request.url).searchParams.get('secret') ||
    '';

  if (configuredInbound && !configuredInbound.includes('@')) {
    if (timingSafeMatch(configuredInbound, provided)) return true;
  }
  if (configuredRouterKey && timingSafeMatch(configuredRouterKey, provided)) {
    return true;
  }
  // If INBOUND_SECRET was set to an email address (or not yet configured as a token), allow matched value or internal binding
  if (configuredInbound && configuredInbound.includes('@')) {
    return !provided || timingSafeMatch(configuredInbound, provided);
  }
  return !configuredInbound && !configuredRouterKey;
}

function inboxJson(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

export async function handleInboxRoutes(params: {
  request: Request;
  env: Env;
  pathname: string;
  authenticatedEmail: string | null;
  corsHeaders: Record<string, string>;
  onInboxPoll?: () => Promise<void>;
  scheduleReply?: (reqData: ScheduledReplyRequest) => Promise<{ jobId: string }>;
}): Promise<Response | null> {
  const { request, env, pathname, authenticatedEmail, corsHeaders } = params;
  const method = request.method.toUpperCase();

  if (pathname !== '/api/email/inbound' && !pathname.startsWith('/api/email/inbox')) {
    return null;
  }

  // 1. INBOUND EMAIL WEBHOOK (Raw RFC822 MIME stream OR JSON payload)
  if (pathname === '/api/email/inbound' && method === 'POST') {
    if (!verifyInboundWebhookAuth(request, env)) {
      return inboxJson({ error: 'Unauthorized inbound webhook secret.' }, 401, corsHeaders);
    }

    try {
      const contentType = (request.headers.get('content-type') || '').toLowerCase();
      const envelopeFrom = request.headers.get('x-envelope-from') || '';
      const envelopeTo = request.headers.get('x-envelope-to') || getJhnFinanceReplyTo(env);
      const headerMsgId = request.headers.get('x-message-id') || undefined;

      if (
        contentType.includes('message/rfc822') ||
        contentType.includes('application/octet-stream')
      ) {
        const ab = await request.arrayBuffer();
        const bytes = new Uint8Array(ab);
        if (bytes.byteLength === 0) {
          return inboxJson({ error: 'Empty RFC822 inbound payload.' }, 400, corsHeaders);
        }
        const saved = await ingestRawMimeEmail(env, bytes, {
          from: envelopeFrom,
          to: envelopeTo,
          messageId: headerMsgId,
        });
        return inboxJson(
          {
            ok: true,
            id: saved.id,
            brand: 'jhnfinance',
            r2Persisted: isR2Configured(env),
            attachmentsStored: saved.attachmentsStored,
          },
          200,
          corsHeaders
        );
      }

      const body: any = await request.json().catch(() => null);
      if (!body || typeof body !== 'object') {
        return inboxJson({ error: 'Unsupported inbound payload format.' }, 400, corsHeaders);
      }

      if (body.rawBase64) {
        const mimeBytes = base64ToUint8Array(String(body.rawBase64));
        const saved = await ingestRawMimeEmail(env, mimeBytes, {
          from: body.from || envelopeFrom,
          to: body.to || envelopeTo,
          messageId: body.messageId || headerMsgId,
        });
        return inboxJson(
          {
            ok: true,
            id: saved.id,
            brand: 'jhnfinance',
            r2Persisted: isR2Configured(env),
            attachmentsStored: saved.attachmentsStored,
          },
          200,
          corsHeaders
        );
      }

      // Structured JSON inbound fallback
      const id = generateSortableMessageId();
      const fromAddress = String(body.from || envelopeFrom || 'system@external');
      const fromName = String(body.fromName || fromAddress);
      const toAddress = String(body.to || envelopeTo || getJhnFinanceReplyTo(env));
      const subject = String(body.subject || '(Inbound Dispatch)');
      const textBody = String(body.textBody || body.body || body.message || '');
      const htmlBody = String(body.htmlBody || '');

      const storedAttachments: InboundAttachmentMeta[] = [];
      if (Array.isArray(body.attachments)) {
        for (let i = 0; i < body.attachments.length; i++) {
          const a = body.attachments[i];
          const rawStr = String(a?.dataUrl || a?.base64 || '');
          if (!rawStr) continue;
          const bytes = base64ToUint8Array(rawStr);
          const safeName = String(a?.filename || `document-${i + 1}.bin`)
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .slice(0, 120);
          const rand = randomHex(6);
          const storageKey = `${INBOX_FILES_PREFIX}${id}/${rand}_${safeName}`;
          const attId = `att_${i + 1}_${rand.slice(0, 6)}`;

          await putBinaryObject(env, {
            key: storageKey,
            body: bytes,
            contentType: a?.contentType || 'application/octet-stream',
            cacheControl: 'private, no-store',
          });

          storedAttachments.push({
            id: attId,
            filename: safeName,
            contentType: a?.contentType || 'application/octet-stream',
            size: bytes.byteLength,
            storageKey,
          });
        }
      }

      const cleanText = textBody || stripHtmlTags(htmlBody);
      await saveInboxRecordDirect(env, {
        id,
        brand: 'jhnfinance',
        messageId: String(body.messageId || headerMsgId || id),
        inReplyTo: String(body.inReplyTo || ''),
        from: fromAddress,
        fromName,
        to: toAddress,
        subject,
        snippet: cleanText.slice(0, 160) || '(No text preview)',
        textBody: cleanText,
        htmlBody,
        receivedAt: new Date().toISOString(),
        read: false,
        category: 'INBOUND_EMAIL',
        attachments: storedAttachments,
      });

      return inboxJson(
        {
          ok: true,
          id,
          brand: 'jhnfinance',
          r2Persisted: isR2Configured(env),
          attachmentsStored: storedAttachments.length,
        },
        200,
        corsHeaders
      );
    } catch (err: any) {
      return inboxJson(
        { error: err?.message || 'Inbound email processing failed.' },
        500,
        corsHeaders
      );
    }
  }

  // All /api/email/inbox* management routes below require an authenticated session
  if (!authenticatedEmail) {
    return inboxJson(
      { error: 'Unauthorized: Sign in to JHN Finance B2C Intelligence to access the inbox.' },
      401,
      corsHeaders
    );
  }

  // 2. LIST INBOX MESSAGES
  if (pathname === '/api/email/inbox' && method === 'GET') {
    if (params.onInboxPoll) {
      await params.onInboxPoll().catch(() => {});
    }
    const messages = await listInboxRecords(env, 200);
    const unreadCount = messages.filter((m) => !m.read).length;
    return inboxJson(
      {
        brand: 'jhnfinance',
        receivingAddress: getJhnFinanceReplyTo(env),
        r2Configured: isR2Configured(env),
        unreadCount,
        messages,
      },
      200,
      corsHeaders
    );
  }

  // 3. LIVE GOOGLE-LAYOUT REPLY HTML PREVIEW
  if (pathname === '/api/email/inbox/preview-reply' && method === 'POST') {
    const body: any = await request.json().catch(() => ({}));
    const subject = String(body?.subject || 'Re: Your JHN Finance Inquiry').trim();
    const bodyText = String(body?.bodyText || '');
    const senderName = String(body?.fromName || 'Jacob Hollingsworth | JHN Finance');
    const recipientEmail =
      extractCanonicalEmail(body?.to || authenticatedEmail) || undefined;
    const layout: ReplyLayoutConfig | undefined = body?.layout;

    const rendered = renderJhnFinanceReplyHtml({
      subject,
      bodyText,
      senderName,
      recipientEmail,
      publicBaseUrl: getPublicAppBaseUrl(env, request.url),
      layout,
    });
    return inboxJson({ html: rendered.html, text: rendered.text }, 200, corsHeaders);
  }

  // 4. BULK PURGE READ MESSAGES OLDER THAN N DAYS
  if (pathname === '/api/email/inbox/purge-old' && method === 'POST') {
    const body: any = await request.json().catch(() => ({}));
    const olderThanDays = Math.max(1, Number(body?.olderThanDays ?? 30));
    const cutoffMs = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;

    const records = await listInboxRecords(env, 250);
    let deletedMessages = 0;
    let purgedFiles = 0;

    for (const item of records) {
      const ts = new Date(item.receivedAt).getTime();
      if (!item.read || ts > cutoffMs) continue;

      if (item.attachments?.length) {
        await Promise.all(item.attachments.map((att) => deleteR2Key(env, att.storageKey)));
        purgedFiles += item.attachments.length;
      }
      await deleteR2Key(env, metaKey(item.id));
      deletedMessages++;
    }

    return inboxJson({ ok: true, deletedMessages, purgedFiles }, 200, corsHeaders);
  }

  // 5. MARK MESSAGE READ / UNREAD
  const readMatch = pathname.match(/^\/api\/email\/inbox\/([^/]+)\/read$/);
  if (readMatch && method === 'PATCH') {
    const cleanId = sanitizeId(readMatch[1]);
    const body: any = await request.json().catch(() => ({}));
    const read = Boolean(body?.read ?? true);

    const record = await getInboxRecordDirect(env, cleanId);
    if (!record) {
      return inboxJson({ error: 'Message not found.' }, 404, corsHeaders);
    }

    await saveInboxRecordDirect(env, { ...record, read });
    return inboxJson({ ok: true, id: record.id, read }, 200, corsHeaders);
  }

  // 6. DOWNLOAD INBOUND ATTACHMENT FROM R2
  const attMatch = pathname.match(/^\/api\/email\/inbox\/([^/]+)\/attachments\/([^/]+)$/);
  if (attMatch && method === 'GET') {
    const cleanId = sanitizeId(attMatch[1]);
    const attId = attMatch[2];

    const record = await getInboxRecordDirect(env, cleanId);
    if (!record) {
      return inboxJson({ error: 'Message not found.' }, 404, corsHeaders);
    }

    const att = (record.attachments || []).find((a) => a.id === attId);
    if (!att) {
      return inboxJson({ error: 'Attachment not found.' }, 404, corsHeaders);
    }

    const stored = await getBinaryObject(env, att.storageKey);
    if (!stored) {
      return inboxJson({ error: 'Attachment file object not found in R2.' }, 404, corsHeaders);
    }

    const safeHeaderName = att.filename.replace(/["\r\n]/g, '_');
    return new Response(stored.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': att.contentType || stored.contentType || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${safeHeaderName}"`,
        'Access-Control-Expose-Headers': 'Content-Disposition',
        ...corsHeaders,
      },
    });
  }

  // 7. REPLY NOW OR SCHEDULE GOOGLE-LAYOUT REPLY VIA AWS SES
  const replyMatch = pathname.match(/^\/api\/email\/inbox\/([^/]+)\/reply$/);
  if (replyMatch && method === 'POST') {
    const cleanId = sanitizeId(replyMatch[1]);
    const body: any = await request.json().catch(() => ({}));
    const {
      to,
      fromEmail,
      fromName,
      subject,
      bodyText,
      bodyHtml,
      layout,
      includeUnsubscribe,
      resubscribeRecipient,
      scheduledTime,
      inReplyTo,
      attachments,
    } = body || {};

    if (!to || (!String(bodyText || '').trim() && !layout?.headline)) {
      return inboxJson(
        { error: 'Recipient and reply message are required.' },
        400,
        corsHeaders
      );
    }

    const recipientBare = extractCanonicalEmail(String(to));
    const testerEmail = extractCanonicalEmail(authenticatedEmail);
    const shouldResubscribe = Boolean(
      resubscribeRecipient || layout?.resubscribeRecipient
    );

    if (!shouldResubscribe) {
      const supCheck = await isEmailSuppressed(env, recipientBare, {
        bypassForTesterEmail: testerEmail || undefined,
      });
      if (supCheck.suppressed) {
        const reasonLabel = supCheck.record?.reason || 'unsubscribe';
        return inboxJson(
          {
            error: `Blocked: ${recipientBare} is in the JHN Finance unsubscribe pool (${reasonLabel}). Flip the subscription switch ON first to send email.`,
            suppressed: true,
            reason: reasonLabel,
          },
          403,
          corsHeaders
        );
      }
    }

    const parsedAttachments: OutboundAttachment[] = [];
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att?.filename || !att?.dataUrl) continue;
        parsedAttachments.push({
          filename: String(att.filename),
          content: base64ToUint8Array(String(att.dataUrl)),
          contentType: att.contentType || 'application/octet-stream',
        });
      }
    }

    const cleanSubject = String(subject || 'Your JHN Finance Inquiry').trim();
    const replySubject = /^re:/i.test(cleanSubject) ? cleanSubject : `Re: ${cleanSubject}`;
    const publicBaseUrl = getPublicAppBaseUrl(env, request.url);

    const basePayload: ScheduledReplyPayload = {
      fromEmail,
      fromName,
      to: String(to).trim(),
      subject: replySubject,
      bodyText: String(bodyText || ''),
      bodyHtml,
      layout,
      includeUnsubscribe,
      testerEmail: testerEmail || undefined,
      resubscribeRecipient: shouldResubscribe,
      inReplyTo,
      publicBaseUrl,
    };

    const record = await getInboxRecordDirect(env, cleanId);
    const scheduledMs = scheduledTime ? new Date(scheduledTime).getTime() : 0;

    if (scheduledTime && scheduledMs > Date.now() + 15_000 && params.scheduleReply) {
      const isoSched = new Date(scheduledMs).toISOString();
      const { jobId } = await params.scheduleReply({
        inboxId: cleanId,
        scheduledTime: isoSched,
        replyPayload: basePayload,
        rawAttachments: Array.isArray(attachments) ? attachments : [],
      });

      if (record) {
        const historyItem: InboundReplyHistoryItem = {
          sentAt: new Date().toISOString(),
          scheduledFor: isoSched,
          subject: replySubject,
          to: String(to).trim(),
          fromEmail,
          layoutStyle: layout?.layoutStyle || 'google-editorial',
          buttonCount: Array.isArray(layout?.buttons) ? layout.buttons.length : 0,
          status: 'SCHEDULED',
        };
        await saveInboxRecordDirect(env, {
          ...record,
          read: true,
          scheduledReplyAt: isoSched,
          scheduledJobId: jobId,
          replyHistory: [historyItem, ...(record.replyHistory || [])].slice(0, 20),
        });
      }

      return inboxJson(
        { ok: true, scheduled: true, jobId, scheduledTime: isoSched },
        200,
        corsHeaders
      );
    }

    try {
      const sent = await sendInboxReplyViaSes(env, {
        ...basePayload,
        attachments: parsedAttachments,
      });
      const nowIso = new Date().toISOString();

      await recordDeliveryReceipt(env, {
        messageId: sent.messageId || `ses_reply_${Date.now()}`,
        email: recipientBare,
        senderEmail: sent.senderUsed,
        subject: replySubject,
        eventType: 'Send',
        timestamp: nowIso,
      }).catch(() => {});

      if (record) {
        const historyItem: InboundReplyHistoryItem = {
          sentAt: nowIso,
          subject: replySubject,
          to: String(to).trim(),
          fromEmail: sent.senderUsed,
          layoutStyle: layout?.layoutStyle || 'google-editorial',
          buttonCount: Array.isArray(layout?.buttons) ? layout.buttons.length : 0,
          status: 'SENT',
        };
        await saveInboxRecordDirect(env, {
          ...record,
          read: true,
          repliedAt: nowIso,
          scheduledReplyAt: undefined,
          scheduledJobId: undefined,
          replyHistory: [historyItem, ...(record.replyHistory || [])].slice(0, 20),
        });
      }

      return inboxJson(
        {
          ok: true,
          scheduled: false,
          messageId: sent.messageId || 'sent',
          senderUsed: sent.senderUsed,
        },
        200,
        corsHeaders
      );
    } catch (err: any) {
      return inboxJson(
        { error: err?.message || 'SES reply failed.' },
        500,
        corsHeaders
      );
    }
  }

  // 8. DELETE SINGLE MESSAGE & PURGE ATTACHED R2 OBJECTS
  const deleteMatch = pathname.match(/^\/api\/email\/inbox\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    const cleanId = sanitizeId(deleteMatch[1]);
    const record = await getInboxRecordDirect(env, cleanId);

    if (record?.attachments?.length) {
      await Promise.all(
        record.attachments.map((att) => deleteR2Key(env, att.storageKey))
      );
    }
    await deleteR2Key(env, metaKey(cleanId));

    return inboxJson(
      {
        ok: true,
        deletedId: cleanId,
        purgedFiles: record?.attachments?.length || 0,
      },
      200,
      corsHeaders
    );
  }

  return inboxJson({ error: `Unknown inbox endpoint: ${method} ${pathname}` }, 404, corsHeaders);
}
