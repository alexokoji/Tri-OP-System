export interface Detected { type: string; ext: string }

const OFFICE: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const OLE: Record<string, string> = { doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' };

/** Makes a client-supplied file name safe to store and to put in a header: no folders, no control characters, bounded length. */
export function safeName(raw: string): string {
  const base = (raw || 'file').split(/[\\/]/).pop()!.normalize('NFC').replace(/[\u0000-\u001f\u007f"<>|:*?\\]/g, '_').replace(/^\.+/, '').trim();
  const name = base || 'file';
  if (name.length <= 150) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.length - dot <= 10 ? name.slice(0, 150 - (name.length - dot)) + name.slice(dot) : name.slice(0, 150);
}

const extOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

/**
 * Works out what a file really is from its first bytes, and only accepts a short list of document, image and data types whose
 * extension agrees. Anything that could run or be rendered by a browser (programs, scripts, HTML, SVG) is refused.
 * Returns null for a file that is not accepted.
 */
export function detect(buf: Buffer, fileName: string): Detected | null {
  const ext = extOf(fileName);
  const starts = (...b: number[]) => b.every((v, i) => buf[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return ext === 'pdf' ? { type: 'application/pdf', ext } : null;
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return ext === 'png' ? { type: 'image/png', ext } : null;
  if (starts(0xff, 0xd8, 0xff)) return ['jpg', 'jpeg'].includes(ext) ? { type: 'image/jpeg', ext } : null;
  if (starts(0x47, 0x49, 0x46, 0x38)) return ext === 'gif' ? { type: 'image/gif', ext } : null;
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return ext === 'webp' ? { type: 'image/webp', ext } : null;
  if (starts(0x50, 0x4b, 0x03, 0x04)) {
    if (OFFICE[ext]) return { type: OFFICE[ext], ext };
    return ext === 'zip' ? { type: 'application/zip', ext } : null;
  }
  if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return OLE[ext] ? { type: OLE[ext], ext } : null;
  if (['txt', 'csv'].includes(ext)) {
    const head = buf.subarray(0, 8192);
    if (head.includes(0)) return null;
    try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, Math.min(buf.length, 1 << 20))); } catch { return null; }
    return { type: ext === 'csv' ? 'text/csv' : 'text/plain', ext };
  }
  return null;
}

/** Types a browser can show in place without being able to run anything. */
export const INLINE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export const FILE_REF = /^file:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const fileIdOf = (ref: unknown): string | null => (typeof ref === 'string' ? FILE_REF.exec(ref)?.[1]?.toLowerCase() ?? null : null);
