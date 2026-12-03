/**
 * JHN Finance â€” Cloudflare Worker funnel
 *
 * Cloudflare dashboard route pattern: www.jhnfinance.net/*
 *
 * CRITICAL: Must set Host to the Vercel backend hostname.
 * Passing the original request copies Host: www.jhnfinance.net â†’ Vercel 404.
 */

import { connect as tlsConnect } from 'tls';

// ============================================================================
// 14-Sender Account Configuration (ported from Next.js server.ts)
// ============================================================================

const PRIMARY_AUTHORIZED_EMAIL = 'insurance@jhnfinance.net';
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

function isYahooDomain(email) {
  const domain = (email || '').split('@')[1] || '';
  const yahooDomains = ['yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.co.uk', 'yahoo.ca', 'yahoo.com.au', 'yahoo.co.nz', 'yahoo.fr', 'yahoo.de', 'yahoo.it', 'yahoo.es', 'yahoo.in', 'yahoo.sg', 'yahoo.ph', 'yahoo.com.hk', 'yahoo.com.tw', 'yahoo.com.br', 'yahoo.co.jp', 'yahoo.com.mx', 'yahoo.co.za', 'yahoo.com.ar', 'yahoo.com.cl', 'yahoo.com.pe', 'yahoo.com.co', 'yahoo.com.ve', 'yahoo.com.ec', 'yahoo.com.do', 'yahoo.com.pr', 'yahoo.com.uy', 'yahoo.com.py', 'yahoo.com.gt', 'yahoo.com.sv', 'yahoo.com.hn', 'yahoo.com.ni', 'yahoo.com.cr', 'yahoo.com.pa', 'yahoo.com.gd', 'yahoo.com.jm', 'yahoo.com.tt', 'yahoo.com.bb', 'yahoo.com.bs', 'yahoo.com.bm', 'yahoo.com.ag', 'yahoo.com.kn', 'yahoo.com.lc', 'yahoo.com.vc', 'yahoo.com.dm', 'yahoo.com.bz', 'yahoo.com.tt', 'yahoo.com.bh', 'yahoo.com.kw', 'yahoo.com.om', 'yahoo.com.qa', 'yahoo.com.sa', 'yahoo.com.ae', 'yahoo.com.ye', 'yahoo.com.iq', 'yahoo.com.jo', 'yahoo.com.lb', 'yahoo.com.sy', 'yahoo.com.israel', 'yahoo.com.tr', 'yahoo.com.gr', 'yahoo.com.cy', 'yahoo.com.mt', 'yahoo.com.is', 'yahoo.com.li', 'yahoo.com.mc', 'yahoo.com.sm', 'yahoo.com.va', 'yahoo.com.ad', 'yahoo.com.mc', 'yahoo.com.sm', 'yahoo.com.va', 'yahoo.com.ad', 'y7mail.com', 'yahoofs.com'];
  return yahooDomains.includes(domain);
}

function isJacobhollingsworthDomain(email) {
  const domain = (email || '').split('@')[1] || '';
  return domain === 'jacobhollingsworth.net';
}

function buildCandidateUsers(accountEmail, env) {
  const candidates = new Set();
  const domain = accountEmail.split('@')[1] || '';
  candidates.add(accountEmail);

  if (domain === 'jacobhollingsworth.net' || accountEmail === TERTIARY_AUTHORIZED_EMAIL) {
    [
      env.GOOGLE_ROOT_EMAIL_2,
      env.ROOT_EMAIL_2,
      env.JACOB_ROOT_EMAIL,
      env.TERTIARY_ROOT_EMAIL,
      env.GOOGLE_EMAIL_2,
      env.GMAIL_USER_2,
      env.SMTP_USER_2,
      env.JACOB_EMAIL,
      env.TERTIARY_EMAIL,
      'jhncorp@jacobhollingsworth.net',
      'jhnfinance@jacobhollingsworth.net',
      'jhollingsworth@jacobhollingsworth.net',
      'jacob@jacobhollingsworth.net',
      TERTIARY_AUTHORIZED_EMAIL
    ].forEach(u => { if (u) candidates.add(cleanEmailString(u)); });
  } else {
    [
      env.GOOGLE_ROOT_EMAIL,
      env.ROOT_EMAIL,
      env.PRIMARY_ROOT_EMAIL,
      env.GOOGLE_ROOT_EMAIL_2,
      env.ROOT_EMAIL_2,
      env.GOOGLE_EMAIL,
      env.GMAIL_USER,
      env.SMTP_USER,
      env.GOOGLE_USER,
      env.EMAIL_USER,
      env.SMTP_FROM_EMAIL,
      env.SECONDARY_ROOT_EMAIL,
      env.HEALTH_ROOT_EMAIL,
      env.SECONDARY_EMAIL,
      PRIMARY_AUTHORIZED_EMAIL,
      SECONDARY_AUTHORIZED_EMAIL,
      accountEmail
    ].forEach(u => { if (u) candidates.add(cleanEmailString(u)); });
  }

  return [...candidates].filter(u => Boolean(u && u.includes('@')));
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
    env.GOOGLE_APP_PASSWORD_2 ||
    env.GOOGLE_APP_PASS_2 ||
    env.GMAIL_APP_PASS_2 ||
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

  const secPass = primaryAppPass;

  const rawGoogleAppPass2 = cleanPassword(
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
    accounts.push({
      id: s.id,
      email: s.email,
      name: defaultSenderName,
      domain: s.domain,
      user: s.email,
      pass: primaryAppPass,
      isDefault: false
    });
  }

  // Warmup-only accounts (domain warm up campaigns only â€” excluded from regular rotation)
  const warmupAccounts = [
    { email: 'fusionhahaha@gmail.com', pass: env.FUSION_APP_PASSWORD },
    { email: 'jacobhollingsworth.net@gmail.com', pass: env.JHNNET_APP_PASSWORD },
    { email: 'jlatimer94@yahoo.com', pass: env.YAHOO_APP_PASSWORD }
  ];
  for (const wa of warmupAccounts) {
    const pass = cleanPassword(wa.pass);
    if (pass) {
      accounts.push({
        id: `warmup_${wa.email.replace(/[^a-z0-9]/gi, '_')}`,
        email: wa.email.toLowerCase(),
        name: defaultSenderName,
        domain: wa.email.split('@')[1],
        user: wa.email,
        pass: pass,
        isDefault: false,
        isWarmup: true
      });
    }
  }

  return accounts;
}

