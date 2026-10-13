/** Characters that look like GSM text but are not in it, with the plain version to send. A naira sign alone would turn a 160-character message into 70-character segments. */
const PLAIN: Record<string, string> = { '₦': 'N', '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', ' ': ' ' };
const GSM7 = new Set(`@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà`.split(''));
const GSM7_EXT = new Set('^{}\\[~]|€'.split(''));

export function toSmsText(text: string): string {
  return text.replace(/[₦‘’“”–—… ]/g, (c) => PLAIN[c]).replace(/\s+\n/g, '\n').trim();
}

/** How many characters and message parts a text will cost. */
export function smsSegments(text: string): { encoding: 'GSM-7' | 'UCS-2'; length: number; segments: number } {
  const chars = [...text];
  const gsm = chars.every((c) => GSM7.has(c) || GSM7_EXT.has(c));
  if (gsm) {
    const length = chars.reduce((n, c) => n + (GSM7_EXT.has(c) ? 2 : 1), 0);
    return { encoding: 'GSM-7', length, segments: length === 0 ? 0 : length <= 160 ? 1 : Math.ceil(length / 153) };
  }
  const length = text.length;           // UCS-2 counts UTF-16 units
  return { encoding: 'UCS-2', length, segments: length === 0 ? 0 : length <= 70 ? 1 : Math.ceil(length / 67) };
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** A plain, branded email: the company name on top, the message as paragraphs, an optional button. Text and HTML versions of the same words. */
export function renderEmail(o: { company: string; title: string; body: string; button?: { label: string; url: string } }): { text: string; html: string } {
  const paras = o.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const safeUrl = o.button && /^https?:\/\//i.test(o.button.url) ? o.button.url : null;
  const text = [o.title, '', ...paras, ...(safeUrl ? ['', `${o.button!.label}: ${safeUrl}`] : []), '', `-- ${o.company}`].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f5f6f8;font-family:Arial,Helvetica,sans-serif;color:#1c2330"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px"><tr><td style="padding:20px 28px;border-bottom:1px solid #e6e8ec;font-weight:bold;font-size:15px">${escapeHtml(o.company)}</td></tr>
<tr><td style="padding:24px 28px"><h1 style="margin:0 0 16px;font-size:18px">${escapeHtml(o.title)}</h1>${paras.map((p) => `<p style="margin:0 0 14px;line-height:1.5;font-size:14px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')}
${safeUrl ? `<p style="margin:20px 0 0"><a href="${escapeHtml(safeUrl)}" style="background:#1f5eff;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px;display:inline-block">${escapeHtml(o.button!.label)}</a></p>` : ''}</td></tr>
<tr><td style="padding:14px 28px;border-top:1px solid #e6e8ec;font-size:12px;color:#6b7280">Sent by ${escapeHtml(o.company)} through Tri-OP.</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}
