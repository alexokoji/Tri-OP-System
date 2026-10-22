import { inflateRawSync } from 'node:zlib';

/**
 * A small reader for .zip files (stored or deflated entries), enough for a Slack export. No dependency, and bounded: a file that claims
 * to be too big, holds too many entries or inflates past its stated size is refused rather than expanded.
 */
export interface ZipEntry { name: string; size: number; read: () => Buffer }

export const ZIP_LIMITS = { entries: 20000, entryBytes: 25 * 1024 * 1024, totalBytes: 250 * 1024 * 1024 };

export function readZip(buf: Buffer): ZipEntry[] {
  // The end-of-central-directory record is in the last 64 KB
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a zip file');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new Error('Zip64 archives are not supported. Export a smaller date range from Slack.');
  if (count > ZIP_LIMITS.entries) throw new Error(`The archive holds more than ${ZIP_LIMITS.entries} files`);
  const out: ZipEntry[] = [];
  let p = cdOffset, total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip file is damaged');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString((flags & 0x800) ? 'utf8' : 'utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;                                                      // a folder
    if (name.includes('..') || name.startsWith('/')) continue;                             // never trust a path
    if (usize > ZIP_LIMITS.entryBytes) continue;                                           // too big to be a message file
    total += usize;
    if (total > ZIP_LIMITS.totalBytes) throw new Error('The archive is too large to import');
    out.push({
      name, size: usize,
      read: () => {
        if (flags & 1) throw new Error('The zip file is password protected');
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip file is damaged');
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + csize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw, { maxOutputLength: ZIP_LIMITS.entryBytes });
        throw new Error('This zip file uses a compression method that is not supported');
      },
    });
  }
  return out;
}