function getNextRotatedSenderAccount(accounts) {
  const validAccounts = accounts.filter(a =>
    !a.isWarmup && a.pass && a.pass.trim().length > 0 && !isLegacyJhnFinanceDomain(a.email)
  );
  const pool = validAccounts.length > 0 ? validAccounts : accounts.filter(a => !a.isWarmup && !isLegacyJhnFinanceDomain(a.email));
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
  const b1Title = resolve(template.bullet1Title || 'âŒ The Bank Gets Paid First, Heirs Receive Zero:');
  const b1 = resolve(
    template.bullet1Text ||
      'The bank gets paid first, your household may not see any shares at all. There is just enough to cover the mortgage payment (not including additional interest or expense).'
  );
  const b2Title = resolve(template.bullet2Title || 'âŒ If Anything Rains On Your Parade:');
  const b2 = resolve(
    template.bullet2Text ||
      'Anything can happen. Life is full of surprises. The best kind of safety is preparation.'
  );
  const b3Title = resolve(template.bullet3Title || 'âœ”ï¸ Direct Household Ownership:');
  const b3 = resolve(
    template.bullet3Text ||
      "Your loan amounts may have been paid in on contract, and there's not a thing anyone can do to stop it, and heirs keep 100% of the principal and interest value."
  );
  const b4Title = resolve(template.bullet4Title || 'âœ”ï¸ Quick Execution & Advancements:');
  const b4 = resolve(
    template.bullet4Text ||
      'We have price points that borrow tech advancements other Minnesota agencies simply cannot touch. On top of that, plans are deeply monitored and evaluated in suitability and truth. All plans come with 0 hidden agencies or broker fees. Set your estimations, get your strategy professionally audited in 24-48 hours behind the scenes.'
  );
  const ctaUrl = template.ctaUrl || 'https://exchange.jhnfinance.net/mortgage';
  const bottomBtnText = resolve(template.bottomButtonText || template.ctaText || 'Review Your Hennepin County Rate Options');

  const showBanner1 = template.includeBanner1 !== false && Boolean(template.banner1Url);
  const showBanner2 = template.includeBanner2 !== false && Boolean(template.banner2Url);

  // Use CID references for MIME attachments when banner URL is a data URL; otherwise use direct URL
  const banner1Cid = showBanner1 ? 'mortgageBanner1' : null;
  const banner2Cid = showBanner2 ? 'mortgageBanner2' : null;

  const banner1Src = showBanner1
    ? (template.banner1Url.startsWith('data:') ? `cid:${banner1Cid}` : template.banner1Url)
    : null;
  const banner2Src = showBanner2
    ? (template.banner2Url.startsWith('data:') ? `cid:${banner2Cid}` : template.banner2Url)
    : null;

  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1-transitional.dtd">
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

          <!-- 3. Four Centered Marketing Points (âŒ / âŒ / âœ”ï¸ / âœ”ï¸) -->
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
                  JHN Finance is an independent Minnesota-licensed resident agency under the <a href="https://mn.gov/commerce/licensing/license-lookup/" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minnesota Department of Commerce</a> [MN License Number: 40816854] and abides in truth and best interest of its clients and all policy evaluations comply with Minn. Stat. Â§ 72A.2032 best interest obligations and care obligations. The reference to licensing is not an endorsement, sponsorship, or implied endorsement or sponsorship of the licensee or its products, by the State of Minnesota, the Department of Commerce, or any other state agency.
                </p>

                <p style="margin: 0 0 14px 0;">
                  Jacob Hollingsworth Network Corporation, DBA JHN FINANCE is a Registered Non-Residential Agency in the state of Missouri [MO License Number: 40816854].
                </p>

                <p style="margin: 0 0 14px 0;">
                  Licensed Professional Consumer Protection Notice: â€œYou should never accept insurance advice, policy recommendations, or plan enrollments from an unlicensed producer, agent, or corporate representative.â€
                </p>

                <p style="margin: 0 0 14px 0;">
                  State Regulatory Statutory Notice (<a href="https://www.revisor.mn.gov/statutes/cite/60K.32" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minn. Stat. Â§ 60K.32</a>): Under Minnesota law (<a href="https://www.revisor.mn.gov/statutes/cite/60K.32" target="_blank" style="color: #1d4ed8; text-decoration: underline;">Minn. Stat. Â§ 60K.32</a>), no individual may sell, solicit, or negotiate insurance in the State of Minnesota unless they hold an active Insurance Producer license issued by the Minnesota Department of Commerce for the specific line of authority. Acting or assuming to act as an insurance producer without an active license is a gross misdemeanor under state statute. JHN Finance operates as a fully licensed, independent insurance brokerage. All client guidance, plan analyses, and policy enrollments are conducted exclusively by state-credentialed insurance producers.
                </p>

                <p style="margin: 0 0 14px 0;">
                  JHN EXCLUSIVEâ„¢ Logo is the exclusive property Trademark of Jacob Hollingsworth Network Corporation in the state of Minnesota, and may not be used, distributed, or otherwise commercialized without the expressed written consent of Jacob Hollingsworth Network Corporation, or Jacob L. Hollingsworth.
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
// SMTP Transport (Direct SMTP via Node.js TLS on port 465)
// ============================================================================

// Wraps a TLS socket for promise-based, line-by-line SMTP I/O
class SmtpSocket {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.pending = [];
    this.destroyed = false;

    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      this.buffer += chunk;
      this.drain();
    });
    socket.on('error', (err) => {
      this.destroyed = true;
      const p = this.pending.shift();
      if (p) p.reject(err);
    });
    socket.on('end', () => {
      this.destroyed = true;
      const p = this.pending.shift();
      if (p) p.reject(new Error('SMTP socket closed unexpectedly'));
    });
    socket.on('close', () => {
      this.destroyed = true;
      const p = this.pending.shift();
      if (p) p.reject(new Error('SMTP socket closed'));
    });
  }

  drain() {
    while (this.buffer.includes('\n') && this.pending.length > 0) {
      const idx = this.buffer.indexOf('\n');
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      const p = this.pending.shift();
      p.resolve(line);
    }
  }

  readLine() {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.drain();
    });
  }

  async readResponse() {
    let line = await this.readLine();
    while (line.length >= 4 && line[3] === '-') {
      line = await this.readLine();
    }
    return line;
  }

  send(cmd) {
    return new Promise((resolve, reject) => {
      this.socket.write(cmd + '\r\n', (err) => {
        if (err) reject(err); else resolve();
      });
    });
  }

  end() {
    try { this.socket.end(); } catch {}
  }
}

// ============================================================================
// Multipart/related MIME builder (matches Next.js nodemailer pattern)
// Keeps HTML under 20KB by attaching images as separate MIME parts with CID refs
// ============================================================================

const CRLF = '\r\n';

function wrapBase64(b64) {
  return b64.match(/.{1,76}/g)?.join(CRLF) || b64;
}

