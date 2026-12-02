/**
 * JHN Finance — Cloudflare Worker funnel
 *
 * Cloudflare dashboard route pattern: www.jhnfinance.net/*
 *
 * CRITICAL: Must set Host to the Vercel backend hostname.
 * Passing the original request copies Host: www.jhnfinance.net → Vercel 404.
 */

// ============================================================================
// 14-Sender Account Configuration (ported from Next.js server.ts)
// ============================================================================

const PRIMARY_AUTHORIZED_EMAIL = 'insurance@jhnflife.net';
const SECONDARY_AUTHORIZED_EMAIL = 'insurance@jhnfhealth.net';
const TERTIARY_AUTHORIZED_EMAIL = 'jhnfinance@jacobhollingsworth.net';

const ADDITIONAL_SHARED_SENDERS = [
  { id: 'sender_jhnfinance_com', email: 'insurance@jhnfinance.com', domain: 'jhnfinance.com' },
  { id: 'sender_life_jhnflife', email: 'insurance@life.jhnflife.net', domain: 'life.jhnflife.net' },
  { id: 'sender_mortgage_jhnflife', email: 'insurance@mortgage.jhnflife.net', domain: 'mortgage.jhnflife.net' },
  { id: 'sender_insurance_jhnflife', email: 'insurance@insurance.jhnflife.net', domain: 'insurance.jhnflife.net' },
  { id: 'sender_life_jhnfhealth', email: 'insurance@life.jhnfhealth.net', domain: 'life.jhnfhealth.net' },
  { id: 'sender_mortgage_jhnfhealth', email: 'insurance@mortgage.jhnfhealth.net', domain: 'mortgage.jhnfhealth.net' },
  { id: 'sender_insurance_jhnfhealth', email: 'insurance@insurance.jhnfhealth.net', domain: 'insurance.jhnfhealth.net' },
  { id: 'sender_outreach_jhnfinance', email: 'insurance@outreach.jhnfinance.com', domain: 'outreach.jhnfinance.com' },
  { id: 'sender_info_jhnfinance', email: 'insurance@info.jhnfinance.com', domain: 'info.jhnfinance.com' }
];

const ALL_OFFICIAL_SENDER_EMAILS = [
  PRIMARY_AUTHORIZED_EMAIL,
  SECONDARY_AUTHORIZED_EMAIL,
  TERTIARY_AUTHORIZED_EMAIL,
  ...ADDITIONAL_SHARED_SENDERS.map(s => s.email)
];

const SHARED_PRIMARY_PASSWORD_SENDERS = new Set([
  PRIMARY_AUTHORIZED_EMAIL,
  SECONDARY_AUTHORIZED_EMAIL,
  ...ADDITIONAL_SHARED_SENDERS.map(s => s.email)
]);

let senderRotationIndex = 0;

