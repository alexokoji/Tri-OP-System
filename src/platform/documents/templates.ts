/** Default letter templates, merge fields and HTML hygiene for PLT-03. Templates are HTML with {{merge.fields}}. */

export interface TemplateDef { type: string; name: string; body: string }

const SIGN = '<p>Yours faithfully,<br>{{company.name}}</p>';

export const DEFAULT_TEMPLATES: TemplateDef[] = [
  { type: 'offer', name: 'Offer letter', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>We are pleased to offer you plot {{plotsText}} at {{estate.name}} for {{sale.totalF}}, payable as agreed in your payment plan ({{sale.plan}}). A deposit of {{sale.depositF}} secures the offer.</p><p>Your sales officer is {{officer}}.</p>' + SIGN },
  { type: 'allocation', name: 'Allocation letter', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>This is to confirm that plot {{plotsText}} at {{estate.name}} has been allocated to you under sale {{sale.no}}.</p><p>Contract value {{sale.totalF}} · paid to date {{sale.paidF}} · balance {{balanceF}}.</p>' + SIGN },
  { type: 'ack', name: 'Payment acknowledgement', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>We acknowledge your payment of {{payment.amountF}} towards sale {{sale.no}} ({{estate.name}}, plot {{plotsText}}). Balance outstanding: {{balanceF}}.</p><p>This acknowledgement is not a receipt. Payments count only once confirmed by our Finance team.</p><p>{{company.name}}</p>' },
  { type: 'receipt', name: 'Payment receipt', body:
    '<p>{{date}}</p><p>Received from <b>{{client.name}}</b> the sum of <b>{{payment.amountF}}</b> on {{payment.dateF}} towards sale {{sale.no}} ({{estate.name}}, plot {{plotsText}}).</p><p>Contract value {{sale.totalF}} · paid to date {{sale.paidF}} · balance {{balanceF}}.</p><p>Receipt no. {{payment.receiptNo}}</p>' },
  { type: 'revocation', name: 'Revocation notice', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>Sale {{sale.no}} for plot {{plotsText}} at {{estate.name}} has been revoked. A refund of {{refund}} will be processed.</p>' + SIGN },
  { type: 'transfer', name: 'Plot transfer letter', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>This is to confirm that sale {{sale.no}} for plot {{plotsText}} at {{estate.name}} has been transferred to {{newClient.name}} with effect from {{date}}.</p>' + SIGN },
  { type: 'restructure', name: 'Payment plan restructure letter', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>Your payment plan for sale {{sale.no}} (plot {{plotsText}}, {{estate.name}}) has been restructured to {{newPlan}}. Balance outstanding: {{balanceF}}.</p>' + SIGN },
  { type: 'title_ready', name: 'Title document ready notice', body:
    '<p>{{date}}</p><p>Dear {{client.name}},</p><p>The title documents for plot {{plotsText}} at {{estate.name}} (sale {{sale.no}}) are ready. Please contact {{officer}} to arrange collection.</p>' + SIGN },
];

export const DOC_TYPE_LABELS: Record<string, string> = Object.fromEntries([...DEFAULT_TEMPLATES.map((t) => [t.type, t.name]), ['custom', 'Letter']]);

/** The merge fields offered in the template editor. */
export const MERGE_FIELDS: { field: string; about: string }[] = [
  { field: 'date', about: 'Date of issue' }, { field: 'company.name', about: 'Company name' }, { field: 'company.address', about: 'Company address' },
  { field: 'client.name', about: 'Client name' }, { field: 'client.phone', about: 'Client phone' }, { field: 'client.email', about: 'Client email' },
  { field: 'sale.no', about: 'Sale number' }, { field: 'sale.totalF', about: 'Contract value' }, { field: 'sale.paidF', about: 'Paid to date' }, { field: 'sale.depositF', about: 'Deposit' },
  { field: 'sale.dateF', about: 'Sale date' }, { field: 'sale.plan', about: 'Payment plan' }, { field: 'balanceF', about: 'Balance outstanding' },
  { field: 'estate.name', about: 'Estate' }, { field: 'plotsText', about: 'Plot number and size' }, { field: 'plot.number', about: 'Plot number' }, { field: 'plot.sizeSqm', about: 'Plot size (sqm)' },
  { field: 'officer', about: 'Sales officer' }, { field: 'payment.amountF', about: 'Payment amount' }, { field: 'payment.dateF', about: 'Payment date' }, { field: 'payment.receiptNo', about: 'Receipt number' },
  { field: 'refund', about: 'Refund amount' }, { field: 'newClient.name', about: 'New owner (transfers)' }, { field: 'newPlan', about: 'New payment plan (restructures)' },
];

export const SAMPLE_CONTEXT = {
  date: '21 Oct 2026', company: { name: 'Triconna Real Estate', address: '12 Admiralty Way, Lekki, Lagos' },
  client: { name: 'Adaeze Okafor', phone: '+2348031112233', email: 'adaeze@example.com' },
  sale: { no: 'SAL-2027-00001', totalF: '₦4,500,000', paidF: '₦1,500,000', depositF: '₦500,000', dateF: '15 Sep 2026', plan: '6 months' },
  balanceF: '₦3,000,000', estate: { name: 'Achievers Estate' }, plotsText: 'A12 (500 sqm)', plot: { number: 'A12', sizeSqm: '500' }, officer: 'Sade Sales Executive',
  payment: { amountF: '₦500,000', dateF: '20 Oct 2026', receiptNo: 'RCT-0001' }, refund: '₦0', newClient: { name: 'Bola Adeyemi' }, newPlan: '12 months',
};

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Replaces {{a.b}} with the (escaped) value; unknown fields become empty. */
export function fillTemplate(body: string, ctx: Record<string, any>): string {
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, path: string) => {
    const v = path.split('.').reduce((o: any, k: string) => (o == null ? o : o[k]), ctx);
    return v == null || typeof v === 'object' ? '' : esc(v);
  });
}

const ALLOWED = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'hr', 'small', 'sub', 'sup']);

/** Keeps a small set of formatting tags and drops everything else (scripts, styles, attributes, handlers), so stored letters are safe to show. */
export function sanitizeHtml(html: string): string {
  let s = String(html ?? '');
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|embed|svg|math|form|link|meta)\b[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (m, tag: string, attrs: string) => {
    const t = tag.toLowerCase();
    if (!ALLOWED.has(t)) return '';
    const close = m.startsWith('</');
    if (close) return `</${t}>`;
    const keep = (t === 'td' || t === 'th') ? [...attrs.matchAll(/\b(colspan|rowspan)\s*=\s*["']?(\d{1,2})["']?/gi)].map((x) => ` ${x[1].toLowerCase()}="${x[2]}"`).join('') : '';
    return `<${t}${keep}>`;
  });
  return s.replace(/<(script|style)\b/gi, '&lt;$1');
}

export function textOf(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-4]|li|tr)>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}

export function decodeEntities(s: string): string {
  return s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