function buildMultipartMimeMessage(emailPayload, template) {
  const boundary = `----JHNBoundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const parts = [];

  // Part 1: HTML body (base64-encoded, cid: references for images)
  const html = emailPayload.html || '';
  const htmlB64 = Buffer.from(html, 'utf8').toString('base64');
  parts.push([
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(htmlB64)
  ].join(CRLF));

  // Build full attachment list: explicit attachments + template-based image URLs
  const attachments = emailPayload.attachments || [];
  const allAttachments = [...attachments];

  // Add template-based image URLs as attachments with fixed CIDs matching HTML template
  if (template) {
    if (template.banner1Url && template.banner1Url.startsWith('data:')) {
      allAttachments.push({ dataUrl: template.banner1Url, filename: 'mortgageBanner1.jpg', cid: 'mortgageBanner1' });
    }
    if (template.banner2Url && template.banner2Url.startsWith('data:')) {
      allAttachments.push({ dataUrl: template.banner2Url, filename: 'mortgageBanner2.jpg', cid: 'mortgageBanner2' });
    }
  }

  const CID_MAP = { 0: 'mortgageBanner1', 1: 'mortgageBanner2' };
  for (let idx = 0; idx < allAttachments.length; idx++) {
    const att = allAttachments[idx];
    if (!att) continue;

    let base64Data, mimeType, filename, cid, disposition;

    // Handle data URL attachments (inline images from templates)
    if (att.dataUrl) {
      const match = att.dataUrl.match(/^data:(image\/[^;]+);base64,([\s\S]+)$/i);
      if (!match) continue;
      mimeType = match[1].toLowerCase();
      base64Data = match[2].replace(/\s+/g, '');
      filename = att.filename || 'image.jpg';
      cid = att.cid || CID_MAP[idx] || filename.replace(/[^a-z0-9]/gi, '_').toLowerCase();
      disposition = 'inline';
    }
    // Handle base64 content attachments (raw file attachments from JSON POST)
    else if (att.content) {
      base64Data = typeof att.content === 'string' ? att.content.replace(/\s+/g, '') : Buffer.from(att.content).toString('base64');
      mimeType = att.contentType || 'application/octet-stream';
      filename = att.filename || 'attachment';
      cid = undefined;
      disposition = 'attachment';
    } else {
      continue;
    }

    parts.push([
      `Content-Type: ${mimeType}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: ${disposition}; filename="${filename}"`,
      cid ? `Content-ID: <${cid}>` : '',
      '',
      wrapBase64(base64Data)
    ].filter(Boolean).join(CRLF));
  }

  // Top-level headers (go before the blank line in SMTP DATA)
  const topHeaders = [
    'MIME-Version: 1.0',
    `Content-Type: multipart/related; boundary="${boundary}"`
  ];

  // Body: --boundary + part1 + --boundary + part2 + ... + --boundary--
  const body = `--${boundary}${CRLF}` + parts.join(`${CRLF}--${boundary}${CRLF}`) + `${CRLF}--${boundary}--`;

  return {
    headers: topHeaders,
    body
  };
}

// ============================================================================
// SMTP Transport (Direct SMTP via Node.js TLS on port 465)
// ============================================================================

async function sendViaSmtpDirect(user, pass, emailPayload, env) {
  let smtp;
  let socket;
  let step = 'connect';

  // Block Yahoo domains from receiving emails sent from jacobhollingsworth.net
  if (isJacobhollingsworthDomain(user) && isYahooDomain(emailPayload?.to)) {
    return { ok: false, error: `Blocked: jacobhollingsworth.net domain cannot send to Yahoo email addresses` };
  }

  try {
    socket = tlsConnect({ host: 'smtp.gmail.com', port: 465 });
    step = 'tls-handshake';
    await new Promise((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });

    smtp = new SmtpSocket(socket);

    // Read greeting
    step = 'greeting';
    let line = await smtp.readResponse();
    if (!line.startsWith('220')) throw new Error(`SMTP greeting failed: ${line}`);

    // EHLO (once)
    step = 'ehlo';
    await smtp.send('EHLO jhnfinance.net');
    line = await smtp.readResponse();
    if (!line.startsWith('250')) throw new Error(`EHLO failed: ${line}`);

    const candidates = buildCandidateUsers(user, env);

    // For jacobhollingsworth.net domain, try master root jhncorp@jacobhollingsworth.net first
    if (isJacobhollingsworthDomain(user)) {
      candidates.sort((a, b) => (a === 'jhncorp@jacobhollingsworth.net' ? -1 : b === 'jhncorp@jacobhollingsworth.net' ? 1 : 0));
    }
    let lastErr;
    let authenticatedUser;

    const reconnectSmtp = async () => {
      socket = tlsConnect({ host: 'smtp.gmail.com', port: 465 });
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      smtp = new SmtpSocket(socket);
      line = await smtp.readResponse();
      if (!line.startsWith('220')) throw new Error(`SMTP greeting failed: ${line}`);
      await smtp.send('EHLO jhnfinance.net');
      line = await smtp.readResponse();
      if (!line.startsWith('250')) throw new Error(`EHLO failed: ${line}`);
    };

    // Try multiple passwords per candidate user â€” Google App Passwords require
    // the root mailbox username, but the correct password may be GOOGLE_APP_PASSWORD
    // or GOOGLE_APP_PASSWORD_2 depending on which root owns the alias.
    const passCandidates = Array.from(new Set([
      pass,
      env.GOOGLE_APP_PASSWORD,
      env.GOOGLE_APP_PASSWORD_2,
      env.SMTP_PASS,
      env.SMTP_PASS_2
    ])).filter(Boolean);

    for (const authUser of candidates) {
      for (const authPass of passCandidates) {
        try {
          // AUTH LOGIN
          step = 'auth-login';
          await smtp.send('AUTH LOGIN');
          line = await smtp.readResponse();
          if (!line.startsWith('334')) throw new Error(`AUTH LOGIN challenge failed: ${line}`);

          step = 'auth-username';
          await smtp.send(Buffer.from(authUser, 'utf8').toString('base64'));
          line = await smtp.readResponse();
          if (!line.startsWith('334')) throw new Error(`Username challenge failed: ${line}`);

          step = 'auth-password';
          await smtp.send(Buffer.from(authPass, 'utf8').toString('base64'));
          line = await smtp.readResponse();
          if (!line.startsWith('235')) throw new Error(`Password authentication failed: ${line}`);

          // Auth succeeded â€” proceed with message
          authenticatedUser = authUser;
          break;
        } catch (e) {
          lastErr = e;
          const msg = String(e?.message || '');
          const isSocketErr = msg.includes('write after a stream was destroyed') || smtp.destroyed || socket?.destroyed;

          if (msg.includes('535') || msg.includes('BadCredentials') || msg.includes('not accepted')) {
            try { await smtp.send('RSET'); line = await smtp.readResponse(); } catch {}
            continue; // try next password for this user
          }

          if (isSocketErr) {
            try { await reconnectSmtp(); } catch (reErr) { throw reErr; }
            continue; // retry same user/pass on new socket
          }

          throw e;
        }
      }
      if (authenticatedUser) break; // found working user/pass, stop trying candidates
    }

    if (!line || !line.startsWith('235')) {
      throw new Error(`SMTP auth failed for all candidates: ${lastErr?.message || 'no candidate accepted'}`);
    }

    // MAIL FROM (must match authenticated SMTP user for Gmail)
    step = 'mail-from';
    await smtp.send(`MAIL FROM:<${authenticatedUser}>`);
    line = await smtp.readResponse();
    if (!line.startsWith('250')) throw new Error(`MAIL FROM failed: ${line}`);

    // RCPT TO
    step = 'rcpt-to';
    const extractEmail = (hdr) => hdr.replace(/^"[^"]*"\s*</, '').replace(/>$/, '');
    await smtp.send(`RCPT TO:<${extractEmail(emailPayload.to)}>`);
    line = await smtp.readResponse();
    if (!line.startsWith('250')) throw new Error(`RCPT TO failed: ${line}`);

    // DATA
    step = 'data';
    await smtp.send('DATA');
    line = await smtp.readResponse();
    if (!line.startsWith('354')) throw new Error(`DATA failed: ${line}`);

    // Build multipart/related MIME message (HTML body + image attachments as separate parts)
    step = 'message';
    const mimeMsg = buildMultipartMimeMessage(emailPayload, emailPayload.template);

    const msg = [
      `From: ${emailPayload.from}`,
      `To: ${emailPayload.to}`,
      `Subject: ${emailPayload.subject}`,
      `Reply-To: ${emailPayload.replyTo}`,
      ...mimeMsg.headers,
      '',
      mimeMsg.body,
      '.'
    ].join('\r\n');

    await smtp.send(msg);
    line = await smtp.readResponse();
    if (!line.startsWith('250')) throw new Error(`Message send failed: ${line}`);

    return { ok: true, step };
  } catch (e) {
    return { ok: false, error: `SMTP failed at step '${step}': ${e?.message || 'SMTP direct send failed'}` };
  }
}

async function sendMultipleViaSmtpDirect(emailPayloads, env) {
  let smtp;
  let socket;
  let step = 'connect';
  let line;

  // Block Yahoo domains from receiving emails sent from jacobhollingsworth.net
  for (const { account, emailPayload } of emailPayloads) {
    if (isJacobhollingsworthDomain(account?.email || account?.user || '') && isYahooDomain(emailPayload?.to)) {
      return { ok: false, error: `Blocked: jacobhollingsworth.net domain cannot send to Yahoo email addresses` };
    }
  }

  const connectSmtp = async () => {
    socket = tlsConnect({ host: 'smtp.gmail.com', port: 465 });
    step = 'tls-handshake';
    await new Promise((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    smtp = new SmtpSocket(socket);
    step = 'greeting';
    line = await smtp.readResponse();
    if (!line.startsWith('220')) throw new Error(`SMTP greeting failed: ${line}`);
    step = 'ehlo';
    await smtp.send('EHLO jhnfinance.net');
    line = await smtp.readResponse();
    if (!line.startsWith('250')) throw new Error(`EHLO failed: ${line}`);
  };

  const tryAuth = async (authUser, pass) => {
    await smtp.send('AUTH LOGIN');
    line = await smtp.readResponse();
    if (!line.startsWith('334')) throw new Error(`AUTH LOGIN challenge failed: ${line}`);

    await smtp.send(Buffer.from(authUser, 'utf8').toString('base64'));
    line = await smtp.readResponse();
    if (!line.startsWith('334')) throw new Error(`Username challenge failed: ${line}`);

    await smtp.send(Buffer.from(pass, 'utf8').toString('base64'));
    line = await smtp.readResponse();
    if (!line.startsWith('235')) throw new Error(`Password authentication failed: ${line}`);
  };

  try {
    await connectSmtp();

    // Authenticate ONCE with root credentials â€” Gmail permits sending from
    // verified alias From: addresses after a single root SMTP auth.
    // jhncorp@jacobhollingsworth.net is the master root for ALL JHN domains;
    // try it first so sends from jacobhollingsworth.net domain are authorized.
    const firstAccount = emailPayloads[0]?.account;
    const firstPass = firstAccount?.pass || '';
    const firstCandidates = firstAccount ? buildCandidateUsers(firstAccount.user || firstAccount.email, env) : [];

    // Prioritized auth users: master root first, then first-account candidates
    const authUsers = ['jhncorp@jacobhollingsworth.net', ...firstCandidates.filter(u => u !== 'jhncorp@jacobhollingsworth.net')];

    // Try multiple passwords per candidate user â€” Google App Passwords require
    // the root mailbox username, but the correct password may be GOOGLE_APP_PASSWORD
    // or GOOGLE_APP_PASSWORD_2 depending on which root owns the alias.
    const passCandidates = Array.from(new Set([
      firstPass,
      env.GOOGLE_APP_PASSWORD,
      env.GOOGLE_APP_PASSWORD_2,
      env.SMTP_PASS,
      env.SMTP_PASS_2
    ])).filter(Boolean);

    let authSucceeded = false;
    let lastAuthErr;
    let authenticatedUser;

    for (const authUser of authUsers) {
      for (const authPass of passCandidates) {
        // jhncorp@jacobhollingsworth.net needs GOOGLE_APP_PASSWORD, not GOOGLE_APP_PASSWORD_2
        const effectivePass = authUser === 'jhncorp@jacobhollingsworth.net' ? env.GOOGLE_APP_PASSWORD : authPass;
        try {
          step = `auth-login-root-${authUser}`;
          await tryAuth(authUser, effectivePass);
          authSucceeded = true;
          authenticatedUser = authUser;
          break;
        } catch (e) {
          lastAuthErr = e;
          const msg = String(e?.message || '');
          const isSocketErr = msg.includes('write after a stream was destroyed') || smtp.destroyed || socket?.destroyed;

          if (isSocketErr) {
            try { await connectSmtp(); } catch (reErr) { throw reErr; }
            continue;
          }

          if (!msg.includes('535') && !msg.includes('BadCredentials') && !msg.includes('not accepted')) {
            throw e;
          }
          // No RSET between candidates â€” retry AUTH directly on same connection
          continue;
        }
      }
      if (authSucceeded) break;
    }

    if (!authSucceeded) {
      return { ok: false, error: `SMTP root auth failed: ${lastAuthErr?.message || 'no candidate accepted'}` };
    }

    const results = [];
    const extractEmail = (hdr) => hdr.replace(/^"[^"]*"\s*</, '').replace(/>$/, '');

    for (let i = 0; i < emailPayloads.length; i++) {
      const { account, emailPayload } = emailPayloads[i];

      step = `mail-from-${i}`;
      await smtp.send(`MAIL FROM:<${authenticatedUser}>`);
      line = await smtp.readResponse();
      if (!line.startsWith('250')) { results.push({ sender: account.email, ok: false, error: `MAIL FROM failed: ${line}` }); continue; }

      step = `rcpt-to-${i}`;
      await smtp.send(`RCPT TO:<${extractEmail(emailPayload.to)}>`);
      line = await smtp.readResponse();
      if (!line.startsWith('250')) { results.push({ sender: account.email, ok: false, error: `RCPT TO failed: ${line}` }); continue; }

      step = `data-${i}`;
      await smtp.send('DATA');
      line = await smtp.readResponse();
      if (!line.startsWith('354')) { results.push({ sender: account.email, ok: false, error: `DATA failed: ${line}` }); continue; }

      // Build multipart/related MIME message (HTML body + image attachments as separate parts)
      step = `message-${i}`;
      const mimeMsg = buildMultipartMimeMessage(emailPayload, emailPayload.template);

      const msg = [
        `From: ${emailPayload.from}`,
        `To: ${emailPayload.to}`,
        `Subject: ${emailPayload.subject}`,
        `Reply-To: ${emailPayload.replyTo}`,
        ...mimeMsg.headers,
        '',
        mimeMsg.body,
        '.'
      ].join('\r\n');

      await smtp.send(msg);
      line = await smtp.readResponse();
      if (!line.startsWith('250')) { results.push({ sender: account.email, ok: false, error: `Message send failed: ${line}` }); continue; }

      results.push({ sender: account.email, ok: true });
    }

    return { ok: true, results };
  } catch (e) {
    return { ok: false, error: `SMTP multi failed at step '${step}': ${e?.message || 'SMTP multi send failed'}` };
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

const EMAIL_ROUTES = ['/api/email/send', '/api/email/send-batch', '/api/email/send-test', '/api/email/upload-image'];

function isEmailRoute(pathname) {
  return EMAIL_ROUTES.some((r) => pathname === r || pathname.startsWith(r + '/'));
}

async function compressImage(dataUrl, maxBytes = 35 * 1024, maxWidth = 600, maxHeight = 400, quality = 0.75) {
  const match = dataUrl.match(/^data:(image\/[^;]+);base64,([\s\S]+)$/i);
  if (!match) return { url: dataUrl, compressed: false, size: 0, originalSize: 0 };

  const mimeType = match[1].toLowerCase();
  const base64Clean = match[2].replace(/\s+/g, '');
  const originalSize = Buffer.byteLength(base64Clean, 'base64');

  // Already small enough â€” return as-is
  if (originalSize <= maxBytes) {
    return { url: dataUrl, compressed: false, size: originalSize, originalSize };
  }

  try {
    const blob = new Blob([Buffer.from(base64Clean, 'base64')], { type: mimeType });
    const imageBitmap = await createImageBitmap(blob);

    let width = imageBitmap.width;
    let height = imageBitmap.height;

    // Scale down dimensions proportionally
    if (width > maxWidth) {
      height = Math.round(height * (maxWidth / width));
      width = maxWidth;
    }
    if (height > maxHeight) {
      width = Math.round(width * (maxHeight / height));
      height = maxHeight;
    }

    // Draw to offscreen canvas and export as JPEG at reduced quality
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imageBitmap, 0, 0, width, height);

    const compressedBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    const compressedBuffer = Buffer.from(await compressedBlob.arrayBuffer());
    const compressedDataUrl = `data:image/jpeg;base64,${compressedBuffer.toString('base64')}`;

    return {
      url: compressedDataUrl,
      compressed: true,
      size: compressedBuffer.length,
      originalSize
    };
  } catch (e) {
    // If compression fails, return original
    return { url: dataUrl, compressed: false, size: originalSize, originalSize, compressionError: String(e?.message || 'compression failed') };
  }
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

  // Auto-compress image at upload time â€” no manual compression needed
  const compression = await compressImage(dataUrl);

  return new Response(
    JSON.stringify({
      success: true,
      filename,
      url: compression.url,
      size: compression.size,
      originalSize: compression.originalSize,
      compressed: compression.compressed,
      mimeType: 'image/jpeg',
      uploadedAt: new Date().toISOString(),
      compressionNote: compression.compressed
        ? `Image auto-compressed from ${(compression.originalSize / 1024).toFixed(1)}KB to ${(compression.size / 1024).toFixed(1)}KB for email delivery.`
        : compression.compressionError
          ? `Compression skipped: ${compression.compressionError}`
          : ''
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function handleEmailRoute(request, env) {
  const url = new URL(request.url);
  const pathname = url.pathname;

  // Handle image upload (returns base64 dataUrl as the URL â€” no storage needed)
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
  // SEND-TEST format: { recipientEmail, senderEmail, testAllSenders, testRotation, trioTest, rotationCount, template, leadSample }
  // ============================================================================
  if (body.recipientEmail || body.testAllSenders || body.testRotation || body.trioTest) {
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
      const validSenders = senderAccounts.filter(a => !a.isWarmup && a.pass && a.pass.trim().length > 0);
      if (validSenders.length === 0) {
        return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      // Build all email payloads with associated accounts
      const emailPayloads = validSenders.map(account => {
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
        return {
          account,
          emailPayload: {
            to: recipientEmail,
            from: `"${senderName}" <${account.email}>`,
            replyTo: replyTo,
            subject,
            html: htmlContent,
            attachments: body.attachments || [],
            template: body.template || {}
          }
        };
      });

      const smtpApiUrl = env.SMTP_API_URL;
      const smtpApiKey = env.SMTP_API_KEY;

      // GOOGLE_APP_URL kept in env for future contact processing, not used for email delivery
      if (smtpApiUrl) {
        const results = [];
        for (const { account, emailPayload } of emailPayloads) {
          const sr = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
          if (!sr.ok) {
            results.push({ sender: account.email, recipient: recipientEmail, success: false, error: sr.error || 'SMTP API failure' });
          } else {
            results.push({ sender: account.email, recipient: recipientEmail, success: true, message: `Delivered via SMTP API (${account.email})` });
          }
        }
        const passed = results.filter(r => r.success).length;
        return new Response(JSON.stringify({ success: passed > 0, results, total: validSenders.length, passed }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } else {
        const multiResult = await sendMultipleViaSmtpDirect(emailPayloads, env);

        if (!multiResult.ok) {
          const errMsg = String(multiResult.error || 'SMTP multi send failed');
          const stepMatch = errMsg.match(/at step '([^']+)'/);
          return new Response(
            JSON.stringify({
              success: false,
              error: errMsg,
              step: stepMatch ? stepMatch[1] : null,
              detail: errMsg,
              code: 'SMTP_MULTI_SEND_FAILED'
            }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const results = multiResult.results.map((r, i) => ({
          sender: r.sender,
          recipient: recipientEmail,
          success: r.ok,
          message: r.ok ? `Delivered via SMTP (${r.sender})` : r.error || 'SMTP transmission failure',
          error: r.ok ? undefined : r.error
        }));

        const passed = results.filter(r => r.success).length;
        return new Response(JSON.stringify({ success: passed > 0, results, total: validSenders.length, passed }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }

    // Rotation test: send N sequential emails across rotating sender domains
    if (body.testRotation) {
      const nonWarmupAccounts = senderAccounts.filter(a => !a.isWarmup);
      const rotationCount = Math.min(Math.max(body.rotationCount || nonWarmupAccounts.length, 1), nonWarmupAccounts.length);
      const validSenders = nonWarmupAccounts.filter(a => a.pass && a.pass.trim().length > 0);
      if (validSenders.length === 0) {
        return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      // Build all email payloads with associated accounts
      const emailPayloads = [];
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

        emailPayloads.push({
          account,
          emailPayload: {
            to: recipientEmail,
            from: `"${senderName}" <${account.email}>`,
            replyTo: replyTo,
            subject,
            html: htmlContent,
            attachments: body.attachments || [],
            template: body.template || {}
          }
        });
      }

      const smtpApiUrl = env.SMTP_API_URL;
      const smtpApiKey = env.SMTP_API_KEY;

      // GOOGLE_APP_URL kept in env for future contact processing, not used for email delivery
      if (smtpApiUrl) {
        const results = [];
        for (const { account, emailPayload } of emailPayloads) {
          const sr = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
          if (!sr.ok) {
            results.push({ sender: account.email, recipient: recipientEmail, success: false, error: sr.error || 'SMTP API failure' });
          } else {
            results.push({ sender: account.email, recipient: recipientEmail, success: true, message: `Delivered via SMTP API (${account.email})` });
          }
        }
        const passed = results.filter(r => r.success).length;
        return new Response(JSON.stringify({ success: passed > 0, results, total: rotationCount, passed }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } else {
        const multiResult = await sendMultipleViaSmtpDirect(emailPayloads, env);

        if (!multiResult.ok) {
          const errMsg = String(multiResult.error || 'SMTP multi send failed');
          const stepMatch = errMsg.match(/at step '([^']+)'/);
          return new Response(
            JSON.stringify({
              success: false,
              error: errMsg,
              step: stepMatch ? stepMatch[1] : null,
              detail: errMsg,
              code: 'SMTP_MULTI_SEND_FAILED'
            }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const results = multiResult.results.map((r, i) => ({
          sender: r.sender,
          recipient: recipientEmail,
          success: r.ok,
          message: r.ok ? `Delivered via SMTP (${r.sender})` : r.error || 'SMTP transmission failure',
          error: r.ok ? undefined : r.error
        }));

        const passed = results.filter(r => r.success).length;
        return new Response(JSON.stringify({ success: passed > 0, results, total: rotationCount, passed }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }

    // Trio test: three senders send to each other in a loop
    // insurance@jhnfinance.net â†’ insurance@jhnfhealth.net â†’ jhnfinance@jacobhollingsworth.net â†’ insurance@jhnfinance.net
    if (body.trioTest) {
      const trio = [
        { from: PRIMARY_AUTHORIZED_EMAIL, to: SECONDARY_AUTHORIZED_EMAIL },
        { from: SECONDARY_AUTHORIZED_EMAIL, to: TERTIARY_AUTHORIZED_EMAIL },
        { from: TERTIARY_AUTHORIZED_EMAIL, to: PRIMARY_AUTHORIZED_EMAIL }
      ];
      const template = body.template || {};
      const leadSample = body.leadSample || {};
      const results = [];

      // Build email payloads with associated accounts â€” single SMTP connection for all sends
      const emailPayloads = [];
      for (const { from, to } of trio) {
        const account = senderAccounts.find(a => a.email === from && a.pass && a.pass.trim().length > 0);
        if (!account) {
          results.push({ sender: from, recipient: to, success: false, error: `No configured sender account for ${from}` });
          continue;
        }

        const senderName = account.name || 'Jacob Hollingsworth | JHN Finance';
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

        emailPayloads.push({
          account,
          emailPayload: {
            to,
            from: `"${senderName}" <${from}>`,
            replyTo: from,
            subject,
            html: htmlContent,
            attachments: body.attachments || [],
            template: body.template || {}
          }
        });
      }

      if (emailPayloads.length === 0) {
        return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      // Gmail clip warning: ~100KB HTML size threshold â€” warn but don't block
      // Images are auto-compressed at upload time, so most emails will be under this
      const GMAIL_CLIP_BYTES = 100000;
      const oversizedEmails = emailPayloads.filter(p => Buffer.byteLength(p.emailPayload.html, 'utf8') > GMAIL_CLIP_BYTES);
      const gmailClipWarning = oversizedEmails.length > 0;

      const smtpApiUrl = env.SMTP_API_URL;
      const smtpApiKey = env.SMTP_API_KEY;

      if (smtpApiUrl) {
        const apiResults = [];
        for (const { account, emailPayload } of emailPayloads) {
          const sr = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
          apiResults.push({
            sender: account.email,
            recipient: emailPayload.to,
            success: sr.ok,
            message: sr.ok ? `Delivered via SMTP API (${account.email})` : sr.error || 'SMTP API failure',
            error: sr.ok ? undefined : sr.error
          });
        }
        const passed = apiResults.filter(r => r.success).length;
        return new Response(JSON.stringify({ success: passed > 0, results: apiResults, total: emailPayloads.length, passed }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } else {
        const multiResult = await sendMultipleViaSmtpDirect(emailPayloads, env);

        if (!multiResult.ok) {
          const errMsg = String(multiResult.error || 'SMTP multi send failed');
          const stepMatch = errMsg.match(/at step '([^']+)'/);
          return new Response(
            JSON.stringify({
              success: false,
              error: errMsg,
              step: stepMatch ? stepMatch[1] : null,
              detail: errMsg,
              code: 'SMTP_MULTI_SEND_FAILED'
            }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const apiResults = multiResult.results.map((r, i) => ({
          sender: r.sender,
          recipient: emailPayloads[i]?.emailPayload?.to || '',
          success: r.ok,
          message: r.ok ? `Delivered via SMTP (${r.sender})` : r.error || 'SMTP transmission failure',
          error: r.ok ? undefined : r.error
        }));

        const passed = apiResults.filter(r => r.success).length;
        const emailSizeBytes = Buffer.byteLength(htmlContent, 'utf8');
        return new Response(JSON.stringify({ success: passed > 0, results: apiResults, total: emailPayloads.length, passed, emailSizeBytes, gmailClipWarning }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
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
      attachments: body.attachments || [],
      template: body.template || {}
    };

    // Gmail clip warning for single send â€” warn but don't block
    const GMAIL_CLIP_BYTES = 100000;
    const singleSize = Buffer.byteLength(htmlContent, 'utf8');
    const singleGmailClipWarning = singleSize > GMAIL_CLIP_BYTES;

    const smtpApiUrl = env.SMTP_API_URL;
    const smtpApiKey = env.SMTP_API_KEY;
    const senderPass = account.pass;
    const senderUser = account.user;

    // GOOGLE_APP_URL kept in env for future contact processing, not used for email delivery
    let sendResult;
    if (smtpApiUrl) {
      sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    } else {
      sendResult = await sendViaSmtpDirect(senderUser, senderPass, emailPayload, env);
    }

    if (!sendResult.ok) {
      const errMsg = String(sendResult.error || 'SMTP transmission failure');
      const stepMatch = errMsg.match(/at step '([^']+)'/);
      return new Response(
        JSON.stringify({
          success: false,
          error: errMsg,
          step: stepMatch ? stepMatch[1] : null,
          detail: errMsg,
          senderUsed: effectiveSender,
          code: 'SMTP_SEND_FAILED'
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ success: true, recipient: recipientEmail, senderUsed: effectiveSender, message: `Delivered via SMTP (${effectiveSender})`, emailSizeBytes: singleSize, gmailClipWarning: singleGmailClipWarning }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  // ============================================================================
  // SEND (raw): { to, from, replyTo, subject, text, html, attachments }
  // ============================================================================
  if (body.to) {
    const senderAccounts = buildSenderAccounts(env);
    const account = senderAccounts.find(a => a.pass && a.pass.trim().length > 0) || senderAccounts[0] || null;
    if (!account) {
      return new Response(JSON.stringify({ error: 'No sender accounts with passwords configured' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const emailPayload = {
      to: body.to,
      from: body.from || `"JHN Finance <${account.email}>`,
      replyTo: body.replyTo || account.email,
      subject: body.subject || 'JHN Finance Application Submission',
      text: body.text || '',
      html: body.html || '',
      attachments: body.attachments || []
    };

    const smtpApiUrl = env.SMTP_API_URL;
    const smtpApiKey = env.SMTP_API_KEY;
    let sendResult;
    if (smtpApiUrl) {
      sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    } else {
      sendResult = await sendViaSmtpDirect(account.user, account.pass, emailPayload, env);
    }

    if (!sendResult.ok) {
      const errMsg = String(sendResult.error || 'SMTP transmission failure');
      const stepMatch = errMsg.match(/at step '([^']+)'/);
      return new Response(
        JSON.stringify({
          success: false,
          error: errMsg,
          step: stepMatch ? stepMatch[1] : null,
          detail: errMsg,
          senderUsed: account.email,
          code: 'SMTP_SEND_FAILED'
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ success: true, recipient: body.to, senderUsed: account.email, message: `Delivered via SMTP (${account.email})` }),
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

    // Gmail clip warning for batch send â€” warn but don't block
    // Images are auto-compressed at upload time, so most emails will be under this
    const GMAIL_CLIP_BYTES = 100000;
    const batchSize = Buffer.byteLength(htmlContent, 'utf8');
    const batchGmailClipWarning = batchSize > GMAIL_CLIP_BYTES;

    const smtpApiUrl = env.SMTP_API_URL;
    const smtpApiKey = env.SMTP_API_KEY;
    const senderPass = account.pass;
    const senderUser = account.user;

    // GOOGLE_APP_URL kept in env for future contact processing, not used for email delivery
    let sendResult;
    if (smtpApiUrl) {
      sendResult = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    } else {
      sendResult = await sendViaSmtpDirect(senderUser, senderPass, emailPayload, env);
    }

    if (!sendResult.ok) {
      const errMsg = String(sendResult.error || 'SMTP transmission failure');
      const stepMatch = errMsg.match(/at step '([^']+)'/);
      logs.push({
        email,
        company,
        status: 'ERROR',
        message: errMsg,
        step: stepMatch ? stepMatch[1] : null,
        detail: errMsg,
        senderUsed: effectiveSender,
        gmailClipWarning: batchGmailClipWarning
      });
    } else {
      sentCount++;
      logs.push({
        email,
        company,
        status: 'SUCCESS',
        message: `Delivered via SMTP (${effectiveSender})`,
        senderUsed: effectiveSender,
        gmailClipWarning: batchGmailClipWarning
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
// CENTRAL TIME (America/Chicago) WAVE-NATIVE KV SCHEDULER & HARD STOP
// Stores, tracks, and triggers discrete Waves: e.g. Wave 1 (14 Emails), Wave 2 (13 Emails)
// ============================================================================

const CENTRAL_TZ = "America/Chicago";
const HARD_STOP_KEY = "system:hard_stop";
const CAMPAIGN_KV_PREFIX = "campaign:";
const WAVE_KV_PREFIX = "campaign_wave:";

function formatEpochInCentral(epochMs) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    timeZoneName: "short"
  }).format(new Date(epochMs));
}

