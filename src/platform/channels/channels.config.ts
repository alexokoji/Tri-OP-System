import { cfg } from '../../config';

/**
 * Settings for the channels area (WhatsApp, Google Drive, Google Meet), read from the environment when used so tests can change them.
 * Kept here, next to the code that uses them, rather than in the shared src/config.ts. Secrets live only in the server's environment.
 */
export const ccfg = {
  /** 'meta' (WhatsApp Cloud API), 'twilio' (Twilio WhatsApp), 'memory' (kept in the process: demo and tests) or 'log'. Demo mode defaults to memory. */
  get whatsappDriver(): string { return process.env.WHATSAPP_DRIVER || (cfg.demoMode ? 'memory' : 'log'); },
  get meta() {
    return {
      token: process.env.WHATSAPP_META_TOKEN || '',
      phoneNumberId: process.env.WHATSAPP_META_PHONE_NUMBER_ID || '',
      wabaId: process.env.WHATSAPP_META_WABA_ID || '',
      appSecret: process.env.WHATSAPP_META_APP_SECRET || '',
      verifyToken: process.env.WHATSAPP_META_VERIFY_TOKEN || '',
      graphUrl: process.env.WHATSAPP_META_GRAPH_URL || 'https://graph.facebook.com/v21.0',
    };
  },
  /** Twilio uses the account sid and token of the SMS driver unless WHATSAPP_TWILIO_* say otherwise. */
  get twilio() {
    const t = cfg.twilio;
    return {
      accountSid: process.env.WHATSAPP_TWILIO_ACCOUNT_SID || t.accountSid,
      authToken: process.env.WHATSAPP_TWILIO_AUTH_TOKEN || t.authToken,
      from: process.env.WHATSAPP_TWILIO_FROM || '',
      baseUrl: process.env.WHATSAPP_TWILIO_BASE_URL || t.baseUrl,
      contentUrl: process.env.WHATSAPP_TWILIO_CONTENT_URL || 'https://content.twilio.com',
    };
  },
  /** The server's public address, for the webhook addresses shown to the administrator and for Twilio's signature check. */
  get publicUrl(): string { return (process.env.PUBLIC_BASE_URL || process.env.WHATSAPP_WEBHOOK_BASE_URL || '').replace(/\/$/, ''); },

  /** Zoho Meeting: calls in chat. An OAuth client with a refresh token (scope ZohoMeeting.meeting.CREATE and ZohoMeeting.meeting.DELETE) lets the server make the meeting. */
  get zoho() {
    const dc = (process.env.ZOHO_DC || 'com').replace(/^\./, '');
    return {
      clientId: process.env.ZOHO_CLIENT_ID || '',
      clientSecret: process.env.ZOHO_CLIENT_SECRET || '',
      refreshToken: process.env.ZOHO_REFRESH_TOKEN || '',
      zsoid: process.env.ZOHO_MEETING_ZSOID || '',
      presenter: process.env.ZOHO_MEETING_PRESENTER || '',
      timezone: process.env.ZOHO_MEETING_TIMEZONE || 'Africa/Lagos',
      accountsUrl: (process.env.ZOHO_ACCOUNTS_URL || `https://accounts.zoho.${dc}`).replace(/\/$/, ''),
      apiUrl: (process.env.ZOHO_MEETING_API_URL || `https://meeting.zoho.${dc}`).replace(/\/$/, ''),
      startUrl: process.env.ZOHO_MEETING_START_URL || `https://meeting.zoho.${dc}/`,
    };
  },

  /** Google: a service account for Drive checks and (with a delegated user) Calendar events that carry a Meet link. */
  get google() {
    return {
      credentials: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
      credentialsFile: process.env.GOOGLE_SERVICE_ACCOUNT_FILE || '',
      delegatedUser: process.env.GOOGLE_DELEGATED_USER || '',
      calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
      tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      driveUrl: (process.env.GOOGLE_DRIVE_API_URL || 'https://www.googleapis.com/drive/v3').replace(/\/$/, ''),
      calendarUrl: (process.env.GOOGLE_CALENDAR_API_URL || 'https://www.googleapis.com/calendar/v3').replace(/\/$/, ''),
    };
  },
};
