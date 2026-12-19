/** The Tri-Pay connection as entered in the Admin console (loaded at start-up and whenever it is saved). Empty fields fall back to the server's own settings. */
export const runtimeTriPay: { baseUrl?: string; referralUrl?: string; checkoutUrl?: string; apiKey?: string; webhookSecret?: string } = {};

// Runtime configuration, read lazily so tests can override env vars.
export const cfg = {
  /** Lets webhooks call http:// and private addresses (development and tests only). */
  get webhooksAllowPrivate() { return process.env.WEBHOOKS_ALLOW_PRIVATE === 'true'; },
  get demoMode() { return process.env.DEMO_MODE === 'true'; },
  /** Keeps the demo data but stops the sign-in screen from listing the demo accounts (for a client preview). */
  get hideDemoAccounts() { return process.env.HIDE_DEMO_ACCOUNTS === 'true'; },
  get databaseUrl() { return process.env.DATABASE_URL || ''; },
  get jwtSecret() { return process.env.JWT_SECRET || 'dev-only-secret-change-me-please-0123456789'; },
  get accessTtlSeconds() { return Number(process.env.ACCESS_TTL_SECONDS || 900); },
  get refreshTtlDays() { return Number(process.env.REFRESH_TTL_DAYS || 14); },
  get mfaEnforce() { return process.env.MFA_ENFORCE !== 'false'; },
  // The Tri-Pay connection: what was entered in the Admin console (kept in runtimeTriPay) wins over the server's own settings
  get tripayWebhookSecret() { return runtimeTriPay.webhookSecret || process.env.TRIPAY_WEBHOOK_SECRET || 'dev-tripay-webhook-secret'; },
  get tripayBaseUrl() { return runtimeTriPay.baseUrl ?? (process.env.TRIPAY_BASE_URL || ''); },
  get tripayApiKey() { return runtimeTriPay.apiKey || process.env.TRIPAY_API_KEY || ''; },
  /** Tri-Pay's referral check: GET <url>?realtor-ref-code=<code> answering { "is-valid": true|false }. Empty means Tri-OP checks its own copy of the realtor list. */
  get tripayReferralUrl() { return runtimeTriPay.referralUrl ?? (process.env.TRIPAY_REFERRAL_URL || ''); },
  /** Tri-Pay's checkout page. "Continue to Payment" sends the customer to <url>?id=<subscription id>. */
  get tripayCheckoutUrl() { return runtimeTriPay.checkoutUrl ?? (process.env.TRIPAY_CHECKOUT_URL || ''); },
  /** Key for application-level encryption of salary, ID and bank data. Set DATA_ENCRYPTION_KEY in production. */
  get dataKey() { return process.env.DATA_ENCRYPTION_KEY || process.env.JWT_SECRET || 'dev-only-data-key-change-me-please-0123456789'; },
  get inboundEmailSecret() { return process.env.INBOUND_EMAIL_SECRET || 'dev-inbound-email-secret'; },
  // File storage: local (a folder), s3 (any S3-compatible service) or memory (tests)
  get storageDriver() { return process.env.STORAGE_DRIVER || 'local'; },
  get storageLocalDir() { return process.env.STORAGE_LOCAL_DIR || './data/files'; },
  get s3() { return { endpoint: process.env.S3_ENDPOINT || '', bucket: process.env.S3_BUCKET || '', region: process.env.S3_REGION || 'us-east-1', accessKey: process.env.S3_ACCESS_KEY || '', secretKey: process.env.S3_SECRET_KEY || '', pathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || !!process.env.S3_ENDPOINT, sse: process.env.S3_SSE === 'true' }; },
  get maxUploadBytes() { return Math.round(Number(process.env.MAX_UPLOAD_MB || 15) * 1024 * 1024); },
  // Email and SMS: each is a driver name plus its credentials. 'log' writes to the server log, 'memory' keeps messages in the process (tests).
  get emailDriver() { return process.env.EMAIL_DRIVER || 'log'; },
  get emailFrom() { return process.env.EMAIL_FROM || 'Tri-OP <no-reply@triconna.example>'; },
  get smtp() { return { host: process.env.SMTP_HOST || '', port: Number(process.env.SMTP_PORT || 587), user: process.env.SMTP_USER || '', pass: process.env.SMTP_PASS || '', secure: process.env.SMTP_SECURE === 'true' }; },
  get sendgrid() { return { apiKey: process.env.SENDGRID_API_KEY || '', baseUrl: process.env.SENDGRID_BASE_URL || 'https://api.sendgrid.com' }; },
  get smsDriver() { return process.env.SMS_DRIVER || 'log'; },
  get smsSenderId() { return process.env.SMS_SENDER_ID || 'Triconna'; },
  get termii() { return { apiKey: process.env.TERMII_API_KEY || '', baseUrl: process.env.TERMII_BASE_URL || 'https://api.ng.termii.com', channel: process.env.TERMII_CHANNEL || 'generic' }; },
  get africasTalking() { return { username: process.env.AT_USERNAME || '', apiKey: process.env.AT_API_KEY || '', baseUrl: process.env.AT_BASE_URL || (process.env.AT_USERNAME === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com') }; },
  get twilio() { return { accountSid: process.env.TWILIO_ACCOUNT_SID || '', authToken: process.env.TWILIO_AUTH_TOKEN || '', from: process.env.TWILIO_FROM || '', baseUrl: process.env.TWILIO_BASE_URL || 'https://api.twilio.com' }; },
  /** Shared secret that delivery-status callbacks from the email and SMS providers must present (?token=...). */
  get messagingWebhookSecret() { return process.env.MESSAGING_WEBHOOK_SECRET || 'dev-messaging-webhook-secret'; },
  get port() { return Number(process.env.PORT || 3000); },
};