function parseCentralTimeToEpochMs(input) {
  if (typeof input === "number" && Number.isFinite(input)) {
    return { epochMs: input, centralLabel: formatEpochInCentral(input) };
  }
  const raw = String(input || "").trim();
  if (!raw) {
    const now = Date.now();
    return { epochMs: now, centralLabel: formatEpochInCentral(now) };
  }
  if (/^\d{10,13}$/.test(raw)) {
    const num = raw.length === 10 ? Number(raw) * 1000 : Number(raw);
    return { epochMs: num, centralLabel: formatEpochInCentral(num) };
  }
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed)) throw new Error(`Invalid timestamp: ${raw}`);
    return { epochMs: parsed, centralLabel: formatEpochInCentral(parsed) };
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) {
    const fallback = Date.parse(raw);
    if (Number.isNaN(fallback)) {
      throw new Error(`Unrecognized Central Time format: "${raw}". Use YYYY-MM-DDTHH:mm or epoch ms.`);
    }
    return { epochMs: fallback, centralLabel: formatEpochInCentral(fallback) };
  }
  const [, y, m, d, hh, mm, ss = "00"] = match;
  const utcGuess = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  const chicagoParts = new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(new Date(utcGuess));
  const getPart = (type) => Number(chicagoParts.find((p) => p.type === type)?.value || 0);
  const asIfUtc = Date.UTC(
    getPart("year"),
    getPart("month") - 1,
    getPart("day"),
    getPart("hour") === 24 ? 0 : getPart("hour"),
    getPart("minute"),
    getPart("second")
  );
  const offsetMs = utcGuess - asIfUtc;
  const exactEpochMs = utcGuess + offsetMs;
  return { epochMs: exactEpochMs, centralLabel: formatEpochInCentral(exactEpochMs) };
}