function cleanPassword(raw) {
  return (raw || '').trim().replace(/^["']|["']$/g, '').replace(/\s+/g, '');
}

function cleanEmailString(raw) {
  return (raw || '').trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
}

function isLegacyJhnFinanceDomain(raw) {
  return Boolean(raw && /@jhnfinance\.net\b/i.test(String(raw)));
}

function normalizeOfficialSenderEmail(rawEmail) {
  const clean = (rawEmail || '').trim().toLowerCase();
  if (!clean) return PRIMARY_AUTHORIZED_EMAIL;
  if (ALL_OFFICIAL_SENDER_EMAILS.includes(clean)) return clean;
  if (clean.includes('jhnfhealth')) return SECONDARY_AUTHORIZED_EMAIL;
  if (clean.includes('jacobhollingsworth') || clean.startsWith('jhollingsworth@')) {
    return TERTIARY_AUTHORIZED_EMAIL;
  }
  if (clean.includes('jhnflife') || clean.includes('jhnflfie') || isLegacyJhnFinanceDomain(clean)) {
    return PRIMARY_AUTHORIZED_EMAIL;
  }
  return clean;
}

function buildSenderAccounts(env) {
  const defaultSenderName = env.SENDER_NAME || env.SMTP_FROM_NAME || 'Jacob Hollingsworth | JHN Finance';
  const accounts = [];

  // Password resolution (ported from getAllConfiguredSenderAccounts)
  const primaryAppPass = cleanPassword(
    env.GOOGLE_APP_PASSWORD ||
    env.GOOGLE_APP_PASS ||
    env.GMAIL_APP_PASS ||
    env.SMTP_PASS ||
    env.SMTP_PASSWORD ||
    env.EMAIL_PASSWORD ||
    env.SENDER_PASSWORD ||
    env.YAHOO_APP_PASSWORD ||
    ''
  );

  const secPass = cleanPassword(
    env.SECONDARY_APP_PASSWORD ||
    env.SECONDARY_APP_PASS ||
    env.SECONDARY_PASSWORD ||
    env.GOOGLE_APP_PASSWORD_SECONDARY ||
    env.HEALTH_APP_PASSWORD ||
    env.JHNFHEALTH_PASSWORD ||
    env.EXCLUSIVES_APP_PASSWORD ||
    primaryAppPass ||
    ''
  );

  const rawGoogleAppPass2 = cleanPassword(
    env.GOOGLE_APP_PASSWORD_2 ||
    env.GOOGLE_APP_PASS_2 ||
    env.GMAIL_APP_PASS_2 ||
    env.SMTP_APP_PASSWORD_2 ||
    env.SMTP_PASS_2 ||
    env.SMTP_PASSWORD_2 ||
    env.EMAIL_PASSWORD_2 ||
    env.SENDER_PASSWORD_2 ||
    env.JACOB_APP_PASSWORD ||
    env.JACOBHOLLINGSWORTH_PASSWORD ||
    env.TERTIARY_APP_PASSWORD ||
    env.FUSION_APP_PASSWORD ||
    env.JHNNET_APP_PASSWORD ||
    ''
  );

  // Numbered accounts 1..10
  for (let i = 1; i <= 14; i++) {
    const user = env[`SMTP_FROM_EMAIL_${i}`] ||
                 env[`SMTP_FROM_${i}`] ||
                 env[`FROM_EMAIL_${i}`] ||
                 env[`SMTP_EMAIL_${i}`] ||
                 env[`GOOGLE_EMAIL_${i}`] ||
                 env[`GMAIL_USER_${i}`] ||
                 env[`EMAIL_USER_${i}`] ||
                 env[`SMTP_USER_${i}`] ||
                 env[`SENDER_EMAIL_${i}`] ||
                 env[`SMTP_USER_EMAIL_${i}`];
    const pass = env[`SMTP_PASS_${i}`] ||
                 env[`SMTP_PASSWORD_${i}`] ||
                 env[`SMTP_APP_PASSWORD_${i}`] ||
                 env[`GOOGLE_APP_PASSWORD_${i}`] ||
                 env[`GOOGLE_APP_PASS_${i}`] ||
                 env[`GMAIL_APP_PASS_${i}`] ||
                 env[`EMAIL_PASSWORD_${i}`] ||
                 env[`SENDER_PASSWORD_${i}`] ||
                 (i === 2 ? rawGoogleAppPass2 : primaryAppPass);
    const host = env[`SMTP_HOST_${i}`] || env.SMTP_HOST;
    const port = Number(env[`SMTP_PORT_${i}`] || env.SMTP_PORT) || 587;
    const name = env[`SMTP_FROM_NAME_${i}`] ||
                 env[`SENDER_NAME_${i}`] ||
                 env[`FROM_NAME_${i}`] ||
                 defaultSenderName;
    if (user || (i >= 2 && pass)) {
      const defaultEmailForSlot =
        i === 2
          ? TERTIARY_AUTHORIZED_EMAIL
          : i === 3
          ? SECONDARY_AUTHORIZED_EMAIL
          : PRIMARY_AUTHORIZED_EMAIL;
      accounts.push({
        id: `numbered_${i}`,
        email: (user || defaultEmailForSlot).toLowerCase(),
        name: name.trim(),
        domain: (user || defaultEmailForSlot).split('@')[1] || '',
        user: user || defaultEmailForSlot,
        pass: cleanPassword(pass),
        host: host,
        port: port,
        secure: env[`SMTP_SECURE_${i}`] === 'true',
        isDefault: false
      });
    }
  }

  // Secondary / Health named env vars
  const secUser = env.SECONDARY_EMAIL || env.SECONDARY_USER || env.BACKUP_EMAIL || env.GOOGLE_EMAIL_SECONDARY || env.SMTP_FROM_EMAIL_SECONDARY || env.HEALTH_EMAIL || env.JHNFHEALTH_EMAIL;
  if (secUser || secPass) {
    accounts.push({
      id: 'secondary_named',
      email: (secUser || SECONDARY_AUTHORIZED_EMAIL).toLowerCase(),
      name: (env.SECONDARY_NAME || env.SECONDARY_SENDER_NAME || defaultSenderName).trim(),
      domain: (secUser || SECONDARY_AUTHORIZED_EMAIL).split('@')[1] || '',
      user: secUser || SECONDARY_AUTHORIZED_EMAIL,
      pass: secPass,
      host: env.SECONDARY_SMTP_HOST || env.SMTP_HOST,
      port: Number(env.SECONDARY_SMTP_PORT || env.SMTP_PORT) || 587,
      secure: false,
      isDefault: false
    });
  }

  // Tertiary / JacobHollingsworth named env vars
  const tertUser = env.TERTIARY_EMAIL || env.JACOB_EMAIL || env.JACOBHOLLINGSWORTH_EMAIL || env.GOOGLE_EMAIL_2 || env.SMTP_FROM_EMAIL_2;
  if (tertUser || rawGoogleAppPass2) {
    accounts.push({
      id: 'tertiary_named',
      email: (tertUser || TERTIARY_AUTHORIZED_EMAIL).toLowerCase(),
      name: (env.TERTIARY_NAME || env.SMTP_FROM_NAME_2 || defaultSenderName).trim(),
      domain: (tertUser || TERTIARY_AUTHORIZED_EMAIL).split('@')[1] || '',
      user: tertUser || TERTIARY_AUTHORIZED_EMAIL,
      pass: rawGoogleAppPass2,
      host: env.TERTIARY_SMTP_HOST || env.SMTP_HOST_2 || env.SMTP_HOST,
      port: Number(env.TERTIARY_SMTP_PORT || env.SMTP_PORT_2 || env.SMTP_PORT) || 587,
      secure: false,
      isDefault: false
    });
  }

  // Primary account (always first)
  accounts.unshift({
    id: 'primary_jhnflife',
    email: PRIMARY_AUTHORIZED_EMAIL,
    name: defaultSenderName,
    domain: 'jhnflife.net',
    user: PRIMARY_AUTHORIZED_EMAIL,
    pass: primaryAppPass,
    isDefault: true
  });

  // Secondary account
  accounts.push({
    id: 'secondary_jhnfhealth',
    email: SECONDARY_AUTHORIZED_EMAIL,
    name: defaultSenderName,
    domain: 'jhnfhealth.net',
    user: SECONDARY_AUTHORIZED_EMAIL,
    pass: secPass,
    isDefault: false
  });

  // Tertiary account
  accounts.push({
    id: 'tertiary_jacobhollingsworth',
    email: TERTIARY_AUTHORIZED_EMAIL,
    name: defaultSenderName,
    domain: 'jacobhollingsworth.net',
    user: TERTIARY_AUTHORIZED_EMAIL,
    pass: rawGoogleAppPass2,
    isDefault: false
  });

  // Additional shared senders
  for (const s of ADDITIONAL_SHARED_SENDERS) {
    const isHealth = s.domain.includes('jhnfhealth');
    accounts.push({
      id: s.id,
      email: s.email,
      name: defaultSenderName,
      domain: s.domain,
      user: s.email,
      pass: isHealth ? secPass : primaryAppPass,
      isDefault: false
    });
  }

  return accounts;
}

function getNextRotatedSenderAccount(accounts) {
  const validAccounts = accounts.filter(a =>
    a.pass && a.pass.trim().length > 0 && !isLegacyJhnFinanceDomain(a.email)
  );
  const pool = validAccounts.length > 0 ? validAccounts : accounts.filter(a => !isLegacyJhnFinanceDomain(a.email));
  if (pool.length === 0) return null;
  const account = pool[senderRotationIndex % pool.length];
  senderRotationIndex = (senderRotationIndex + 1) % pool.length;
  return account;
}

// ============================================================================
// HTML Template Rendering (ported from renderJhnEmailHtml in Next.js server.ts)
// ============================================================================

function renderJhnEmailHtml(lead, template, isSmtp = false) {
  const homeAddr = lead.homeAddress || lead.address || lead.companyName || 'your home';
  const contact = lead.primaryContact?.name || lead.name || 'Homeowner';
  const city = lead.city || 'Maple Grove';
  const state = lead.state || 'MN';
  const zip = lead.zipCode || '55369';
  const county = lead.county || (state === 'MO' ? 'St. Louis County' : 'Hennepin County');

  const leadId = lead.id || homeAddr.replace(/\s+/g, '-').toLowerCase() || 'unknown';
  const touchNum = '1';

  const resolve = (txt) => {
    return (txt || '')
      .replace(/{{homeAddress}}/g, homeAddr)
      .replace(/{{address}}/g, homeAddr)
      .replace(/{{companyName}}/g, homeAddr)
      .replace(/{{contactName}}/g, contact)
      .replace(/{{name}}/g, contact)
      .replace(/{{city}}/g, city)
      .replace(/{{county}}/g, county)
      .replace(/{{state}}/g, state)
      .replace(/{{zipCode}}/g, zip)
      .replace(/{{lastCategory}}/g, 'Homeowner Mortgage Protection')
      .replace(/{{lastSentDate}}/g, 'recently')
      .replace(/{{lastPreface}}/g, 'our homeowner mortgage protection rate options review')
      .replace(/{{touchNumber}}/g, touchNum);
  };

  const subj = resolve(template.subject || 'Making the Right Move for Your Home This Season | JHN Finance');
  const headline = resolve(template.headline || 'For New Homeowners...');
  const intro = resolve(template.introParagraph || '');
  const b1Title = resolve(template.bullet1Title || '❌ The Bank Gets Paid First, Heirs Receive Zero:');
  const b1 = resolve(
    template.bullet1Text ||
      'The bank gets paid first, your household may not see any shares at all. There is just enough to cover the mortgage payment (not including additional interest or expense).'
  );
  const b2Title = resolve(template.bullet2Title || '❌ If Anything Rains On Your Parade:');
  const b2 = resolve(
    template.bullet2Text ||
      'Anything can happen. Life is full of surprises. The best kind of safety is preparation.'
  );
  const b3Title = resolve(template.bullet3Title || '✔️ Direct Household Ownership:');
  const b3 = resolve(
    template.bullet3Text ||
      "Your loan amounts may have been paid in on contract, and there's not a thing anyone can do to stop it, and heirs keep 100% of the principal and interest value."
  );
  const b4Title = resolve(template.bullet4Title || '✔️ Quick Execution & Advancements:');
  const b4 = resolve(
    template.bullet4Text ||
      'We have price points that borrow tech advancements other Minnesota agencies simply cannot touch. On top of that, plans are deeply monitored and evaluated in suitability and truth. All plans come with 0 hidden agencies or broker fees. Set your estimations, get your strategy professionally audited in 24-48 hours behind the scenes.'
  );
  const ctaUrl = template.ctaUrl || 'https://exchange.jhnfinance.net/mortgage';
  const bottomBtnText = resolve(template.bottomButtonText || template.ctaText || 'Review Your Hennepin County Rate Options');

  const showBanner1 = template.includeBanner1 !== false;
  const showBanner2 = template.includeBanner2 !== false;

  const banner1Src = showBanner1 ? (template.banner1Url || '/images/mortgage-protection-1.jpg') : '';
  const banner2Src = showBanner2 ? (template.banner2Url || '/images/mortgage-protection-2.jpg') : '';

  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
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
          
          ${showBanner1 && banner1Src ? `<!-- 1. Top Marketing Banner Graphic -->
          <tr>
            <td align="center" style="padding: 0 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner1Src}" alt="JHN Finance Marketing Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>` : ''}

          <!-- 2. Centered Headline & Divider -->
          <tr>
            <td align="center" style="padding: 2px 16px 6px 16px;">
              <h2 style="margin: 0 0 12px 0; font-size: 16px; font-weight: 700; color: #1e293b; text-align: center;">
                ${headline}
              </h2>
              ${intro ? `<p style="margin: 0 auto 12px auto; font-size: 11.5px; color: #475569; text-align: center; max-width: 480px;">${intro}</p>` : ''}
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

          ${showBanner2 && banner2Src ? `<!-- 4. Second Marketing Banner Graphic -->
          <tr>
            <td align="center" style="padding: 4px 0 14px 0;">
              <a href="${ctaUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                <img src="${banner2Src}" alt="JHN Finance Secondary Marketing Graphic" width="380" style="width: 100%; max-width: 380px; height: auto; display: block; margin: 0 auto; border: 0;" />
              </a>
            </td>
          </tr>` : ''}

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
                  <a href="https://jhnfinance.net/subscriptions" target="_blank" style="color: #334155; text-decoration: underline;">Unsubscribe</a>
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
// SMTP Transport (Apps Script relay or SMTP API)
// ============================================================================

async function sendViaAppsScript(url, emails) {
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emails })
    });
    if (!resp.ok) {
      return { ok: false, error: `Apps Script returned ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, ...data };
  } catch (e) {
    return { ok: false, error: e?.message || 'Apps Script relay failed' };
  }
}

async function sendViaSmtpApi(url, apiKey, emails) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ emails })
    });
    if (!resp.ok) {
      return { ok: false, error: `SMTP API returned ${resp.status}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message || 'SMTP API failed' };
  }
}

