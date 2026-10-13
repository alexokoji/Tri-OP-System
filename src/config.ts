// Runtime configuration, read lazily so tests can override env vars.
export const cfg = {
  get demoMode() { return process.env.DEMO_MODE === 'true'; },
  get databaseUrl() { return process.env.DATABASE_URL || ''; },
  get jwtSecret() { return process.env.JWT_SECRET || 'dev-only-secret-change-me-please-0123456789'; },
  get accessTtlSeconds() { return Number(process.env.ACCESS_TTL_SECONDS || 900); },
  get refreshTtlDays() { return Number(process.env.REFRESH_TTL_DAYS || 14); },
  get mfaEnforce() { return process.env.MFA_ENFORCE !== 'false'; },
  get tripayWebhookSecret() { return process.env.TRIPAY_WEBHOOK_SECRET || 'dev-tripay-webhook-secret'; },
  get tripayBaseUrl() { return process.env.TRIPAY_BASE_URL || ''; },
  get tripayApiKey() { return process.env.TRIPAY_API_KEY || ''; },
  /** Key for application-level encryption of salary, ID and bank data. Set DATA_ENCRYPTION_KEY in production. */
  get dataKey() { return process.env.DATA_ENCRYPTION_KEY || process.env.JWT_SECRET || 'dev-only-data-key-change-me-please-0123456789'; },
  get inboundEmailSecret() { return process.env.INBOUND_EMAIL_SECRET || 'dev-inbound-email-secret'; },
  get port() { return Number(process.env.PORT || 3000); },
};