function resolveSubjectTokens(rawSubject, lead) {
  let subject = rawSubject || "Making the Right Move for Your Home This Season | JHN Finance";
  return subject
    .replace(/{{homeAddress}}/g, lead.homeAddress || lead.address || lead.companyName || "your home")
    .replace(/{{address}}/g, lead.homeAddress || lead.address || lead.companyName || "your home")
    .replace(/{{companyName}}/g, lead.homeAddress || lead.address || lead.companyName || "your home")
    .replace(/{{contactName}}/g, lead.primaryContact?.name || lead.name || "Homeowner")
    .replace(/{{name}}/g, lead.primaryContact?.name || lead.name || "Homeowner")
    .replace(/{{city}}/g, lead.city || "Maple Grove")
    .replace(/{{county}}/g, lead.county || "Hennepin County");
}

async function dispatchSingleLeadWithExistingRouting(lead, template, rotateSenders, attachments, senderAccounts, env) {
  const email = (lead.email || (lead.primaryContact && lead.primaryContact.email) || "").trim().toLowerCase();
  if (!email.includes("@")) {
    return { ok: false, error: "Invalid email address", senderUsed: null };
  }

  let account = null;
  const normalizedTemplateSender = normalizeOfficialSenderEmail(
    lead.senderEmail || (template && template.senderEmail)
  );
  if (rotateSenders && !lead.senderEmail) {
    account = getNextRotatedSenderAccount(senderAccounts);
  } else {
    account = senderAccounts.find((a) => a.email === normalizedTemplateSender) || senderAccounts[0] || null;
  }

  const effectiveSender = account ? account.email : normalizedTemplateSender || PRIMARY_AUTHORIZED_EMAIL;
  const senderName = (template && template.senderName) || (account ? account.name : "Jacob Hollingsworth | JHN Finance");
  const replyTo = (template && template.replyToEmail) || effectiveSender;
  const htmlContent = renderJhnEmailHtml(lead, template || {}, true);
  const subject = resolveSubjectTokens(template && template.subject, lead);

  const emailPayload = {
    to: email,
    from: `"${senderName}" <${effectiveSender}>`,
    replyTo: normalizeOfficialSenderEmail(replyTo),
    subject,
    html: htmlContent,
    attachments: attachments || [],
    template: template || {}
  };

  const smtpApiUrl = env.SMTP_API_URL;
  const smtpApiKey = env.SMTP_API_KEY;
  if (smtpApiUrl) {
    const res = await sendViaSmtpApi(smtpApiUrl, smtpApiKey, [emailPayload]);
    return { ok: res.ok, error: res.error, senderUsed: effectiveSender };
  }
  const res = await sendViaSmtpDirect(account.user, account.pass, emailPayload, env);
  return { ok: res.ok, error: res.error, senderUsed: effectiveSender };
}