// ============================================================================
// Email API interception (bc.jhnfinance.net/api/email/*)
// ============================================================================

const EMAIL_ROUTES = ['/api/email/send-batch', '/api/email/send-test', '/api/email/upload-image'];

function isEmailRoute(pathname) {
  return EMAIL_ROUTES.some((r) => pathname === r || pathname.startsWith(r + '/'));
}

async function handleUploadImage(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (!body || typeof body !== 'object') {
    return new Response(JSON.stringify({ error: 'Invalid request body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { filename = 'banner.png', dataUrl = '' } = body;

  if (!dataUrl || typeof dataUrl !== 'string') {
    return new Response(JSON.stringify({ error: 'Image dataUrl payload is required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const match = dataUrl.match(/^data:(image\/(?:png|jpe?g|webp|gif));base64,([\s\S]+)$/i);
  if (!match) {
    return new Response(JSON.stringify({ error: 'Unsupported image format. Please upload PNG, JPG, WEBP, or GIF.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const mimeType = match[1].toLowerCase();
  const base64Clean = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Clean, 'base64');

  if (buffer.length === 0) {
    return new Response(JSON.stringify({ error: 'Uploaded image file is empty.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Cloudflare Worker request limit is ~100MB — far above typical email image sizes
  if (buffer.length > 50 * 1024 * 1024) {
    return new Response(JSON.stringify({ error: 'Image exceeds 50MB maximum upload limit.' }), {
      status: 413,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Return the dataUrl directly as the URL — data URLs embed images inline in email HTML
  // No server-side storage needed; the frontend can use this URL as <img src="...">
  return new Response(
    JSON.stringify({
      success: true,
      filename,
      url: dataUrl,
      size: buffer.length,
      uploadedAt: new Date().toISOString()
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function handleEmailRoute(request, env) {
  const url = new URL(request.url);
  const pathname = url.pathname;

  // Handle image upload (returns base64 dataUrl as the URL — no storage needed)
  if (pathname === '/api/email/upload-image' || pathname.startsWith('/api/email/upload-image/')) {
    return handleUploadImage(request, env);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (!body || typeof body !== 'object') {
    return new Response(JSON.stringify({ error: 'Invalid request body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Build sender accounts from env (14-sender rotation with App Password mapping)
  const senderAccounts = buildSenderAccounts(env);

  // ============================================================================
  // SEND-TEST format: { recipientEmail, senderEmail, testAllSenders, testRotation, rotationCount, template, leadSample }
  // ============================================================================
  if (body.recipientEmail || body.testAllSenders || body.testRotation) {
    const recipientEmail = (body.recipientEmail || 'insurance@jhnfinance.net').trim().toLowerCase();
    const template = body.template || {};
    const leadSample = body.leadSample || {};
    const results = [];

    if (!recipientEmail.includes('@')) {
      return new Response(JSON.stringify({ error: 'Invalid recipient email' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Multi-sender test: send one email from ALL 14 sender domains sequentially
    if (body.testAllSenders) {
      const validSenders = senderAccounts.filter(a => a.pass && a.pass.trim().length > 0);
      if (validSenders.length === 0) {
        return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      for (let i = 0; i < validSenders.length; i++) {
        const account = validSenders[i];
        const senderName = account.name || 'Jacob Hollingsworth | JHN Finance';
        const replyTo = account.email;

        const htmlContent = renderJhnEmailHtml(leadSample, template || {}, true);
        let subject = (template.subject || 'Making the Right Move for Your Home This Season | JHN Finance');
        subject = subject
          .replace(/{{homeAddress}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{address}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{companyName}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{contactName}}/g, leadSample.primaryContact?.name || 'Homeowner')
          .replace(/{{name}}/g, leadSample.primaryContact?.name || 'Homeowner')
          .replace(/{{city}}/g, leadSample.city || 'Maple Grove')
          .replace(/{{county}}/g, leadSample.county || 'Hennepin County');

        const emailPayload = {
          to: recipientEmail,
          from: `"${senderName}" <${account.email}>`,
          replyTo: replyTo,
          subject,
          html: htmlContent,
          attachments: body.attachments || []
        };

        const appsScriptUrl = env.GOOGLE_APP_URL || env.GOOGLE_SCRIPT_URL;
        const appsScriptFullUrl = appsScriptUrl && !appsScriptUrl.includes('://')
          ? `https://script.google.com/macros/s/${appsScriptUrl}/exec`
          : appsScriptUrl;
        const smtpApiUrl = env.SMTP_API_URL;
        const smtpApiKey = env.SMTP_API_KEY;

        let sendResult;
        if (appsScriptFullUrl) {
          sendResult = await sendViaAppsScript(appsScriptFullUrl, [emailPayload]);
        } else if (smtpApiUrl) {
          sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
        } else {
          sendResult = { ok: false, error: 'No email transport configured (set GOOGLE_APP_URL or SMTP_API_URL)' };
        }

        if (!sendResult.ok) {
          results.push({
            sender: account.email,
            recipient: recipientEmail,
            success: false,
            error: sendResult.error || 'SMTP transmission failure'
          });
        } else {
          results.push({
            sender: account.email,
            recipient: recipientEmail,
            success: true,
            message: `Delivered via SMTP (${account.email})`
          });
        }
      }

      const passed = results.filter(r => r.success).length;
      return new Response(
        JSON.stringify({ success: passed > 0, results, total: validSenders.length, passed }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Rotation test: send N sequential emails across rotating sender domains
    if (body.testRotation) {
      const rotationCount = Math.min(Math.max(body.rotationCount || senderAccounts.length, 1), senderAccounts.length);
      const validSenders = senderAccounts.filter(a => a.pass && a.pass.trim().length > 0);
      if (validSenders.length === 0) {
        return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      for (let i = 0; i < rotationCount; i++) {
        const account = validSenders[i % validSenders.length];
        const senderName = account.name || 'Jacob Hollingsworth | JHN Finance';
        const replyTo = account.email;

        const htmlContent = renderJhnEmailHtml(leadSample, template || {}, true);
        let subject = (template.subject || 'Making the Right Move for Your Home This Season | JHN Finance');
        subject = subject
          .replace(/{{homeAddress}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{address}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{companyName}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
          .replace(/{{contactName}}/g, leadSample.primaryContact?.name || 'Homeowner')
          .replace(/{{name}}/g, leadSample.primaryContact?.name || 'Homeowner')
          .replace(/{{city}}/g, leadSample.city || 'Maple Grove')
          .replace(/{{county}}/g, leadSample.county || 'Hennepin County');

        const emailPayload = {
          to: recipientEmail,
          from: `"${senderName}" <${account.email}>`,
          replyTo: replyTo,
          subject,
          html: htmlContent,
          attachments: body.attachments || []
        };

        const appsScriptUrl = env.GOOGLE_APP_URL || env.GOOGLE_SCRIPT_URL;
        const appsScriptFullUrl = appsScriptUrl && !appsScriptUrl.includes('://')
          ? `https://script.google.com/macros/s/${appsScriptUrl}/exec`
          : appsScriptUrl;
        const smtpApiUrl = env.SMTP_API_URL;
        const smtpApiKey = env.SMTP_API_KEY;

        let sendResult;
        if (appsScriptFullUrl) {
          sendResult = await sendViaAppsScript(appsScriptFullUrl, [emailPayload]);
        } else if (smtpApiUrl) {
          sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
        } else {
          sendResult = { ok: false, error: 'No email transport configured (set GOOGLE_APP_URL or SMTP_API_URL)' };
        }

        if (!sendResult.ok) {
          results.push({
            sender: account.email,
            recipient: recipientEmail,
            success: false,
            error: sendResult.error || 'SMTP transmission failure'
          });
        } else {
          results.push({
            sender: account.email,
            recipient: recipientEmail,
            success: true,
            message: `Delivered via SMTP (${account.email})`
          });
        }
      }

      const passed = results.filter(r => r.success).length;
      return new Response(
        JSON.stringify({ success: passed > 0, results, total: rotationCount, passed }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Single send test: one email from the specified sender
    let account = null;
    if (body.senderEmail) {
      account = senderAccounts.find(a => a.email === normalizeOfficialSenderEmail(body.senderEmail)) || senderAccounts[0] || null;
    } else {
      account = senderAccounts[0] || null;
    }

    const effectiveSender = account ? account.email : PRIMARY_AUTHORIZED_EMAIL;
    const senderName = template.senderName || (account ? account.name : 'Jacob Hollingsworth | JHN Finance');
    const replyTo = template.replyToEmail || effectiveSender;

    const htmlContent = renderJhnEmailHtml(leadSample, template || {}, true);
    let subject = (template.subject || 'Making the Right Move for Your Home This Season | JHN Finance');
    subject = subject
      .replace(/{{homeAddress}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
      .replace(/{{address}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
      .replace(/{{companyName}}/g, leadSample.homeAddress || leadSample.address || leadSample.companyName || 'your home')
      .replace(/{{contactName}}/g, leadSample.primaryContact?.name || 'Homeowner')
      .replace(/{{name}}/g, leadSample.primaryContact?.name || 'Homeowner')
      .replace(/{{city}}/g, leadSample.city || 'Maple Grove')
      .replace(/{{county}}/g, leadSample.county || 'Hennepin County');

    const emailPayload = {
      to: recipientEmail,
      from: `"${senderName}" <${effectiveSender}>`,
      replyTo: normalizeOfficialSenderEmail(replyTo),
      subject,
      html: htmlContent,
      attachments: body.attachments || []
    };

    const appsScriptUrl = env.GOOGLE_APP_URL || env.GOOGLE_SCRIPT_URL;
    const appsScriptFullUrl = appsScriptUrl && !appsScriptUrl.includes('://')
      ? `https://script.google.com/macros/s/${appsScriptUrl}/exec`
      : appsScriptUrl;
    const smtpApiUrl = env.SMTP_API_URL;
    const smtpApiKey = env.SMTP_API_KEY;

    let sendResult;
    if (appsScriptFullUrl) {
      sendResult = await sendViaAppsScript(appsScriptFullUrl, [emailPayload]);
    } else if (smtpApiUrl) {
      sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    } else {
      sendResult = { ok: false, error: 'No email transport configured (set GOOGLE_APP_URL or SMTP_API_URL)' };
    }

    if (!sendResult.ok) {
      return new Response(
        JSON.stringify({ success: false, error: sendResult.error || 'SMTP transmission failure', senderUsed: effectiveSender }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ success: true, recipient: recipientEmail, senderUsed: effectiveSender, message: `Delivered via SMTP (${effectiveSender})` }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  // ============================================================================
  // SEND-BATCH format: { template, leads, rotateSenders, pacingDelayMs, ... }
  // ============================================================================
  const template = body.template;
  const leads = body.leads || [];
  const rotateSenders = Boolean(body.rotateSenders);
  const pacingDelayMs = body.pacingDelayMs || 0;
  const allowDuplicateResend = Boolean(body.allowDuplicateResend);
  const attachments = body.attachments || [];

  if (!Array.isArray(leads) || leads.length === 0) {
    return new Response(JSON.stringify({ error: 'No leads provided' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const logs = [];
  let sentCount = 0;
  const seenInBatch = new Set();

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    if (!lead || typeof lead !== 'object') continue;

    const email = (lead.email || (lead.primaryContact && lead.primaryContact.email) || '').trim().toLowerCase();
    const company = (lead.companyName || lead.company || 'Unknown Company').toString();

    if (!email.includes('@')) {
      logs.push({ email, company, status: 'ERROR', message: 'Invalid email address' });
      continue;
    }

    // Deduplicate within the same batch request
    if (seenInBatch.has(email)) {
      logs.push({ email, company, status: 'ERROR', message: 'SKIPPED (Duplicate Protection): Duplicate email address within the same batch' });
      continue;
    }
    seenInBatch.add(email);

    // Resolve sender account (with rotation if enabled)
    let account = null;
    const normalizedTemplateSender = normalizeOfficialSenderEmail(template && template.senderEmail);
    if (rotateSenders) {
      account = getNextRotatedSenderAccount(senderAccounts);
    } else {
      account = senderAccounts.find(a => a.email === normalizedTemplateSender) || senderAccounts[0] || null;
    }

    const effectiveSender = account ? account.email : normalizedTemplateSender || PRIMARY_AUTHORIZED_EMAIL;
    const senderName = (template && template.senderName) || (account ? account.name : 'Jacob Hollingsworth | JHN Finance');
    const replyTo = (template && template.replyToEmail) || effectiveSender;

    // Render HTML template
    const htmlContent = renderJhnEmailHtml(lead, template || {}, true);

    // Resolve subject with template variables
    let subject = (template && template.subject) || 'Making the Right Move for Your Home This Season | JHN Finance';
    subject = subject
      .replace(/{{homeAddress}}/g, lead.homeAddress || lead.address || lead.companyName || 'your home')
      .replace(/{{address}}/g, lead.homeAddress || lead.address || lead.companyName || 'your home')
      .replace(/{{companyName}}/g, lead.homeAddress || lead.address || lead.companyName || 'your home')
      .replace(/{{contactName}}/g, lead.primaryContact?.name || 'Homeowner')
      .replace(/{{name}}/g, lead.primaryContact?.name || 'Homeowner')
      .replace(/{{city}}/g, lead.city || 'Maple Grove')
      .replace(/{{county}}/g, lead.county || 'Hennepin County');

    // Build email payload
    const emailPayload = {
      to: email,
      from: `"${senderName}" <${effectiveSender}>`,
      replyTo: normalizeOfficialSenderEmail(replyTo),
      subject,
      html: htmlContent,
      attachments: attachments
    };

    const appsScriptUrl = env.GOOGLE_APP_URL || env.GOOGLE_SCRIPT_URL;
    const appsScriptFullUrl = appsScriptUrl && !appsScriptUrl.includes('://')
      ? `https://script.google.com/macros/s/${appsScriptUrl}/exec`
      : appsScriptUrl;
    const smtpApiUrl = env.SMTP_API_URL;
    const smtpApiKey = env.SMTP_API_KEY;

    let sendResult;
    if (appsScriptFullUrl) {
      sendResult = await sendViaAppsScript(appsScriptFullUrl, [emailPayload]);
    } else if (smtpApiUrl) {
      sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    } else {
      sendResult = { ok: false, error: 'No email transport configured (set GOOGLE_APP_URL or SMTP_API_URL)' };
    }

    if (!sendResult.ok) {
      logs.push({
        email,
        company,
        status: 'ERROR',
        message: sendResult.error || 'SMTP transmission failure',
        senderUsed: effectiveSender
      });
    } else {
      sentCount++;
      logs.push({
        email,
        company,
        status: 'SUCCESS',
        message: `Delivered via SMTP (${effectiveSender})`,
        senderUsed: effectiveSender
      });
    }

    // Anti-spam pacing delay between individual sends
    if (i < leads.length - 1 && pacingDelayMs > 0) {
      const jitteredDelay = Math.floor(pacingDelayMs + (Math.random() * 1000 - 300));
      await new Promise(resolve => setTimeout(resolve, Math.max(300, jitteredDelay)));
    }
  }

  return new Response(
    JSON.stringify({ success: sentCount > 0, sentCount, totalRequested: leads.length, logs }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

// ============================================================================
// Cloudflare Worker entry point
// ============================================================================

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    // Intercept bc.jhnfinance.net and www.jhnfinance.net email API routes BEFORE proxying to Vercel.
    const emailHosts = ['bc.jhnfinance.net', 'www.jhnfinance.net'];
    if (request.method === 'POST' && emailHosts.includes(url.hostname) && isEmailRoute(url.pathname)) {
      return handleEmailRoute(request, env)
    }

    // Route health and life application subdomains to their Vercel backends.
    // Each sets Host to the app's Vercel custom domain so Vercel routes correctly.
    if (url.hostname === 'health.jhnfinance.net') {
      return proxy(request, 'health-insurance-landing.vercel.app')
    }
    if (url.hostname === 'life.jhnfinance.net') {
      return proxy(request, 'jhn-finance-ai-life-application.vercel.app')
    }

    // Route B2B / B2C Intelligence subdomains to their Vercel backends.
    if (url.hostname === 'bb.jhnfinance.net') {
      return proxy(request, 'b2-b-search-intelligence.vercel.app')
    }
    if (url.hostname === 'bc.jhnfinance.net') {
      return proxy(request, 'b2-c-search-intelligence.vercel.app')
    }

    // Route Corporate AI Agent subdomain to its Vercel backend.
    if (url.hostname === 'corporate.jhnfinance.net') {
      return proxy(request, 'jhn-finance-corporate-life.vercel.app')
    }

    // Route Life Insurance Exchange subdomain to its Vercel backend.
    if (url.hostname === 'exchange.jhnfinance.net') {
      return proxy(request, 'jhn-finance-home.vercel.app')
    }

    // Redirect legacy path /insurance-news/your-jhn-finance -> /your-jhn-finance
    if (url.pathname === '/insurance-news/your-jhn-finance' || url.pathname === '/insurance-news/your-jhn-finance/') {
      return Response.redirect(`${url.origin}/your-jhn-finance${url.search}`, 301)
    }
    if (url.pathname.startsWith('/insurance-news/your-jhn-finance/')) {
      const subpath = url.pathname.substring('/insurance-news/your-jhn-finance'.length)
      return Response.redirect(`${url.origin}/your-jhn-finance${subpath}${url.search}`, 301)
    }

    // Redirect legacy singular path /life-insurance-faq -> /life-insurance-faqs
    if (url.pathname === '/life-insurance-faq' || url.pathname === '/life-insurance-faq/') {
      return Response.redirect(`${url.origin}/life-insurance-faqs${url.search}`, 301)
    }
    if (url.pathname.startsWith('/life-insurance-faq/')) {
      const subpath = url.pathname.substring('/life-insurance-faq'.length)
      return Response.redirect(`${url.origin}/life-insurance-faqs${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-allianz-life -> /about-allianz
    if (url.pathname === '/about-allianz-life' || url.pathname === '/about-allianz-life/') {
      return Response.redirect(`${url.origin}/about-allianz${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-allianz-life/')) {
      const subpath = url.pathname.substring('/about-allianz-life'.length)
      return Response.redirect(`${url.origin}/about-allianz${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-allianzlife -> /about-allianz
    if (url.pathname === '/about-allianzlife' || url.pathname === '/about-allianzlife/') {
      return Response.redirect(`${url.origin}/about-allianz${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-allianzlife/')) {
      const subpath = url.pathname.substring('/about-allianzlife'.length)
      return Response.redirect(`${url.origin}/about-allianz${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-mutualofomaha -> /about-mutual-of-omaha
    if (url.pathname === '/about-mutualofomaha' || url.pathname === '/about-mutualofomaha/') {
      return Response.redirect(`${url.origin}/about-mutual-of-omaha${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-mutualofomaha/')) {
      const subpath = url.pathname.substring('/about-mutualofomaha'.length)
      return Response.redirect(`${url.origin}/about-mutual-of-omaha${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-omaha -> /about-mutual-of-omaha
    if (url.pathname === '/about-omaha' || url.pathname === '/about-omaha/') {
      return Response.redirect(`${url.origin}/about-mutual-of-omaha${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-omaha/')) {
      const subpath = url.pathname.substring('/about-omaha'.length)
      return Response.redirect(`${url.origin}/about-mutual-of-omaha${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-banner -> /about-banner-life
    if (url.pathname === '/about-banner' || url.pathname === '/about-banner/') {
      return Response.redirect(`${url.origin}/about-banner-life${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-banner/')) {
      const subpath = url.pathname.substring('/about-banner'.length)
      return Response.redirect(`${url.origin}/about-banner-life${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-prudential -> /about-prudential-financial
    if (url.pathname === '/about-prudential' || url.pathname === '/about-prudential/') {
      return Response.redirect(`${url.origin}/about-prudential-financial${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-prudential/')) {
      const subpath = url.pathname.substring('/about-prudential'.length)
      return Response.redirect(`${url.origin}/about-prudential-financial${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-massmutual -> /about-mass-mutual
    if (url.pathname === '/about-massmutual' || url.pathname === '/about-massmutual/') {
      return Response.redirect(`${url.origin}/about-mass-mutual${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-massmutual/')) {
      const subpath = url.pathname.substring('/about-massmutual'.length)
      return Response.redirect(`${url.origin}/about-mass-mutual${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-lincoln -> /about-lincoln-financial
    if (url.pathname === '/about-lincoln' || url.pathname === '/about-lincoln/') {
      return Response.redirect(`${url.origin}/about-lincoln-financial${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-lincoln/')) {
      const subpath = url.pathname.substring('/about-lincoln'.length)
      return Response.redirect(`${url.origin}/about-lincoln-financial${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-securian-financial -> /about-minnesota-life
    if (url.pathname === '/about-securian-financial' || url.pathname === '/about-securian-financial/') {
      return Response.redirect(`${url.origin}/about-minnesota-life${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-securian-financial/')) {
      const subpath = url.pathname.substring('/about-securian-financial'.length)
      return Response.redirect(`${url.origin}/about-minnesota-life${subpath}${url.search}`, 301)
    }

    // Redirect alias /about-securian -> /about-minnesota-life
    if (url.pathname === '/about-securian' || url.pathname === '/about-securian/') {
      return Response.redirect(`${url.origin}/about-minnesota-life${url.search}`, 301)
    }
    if (url.pathname.startsWith('/about-securian/')) {
      const subpath = url.pathname.substring('/about-securian'.length)
      return Response.redirect(`${url.origin}/about-minnesota-life${subpath}${url.search}`, 301)
    }

    // Legacy Microfrontends asset prefixes (until all Vercel deploys use basePath/_next)
    const assetPrefixes = [
      { path: '/vc-ap-1102eb', host: 'health-insurance-faqs.vercel.app' },
      { path: '/vc-ap-152fc1', host: 'about-pacific-life.vercel.app' },
      { path: '/vc-ap-5d76ff', host: 'health-insurance-landing.vercel.app' },
      { path: '/vc-ap-3bc4da', host: 'about-aetna.vercel.app' },
      { path: '/vc-ap-989577', host: 'about-humana.vercel.app' },
      { path: '/vc-ap-cd8d89', host: 'about-medica.vercel.app' },
      { path: '/vc-ap-679b21', host: 'about-jhn-finance.vercel.app' },
      { path: '/vc-ap-4fc3e4', host: 'life-insurance-landing-6981.vercel.app' },
      { path: '/vc-ap-61d13c', host: 'jhn-finance-corporate-life.vercel.app' },
      { path: '/vc-ap-b0caf4', host: 'about-corebridge-financial.vercel.app' },
      { path: '/vc-ap-085742', host: 'life-insurance-faq.vercel.app' },
      { path: '/vc-ap-fe4d4a', host: 'jhn-finance.vercel.app' },
    ]

    for (const route of assetPrefixes) {
      if (url.pathname === route.path || url.pathname.startsWith(`${route.path}/`)) {
        return proxy(request, route.host)
      }
    }

    // Longest paths first (prefix matching)
    const routes = [
      { path: '/subscriptions', host: 'jhn-finance-home.vercel.app' },
      { path: '/minnesota-life-health-insurance', host: 'jhn-finance-home.vercel.app' },
      { path: '/about-corebridge-financial', host: 'about-corebridge-financial.vercel.app' },
      { path: '/about-prudential-financial', host: 'about-prudential-financial.vercel.app' },
      { path: '/about-lincoln-financial', host: 'about-lincoln-financial.vercel.app' },
      { path: '/about-mutual-of-omaha', host: 'about-mutual-of-omaha.vercel.app' },
      { path: '/about-mutualofomaha', host: 'about-mutual-of-omaha.vercel.app' },
      { path: '/about-minnesota-life', host: 'about-minnesota-life.vercel.app' },
      { path: '/about-mass-mutual', host: 'about-mass-mutual.vercel.app' },
      { path: '/about-massmutual', host: 'about-mass-mutual.vercel.app' },
      { path: '/about-allianz', host: 'about-allianz.vercel.app' },
      { path: '/health-insurance-landing', host: 'health-insurance-landing.vercel.app' },
      { path: '/life-insurance-landing', host: 'life-insurance-landing-6981.vercel.app' },
      { path: '/health-insurance-faqs', host: 'health-insurance-faqs.vercel.app' },
      { path: '/about-healthpartners', host: 'about-healthpartners.vercel.app' },
      { path: '/about-new-york-life', host: 'about-new-york-life.vercel.app' },
      { path: '/about-banner-life', host: 'about-banner-life.vercel.app' },
      { path: '/about-pacific-life', host: 'about-pacific-life.vercel.app' },
      { path: '/about-jhn-finance', host: 'about-jhn-finance.vercel.app' },
      { path: '/your-jhn-finance', host: 'your-jhn-finance.vercel.app' },
      { path: '/document-upload', host: 'jhnfinance-document-upload.vercel.app' },
      { path: '/life-insurance-faqs', host: 'life-insurance-faq.vercel.app' },
      { path: '/corporate-health', host: 'jhn-finance.vercel.app' },
      { path: '/corporate-life', host: 'jhn-finance-corporate-life.vercel.app' },
      { path: '/about-humana', host: 'about-humana.vercel.app' },
      { path: '/about-medica', host: 'about-medica.vercel.app' },
      { path: '/about-aetna', host: 'about-aetna.vercel.app' },
      { path: '/programs', host: 'jhn-finance-programs.vercel.app' },
    ]

    for (const route of routes) {
      if (url.pathname === route.path || url.pathname.startsWith(`${route.path}/`)) {
        if (route.path === '/your-jhn-finance') {
          return proxyYourJhnFinance(request, route.host)
        }
        return proxy(request, route.host)
      }
    }

    // Default: home (/, /privacy, /terms, /consent-sync, /llms.txt, /ai.txt, /api/*, etc.)
    return proxy(request, 'jhn-finance-home.vercel.app')
  },
}

const YOUR_JHN_PREFIX = '/your-jhn-finance'

/**
 * Member portal: prefer basePath deploy (/your-jhn-finance/* on Vercel).
 * Until that deploy lands, fall back to stripping the prefix and rewriting
 * root-relative URLs in HTML and Location headers.
 */
async function proxyYourJhnFinance(request, vercelHost) {
  const response = await proxy(request, vercelHost)
  if (response.status !== 404) {
    return response
  }

  const incoming = new URL(request.url)
  const backendPath = incoming.pathname.slice(YOUR_JHN_PREFIX.length) || '/'
  const legacy = await proxy(request, vercelHost, backendPath)

  if (legacy.status >= 300 && legacy.status < 400) {
    const location = legacy.headers.get('Location')
    if (location && location.startsWith('/') && !location.startsWith(YOUR_JHN_PREFIX)) {
      const headers = new Headers(legacy.headers)
      headers.set('Location', `${YOUR_JHN_PREFIX}${location}`)
      return new Response(legacy.body, { status: legacy.status, headers })
    }
    return legacy
  }

  const contentType = legacy.headers.get('content-type') || ''
  if (!contentType.includes('text/html') || request.method === 'HEAD') {
    return legacy
  }

  let html = await legacy.text()
  html = prefixRootRelativeUrls(html, YOUR_JHN_PREFIX)

  const headers = new Headers(legacy.headers)
  const link = headers.get('Link')
  if (link) {
    headers.set('Link', link.replace(/<\//g, `<${YOUR_JHN_PREFIX}/`))
  }

  return new Response(html, { status: legacy.status, headers })
}

function prefixRootRelativeUrls(html, prefix) {
  return html
    .replace(/(\s(?:href|src|action)=["'])\/(?!\/)/g, `$1${prefix}/`)
    .replace(/"\/_next\//g, `"${prefix}/_next/`)
    .replace(/'\/_next\//g, `'${prefix}/_next/`)
}

async function proxy(request, vercelHost, pathOverride) {
  const incoming = new URL(request.url)
  const pathname = pathOverride ?? incoming.pathname
  const target = new URL(`https://${vercelHost}${pathname}${incoming.search}`)

  const headers = new Headers(request.headers)
  headers.delete('host')
  headers.set('Host', vercelHost)
  headers.set('X-Forwarded-Host', incoming.host)
  headers.set('X-Forwarded-Proto', 'https')

  const init = {
    method: request.method,
    headers,
    redirect: 'manual',
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body
  }

  return fetch(target.toString(), init)
}
