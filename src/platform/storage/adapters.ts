import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { cfg } from '../../config';
import { sha256Hex, signV4 } from './sigv4';
import { assertSafeKey, StorageNotFound, StorageProvider } from './storage.types';

/** Files in a folder on the server's disk. For development and single-server installs; use S3 where the disk is not permanent. */
export class LocalStorage implements StorageProvider {
  readonly name = 'local';
  constructor(private dir = cfg.storageLocalDir) {}
  private path(key: string) {
    assertSafeKey(key);
    const root = resolve(this.dir), p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error('Unsafe storage key');
    return p;
  }
  async put(key: string, data: Buffer, _contentType?: string) { const p = this.path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, data, { mode: 0o600 }); }
  async get(key: string) { try { return await readFile(this.path(key)); } catch (e: any) { if (e.code === 'ENOENT') throw new StorageNotFound(key); throw e; } }
  async delete(key: string) { await rm(this.path(key), { force: true }); }
}

/** Held in the server's memory and lost on restart. For tests. */
export class MemoryStorage implements StorageProvider {
  readonly name = 'memory';
  readonly objects = new Map<string, { data: Buffer; contentType: string }>();
  async put(key: string, data: Buffer, contentType: string) { assertSafeKey(key); this.objects.set(key, { data, contentType }); }
  async get(key: string) { const o = this.objects.get(key); if (!o) throw new StorageNotFound(key); return o.data; }
  async delete(key: string) { this.objects.delete(key); }
}

/** Any S3-compatible object store: AWS S3, Cloudflare R2, DigitalOcean Spaces, MinIO, Wasabi. */
export class S3Storage implements StorageProvider {
  readonly name = 's3';
  constructor(private c = cfg.s3) {
    if (!c.bucket || !c.accessKey || !c.secretKey) throw new Error('S3 storage needs S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY');
  }
  private target(key: string) {
    const base = this.c.endpoint ? new URL(this.c.endpoint) : new URL(`https://s3.${this.c.region}.amazonaws.com`);
    if (this.c.pathStyle) return { url: `${base.protocol}//${base.host}/${this.c.bucket}/${key}`, host: base.host, path: `/${this.c.bucket}/${key}` };
    const host = `${this.c.bucket}.${base.host}`;
    return { url: `${base.protocol}//${host}/${key}`, host, path: `/${key}` };
  }
  private async call(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer, contentType?: string) {
    assertSafeKey(key);
    const t = this.target(key), hash = sha256Hex(body ?? '');
    const extra: Record<string, string> = {};
    if (contentType) extra['content-type'] = contentType;
    if (method === 'PUT' && this.c.sse) extra['x-amz-server-side-encryption'] = 'AES256';
    const headers = signV4({ method, host: t.host, path: t.path, headers: extra, payloadHash: hash, region: this.c.region, service: 's3', accessKey: this.c.accessKey, secretKey: this.c.secretKey });
    const { host: _h, ...send } = headers;
    const res = await fetch(t.url, { method, headers: send, body: body ? new Uint8Array(body) : undefined });
    if (res.status === 404 && method === 'GET') throw new StorageNotFound(key);
    if (!res.ok) throw new Error(`Object store responded ${res.status} to ${method}`);
    return res;
  }
  async put(key: string, data: Buffer, contentType: string) { await this.call('PUT', key, data, contentType); }
  async get(key: string) { return Buffer.from(await (await this.call('GET', key)).arrayBuffer()); }
  async delete(key: string) { await this.call('DELETE', key); }
}