function sanitizeLeadForWave(rawLead) {
  const em = (rawLead.email || (rawLead.primaryContact && rawLead.primaryContact.email) || "").trim().toLowerCase();
  const { template: _t, attachments: _a, banner1Url: _b1, banner2Url: _b2, ...cleanLead } = rawLead;
  return { ...cleanLead, email: em, _status: "pending" };
}

function buildWavesFromRestrictions(leads, baseEpochMs, options = {}) {
  const waveSize = Math.max(1, Number(options.waveSize || options.batchSize || 14));
  const waveJitter = Number(options.waveSizeJitter ?? 1);
  const waveIntervalMs = Math.max(60000, Number(options.waveIntervalMinutes || 15) * 60000);

  const waves = [];
  let cursor = 0;
  let waveNum = 1;

  while (cursor < leads.length) {
    const remaining = leads.length - cursor;
    let currentTargetSize = waveSize;
    if (waveJitter > 0 && remaining > waveSize) {
      const delta = (waveNum % 2 === 0) ? -1 : 0;
      currentTargetSize = Math.max(1, waveSize + delta);
    }
    const slice = leads.slice(cursor, cursor + currentTargetSize);
    cursor += slice.length;

    const waveEpochMs = baseEpochMs + (waveNum - 1) * waveIntervalMs;
    waves.push({
      waveNumber: waveNum,
      label: `Wave ${waveNum} (${slice.length} Emails)`,
      status: "pending",
      scheduledAtEpochMs: waveEpochMs,
      triggersAtCentral: formatEpochInCentral(waveEpochMs),
      totalEmails: slice.length,
      sentCount: 0,
      failedCount: 0,
      leads: slice
    });
    waveNum++;
  }
  return waves;
}

async function handleScheduleManagementRoute(request, env) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const kv = env.SCHEDULED_CAMPAIGNS;

  const corsHeaders = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const jsonResp = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: corsHeaders });

  if (!kv) {
    return jsonResp(
      { success: false, ok: false, error: "KV binding SCHEDULED_CAMPAIGNS is missing on Cloudflare Worker." },
      500
    );
  }

  // 1. Global Hard Stop OR Single-Campaign / Single-Wave Stop
  if (
    (pathname.endsWith("/hard-stop") || pathname.endsWith("/stop") || pathname.endsWith("/cancel")) &&
    request.method === "POST"
  ) {
    const body = await request.json().catch(() => ({}));
    if (body.campaignId && body.waveNumber) {
      const waveKey = `${WAVE_KV_PREFIX}${body.campaignId}:${body.waveNumber}`;
      const w = await kv.get(waveKey, "json");
      if (w) {
        w.status = "stopped";
        await kv.put(waveKey, JSON.stringify(w));
      }
      const metaKey = `${CAMPAIGN_KV_PREFIX}${body.campaignId}`;
      const meta = await kv.get(metaKey, "json");
      if (meta && Array.isArray(meta.waves)) {
        const wm = meta.waves.find((x) => x.waveNumber === Number(body.waveNumber));
        if (wm) wm.status = "stopped";
        await kv.put(metaKey, JSON.stringify(meta));
      }
      return jsonResp({ success: true, ok: true, stoppedWave: body.waveNumber, campaignId: body.campaignId });
    }
    await kv.put(HARD_STOP_KEY, "true");
    return jsonResp({
      success: true,
      ok: true,
      hardStop: true,
      activatedAtCentral: formatEpochInCentral(Date.now())
    });
  }

  // 2. Resume Global Hard Stop or Specific Campaign/Wave
  if (pathname.endsWith("/resume") && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    await kv.put(HARD_STOP_KEY, "false");
    if (body.campaignId) {
      const metaKey = `${CAMPAIGN_KV_PREFIX}${body.campaignId}`;
      const meta = await kv.get(metaKey, "json");
      if (meta) {
        meta.status = "pending";
        meta.lockExpiresAt = 0;
        if (Array.isArray(meta.waves)) {
          for (const wm of meta.waves) {
            if (wm.status === "stopped" || wm.status === "paused_for_review") {
              wm.status = "pending";
              const wKey = `${WAVE_KV_PREFIX}${body.campaignId}:${wm.waveNumber}`;
              const wData = await kv.get(wKey, "json");
              if (wData) {
                wData.status = "pending";
                await kv.put(wKey, JSON.stringify(wData));
              }
            }
          }
        }
        await kv.put(metaKey, JSON.stringify(meta));
      }
    }
    return jsonResp({ success: true, ok: true, hardStop: false, resumedAtCentral: formatEpochInCentral(Date.now()) });
  }

  // 3. GET All Scheduled Campaigns + Full Per-Wave Breakdown
  if (request.method === "GET") {
    const hardStop = (await kv.get(HARD_STOP_KEY)) === "true";
    const list = await kv.list({ prefix: CAMPAIGN_KV_PREFIX });
    const campaigns = [];
    for (const k of list.keys) {
      const c = await kv.get(k.name, "json");
      if (!c) continue;
      campaigns.push({
        id: c.id,
        name: c.name || c.id,
        status: c.status,
        senderEmail: c.template?.senderEmail || PRIMARY_AUTHORIZED_EMAIL,
        rotateSenders: c.rotateSenders,
        triggersAtCentral: c.scheduledAtCentralLabel,
        totalLeads: c.totalLeads || 0,
        sentCount: c.sentCount || 0,
        failedCount: c.failedCount || 0,
        totalWaves: Array.isArray(c.waves) ? c.waves.length : 0,
        waves: c.waves || []
      });
    }
    return jsonResp({
      success: true,
      ok: true,
      nowCentral: formatEpochInCentral(Date.now()),
      hardStop,
      campaigns,
      schedules: campaigns
    });
  }

  // 4. POST /api/email/schedule-wave (Incremental Wave Upload)
  if (pathname.endsWith("/schedule-wave") && request.method === "POST") {
    const body = await request.json();
    const { campaignId, waveNumber, waveTimeCentral, leads = [], isFirstWave, isLastWave } = body;
    if (!campaignId || !waveNumber) {
      return jsonResp({ success: false, ok: false, error: "campaignId and waveNumber are required." }, 400);
    }

    const parsedWaveTime = parseCentralTimeToEpochMs(waveTimeCentral || Date.now());
    const cleanLeads = leads
      .filter((l) => l && typeof l === "object")
      .map(sanitizeLeadForWave)
      .filter((l) => l.email.includes("@"));

    const waveSummary = {
      waveNumber: Number(waveNumber),
      label: body.label || `Wave ${waveNumber} (${cleanLeads.length} Emails)`,
      status: "pending",
      scheduledAtEpochMs: parsedWaveTime.epochMs,
      triggersAtCentral: parsedWaveTime.centralLabel,
      totalEmails: cleanLeads.length,
      sentCount: 0,
      failedCount: 0
    };

    await kv.put(
      `${WAVE_KV_PREFIX}${campaignId}:${waveNumber}`,
      JSON.stringify({ ...waveSummary, leads: cleanLeads })
    );

    const metaKey = `${CAMPAIGN_KV_PREFIX}${campaignId}`;
    let meta = (await kv.get(metaKey, "json")) || null;

    if (!meta || isFirstWave) {
      const template = { ...(body.template || {}) };
      if (body.senderEmail && !template.senderEmail) template.senderEmail = body.senderEmail;
      if (template.banner1Url?.startsWith("data:")) {
        template.banner1Url = (await compressImage(template.banner1Url)).url;
      }
      if (template.banner2Url?.startsWith("data:")) {
        template.banner2Url = (await compressImage(template.banner2Url)).url;
      }

      meta = {
        id: campaignId,
        name: body.name || body.campaignName || campaignId,
        status: isLastWave ? "pending" : "uploading_waves",
        template,
        rotateSenders: Boolean(body.rotateSenders ?? true),
        pacingDelayMs: Math.max(300, Number(body.pacingDelayMs) || 2000),
        attachments: body.attachments || [],
        scheduledAtEpochMs: parsedWaveTime.epochMs,
        scheduledAtCentralLabel: parsedWaveTime.centralLabel,
        totalLeads: cleanLeads.length,
        sentCount: 0,
        failedCount: 0,
        lockExpiresAt: 0,
        waves: [waveSummary],
        createdAtUtc: new Date().toISOString(),
        updatedAtUtc: new Date().toISOString()
      };
    } else {
      const existingIdx = meta.waves.findIndex((w) => w.waveNumber === Number(waveNumber));
      if (existingIdx >= 0) {
        meta.waves[existingIdx] = waveSummary;
      } else {
        meta.waves.push(waveSummary);
        meta.waves.sort((a, b) => a.waveNumber - b.waveNumber);
      }
      meta.totalLeads = meta.waves.reduce((sum, w) => sum + w.totalEmails, 0);
      if (isLastWave) meta.status = "pending";
      meta.updatedAtUtc = new Date().toISOString();
    }

    await kv.put(metaKey, JSON.stringify(meta));

    return jsonResp({
      success: true,
      ok: true,
      campaignId,
      wave: waveSummary,
      readyToTrigger: Boolean(isLastWave)
    });
  }

  // 5. POST /api/email/schedule (Full Campaign POST -> Automatically Splits & Saves Discrete Waves)
  if (request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch (err) {
      return jsonResp({ success: false, ok: false, error: `Invalid JSON: ${err?.message || err}` }, 400);
    }

    const rawStart =
      body.scheduledAtCentral ??
      body.scheduledAt ??
      body.scheduledTime ??
      body.startTime ??
      body.sendAt ??
      Date.now();
    const parsedStart = parseCentralTimeToEpochMs(rawStart);
    const id = body.id || body.campaignId || `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    let builtWaves = [];

    const incomingWaveList = Array.isArray(body.waves)
      ? body.waves
      : Array.isArray(body.bundles)
        ? body.bundles
        : null;

    if (incomingWaveList && incomingWaveList.length > 0) {
      const seenGlobal = new Set();
      for (let idx = 0; idx < incomingWaveList.length; idx++) {
        const w = incomingWaveList[idx];
        const wNum = Number(w.waveNumber || idx + 1);
        const wTimeRaw =
          w.scheduledAtCentral ||
          w.scheduledAt ||
          w.sendAt ||
          parsedStart.epochMs + idx * (Number(body.waveIntervalMinutes || 15) * 60000);
        const wTime = parseCentralTimeToEpochMs(wTimeRaw);

        const rawWaveLeads = w.leads || w.recipients || [];
        const cleanWaveLeads = [];
        for (const l of rawWaveLeads) {
          if (!l || typeof l !== "object") continue;
          const clean = sanitizeLeadForWave(l);
          if (!clean.email.includes("@") || seenGlobal.has(clean.email)) continue;
          seenGlobal.add(clean.email);
          cleanWaveLeads.push(clean);
        }

        if (cleanWaveLeads.length === 0) continue;

        builtWaves.push({
          waveNumber: wNum,
          label: w.label || `Wave ${wNum} (${cleanWaveLeads.length} Emails)`,
          status: "pending",
          scheduledAtEpochMs: wTime.epochMs,
          triggersAtCentral: wTime.centralLabel,
          totalEmails: cleanWaveLeads.length,
          sentCount: 0,
          failedCount: 0,
          leads: cleanWaveLeads
        });
      }
    } else {
      const rawLeads = Array.isArray(body.leads)
        ? body.leads
        : Array.isArray(body.recipients)
          ? body.recipients
          : body.recipientEmail
            ? [{ email: body.recipientEmail, ...(body.leadSample || {}) }]
            : [];

      const seenGlobal = new Set();
      const cleanAll = [];
      for (const l of rawLeads) {
        if (!l || typeof l !== "object") continue;
        const clean = sanitizeLeadForWave(l);
        if (!clean.email.includes("@") || seenGlobal.has(clean.email)) continue;
        seenGlobal.add(clean.email);
        cleanAll.push(clean);
      }

      builtWaves = buildWavesFromRestrictions(cleanAll, parsedStart.epochMs, {
        waveSize: body.waveSize || body.emailsPerWave || body.batchSizePerTick || 14,
        waveSizeJitter: body.waveSizeJitter ?? 1,
        waveIntervalMinutes: body.waveIntervalMinutes || body.intervalMinutes || 15
      });
    }

    if (builtWaves.length === 0) {
      return jsonResp({ success: false, ok: false, error: "No valid recipient emails found for waves." }, 400);
    }

    const template = { ...(body.template || {}) };
    if (body.senderEmail && !template.senderEmail) template.senderEmail = body.senderEmail;
    if (template.banner1Url?.startsWith("data:")) {
      template.banner1Url = (await compressImage(template.banner1Url)).url;
    }
    if (template.banner2Url?.startsWith("data:")) {
      template.banner2Url = (await compressImage(template.banner2Url)).url;
    }

    const waveSummaries = [];
    let totalLeadsCount = 0;
    for (const w of builtWaves) {
      const { leads: waveLeads, ...summary } = w;
      totalLeadsCount += waveLeads.length;
      waveSummaries.push(summary);
      await kv.put(`${WAVE_KV_PREFIX}${id}:${w.waveNumber}`, JSON.stringify(w));
    }

    const campaignMeta = {
      id,
      name: body.name || body.label || body.campaignName || id,
      status: "pending",
      template,
      rotateSenders: Boolean(body.rotateSenders ?? true),
      pacingDelayMs: Math.max(300, Number(body.pacingDelayMs) || 2000),
      pauseAfterFirstWave: Boolean(body.pauseAfterFirstWave || body.pauseAfterFirstBatch),
      attachments: body.attachments || [],
      scheduledAtEpochMs: waveSummaries[0].scheduledAtEpochMs,
      scheduledAtCentralLabel: waveSummaries[0].triggersAtCentral,
      totalLeads: totalLeadsCount,
      totalWaves: waveSummaries.length,
      sentCount: 0,
      failedCount: 0,
      lockExpiresAt: 0,
      waves: waveSummaries,
      createdAtUtc: new Date().toISOString(),
      updatedAtUtc: new Date().toISOString()
    };

    await kv.put(`${CAMPAIGN_KV_PREFIX}${id}`, JSON.stringify(campaignMeta));

    return jsonResp({
      success: true,
      ok: true,
      id,
      campaignId: id,
      totalLeads: totalLeadsCount,
      totalWaves: waveSummaries.length,
      triggersAtCentral: waveSummaries[0].triggersAtCentral,
      waves: waveSummaries
    });
  }

  return jsonResp({ success: false, ok: false, error: `Unsupported method ${request.method}` }, 405);
}

async function runScheduledCentralTimeCron(env) {
  const kv = env.SCHEDULED_CAMPAIGNS;
  if (!kv) return;

  const now = Date.now();
  if ((await kv.get(HARD_STOP_KEY)) === "true") return;

  const list = await kv.list({ prefix: CAMPAIGN_KV_PREFIX });
  if (!list.keys || list.keys.length === 0) return;

  const senderAccounts = buildSenderAccounts(env);

  for (const keyInfo of list.keys) {
    if ((await kv.get(HARD_STOP_KEY)) === "true") return;

    const campaign = await kv.get(keyInfo.name, "json");
    if (!campaign) continue;

    if (
      campaign.status === "completed" ||
      campaign.status === "stopped" ||
      campaign.status === "paused_for_review" ||
      campaign.status === "uploading_waves"
    ) {
      continue;
    }

    if (campaign.status === "processing" && campaign.lockExpiresAt && now < campaign.lockExpiresAt) {
      continue;
    }

    const dueWaveSummary = (campaign.waves || []).find(
      (w) => (w.status === "pending" || w.status === "processing") && now >= w.scheduledAtEpochMs
    );

    if (!dueWaveSummary) continue;

    campaign.status = "processing";
    dueWaveSummary.status = "processing";
    campaign.lockExpiresAt = Date.now() + 90000;
    campaign.updatedAtUtc = new Date().toISOString();
    await kv.put(keyInfo.name, JSON.stringify(campaign));

    const waveKey = `${WAVE_KV_PREFIX}${campaign.id}:${dueWaveSummary.waveNumber}`;
    const waveRecord = await kv.get(waveKey, "json");
    if (!waveRecord || !Array.isArray(waveRecord.leads)) {
      dueWaveSummary.status = "completed";
      campaign.status = "pending";
      campaign.lockExpiresAt = 0;
      await kv.put(keyInfo.name, JSON.stringify(campaign));
      continue;
    }

    console.log(
      `[WAVE TRIGGERED] campaign=${campaign.id} "${dueWaveSummary.label}" scheduled="${dueWaveSummary.triggersAtCentral}" now="${formatEpochInCentral(Date.now())}"`
    );

    let sentThisTick = 0;
    const MAX_SENDS_PER_CRON_TICK = 20;

    for (let i = 0; i < waveRecord.leads.length; i++) {
      const lead = waveRecord.leads[i];
      if (lead._status && lead._status !== "pending") continue;

      if (sentThisTick >= MAX_SENDS_PER_CRON_TICK) break;

      if ((await kv.get(HARD_STOP_KEY)) === "true") {
        waveRecord.status = "stopped";
        dueWaveSummary.status = "stopped";
        campaign.status = "stopped";
        campaign.lockExpiresAt = 0;
        await kv.put(waveKey, JSON.stringify(waveRecord));
        await kv.put(keyInfo.name, JSON.stringify(campaign));
        console.warn(`[HARD STOP] Stopped "${dueWaveSummary.label}" at email #${i + 1}`);
        return;
      }

      const res = await dispatchSingleLeadWithExistingRouting(
        lead,
        campaign.template,
        campaign.rotateSenders,
        campaign.attachments,
        senderAccounts,
        env
      );

      if (res.ok) {
        lead._status = "sent";
        lead._sentAtUtc = new Date().toISOString();
        lead._senderUsed = res.senderUsed;
        waveRecord.sentCount = (waveRecord.sentCount || 0) + 1;
        dueWaveSummary.sentCount = waveRecord.sentCount;
        campaign.sentCount = (campaign.sentCount || 0) + 1;
      } else {
        lead._status = "failed";
        lead._error = res.error;
        waveRecord.failedCount = (waveRecord.failedCount || 0) + 1;
        dueWaveSummary.failedCount = waveRecord.failedCount;
        campaign.failedCount = (campaign.failedCount || 0) + 1;
      }

      sentThisTick++;
      campaign.lockExpiresAt = Date.now() + 90000;
      campaign.updatedAtUtc = new Date().toISOString();

      await kv.put(waveKey, JSON.stringify(waveRecord));
      await kv.put(keyInfo.name, JSON.stringify(campaign));

      if (i < waveRecord.leads.length - 1 && campaign.pacingDelayMs > 0) {
        const jitteredDelay = Math.floor(campaign.pacingDelayMs + (Math.random() * 1000 - 300));
        await new Promise((resolve) => setTimeout(resolve, Math.max(300, jitteredDelay)));
      }
    }

    const wavePendingLeft = waveRecord.leads.filter((l) => !l._status || l._status === "pending").length;
    if (wavePendingLeft === 0) {
      waveRecord.status = "completed";
      dueWaveSummary.status = "completed";
      console.log(`[WAVE COMPLETED] "${dueWaveSummary.label}" (${dueWaveSummary.sentCount}/${dueWaveSummary.totalEmails} sent)`);
    } else {
      waveRecord.status = "pending";
      dueWaveSummary.status = "pending";
    }
    await kv.put(waveKey, JSON.stringify(waveRecord));

    const anyWavesRemaining = (campaign.waves || []).some((w) => w.status === "pending" || w.status === "processing");
    if (!anyWavesRemaining) {
      campaign.status = "completed";
    } else if (campaign.pauseAfterFirstWave && dueWaveSummary.waveNumber === 1 && wavePendingLeft === 0) {
      campaign.status = "paused_for_review";
    } else {
      campaign.status = "pending";
    }

    campaign.lockExpiresAt = 0;
    campaign.updatedAtUtc = new Date().toISOString();
    await kv.put(keyInfo.name, JSON.stringify(campaign));
  }
}

function isScheduleRoute(pathname) {
  return (
    pathname.startsWith("/api/email/schedule") ||
    pathname.startsWith("/api/email/hard-stop") ||
    pathname.startsWith("/api/email/resume") ||
    pathname.startsWith("/api/schedule") ||
    pathname.startsWith("/api/campaigns/schedule")
  );
}

// ============================================================================
// Cloudflare Worker entry point
// ============================================================================

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    // Intercept bc.jhnfinance.net and www.jhnfinance.net email API routes BEFORE proxying to Vercel.
    const emailHosts = ['bc.jhnfinance.net', 'www.jhnfinance.net', 'jhn-finance-router.jacobhollingsworthnetwork.workers.dev'];
    if (request.method === 'POST' && emailHosts.includes(url.hostname) && isEmailRoute(url.pathname)) {
      return handleEmailRoute(request, env)
    }

    // Intercept schedule routes (POST/GET/OPTIONS) for scheduled campaign management.
    const scheduleHosts = [
      "bc.jhnfinance.net",
      "bb.jhnfinance.net",
      "www.jhnfinance.net",
      "jhnfinance.net",
      "jhn-finance-router.jacobhollingsworthnetwork.workers.dev"
    ];
    if (scheduleHosts.includes(url.hostname) && isScheduleRoute(url.pathname)) {
      return handleScheduleManagementRoute(request, env);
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

  async scheduled(event, env) {
    try {
      await runScheduledCentralTimeCron(env);
    } catch (e) {
      console.error(`Scheduled cron failed: ${e?.message || e}`);
    }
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

  try {
    return await fetch(target.toString(), init)
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: `Bad gateway: upstream ${vercelHost} unreachable`,
        detail: String(err?.message || err),
        target: target.toString(),
        code: 'UPSTREAM_UNREACHABLE'
      }),
      { status: 502, headers: { 'Content-Type': 'application/json' } }
    )
  }
}
