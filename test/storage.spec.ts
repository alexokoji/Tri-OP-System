import { createServer, IncomingMessage, Server } from 'node:http';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStorage, MemoryStorage, S3Storage } from '../src/platform/storage/adapters';
import { sha256Hex, signV4 } from '../src/platform/storage/sigv4';
import { StorageNotFound } from '../src/platform/storage/storage.types';

const AK = 'AKIAIOSFODNN7EXAMPLE', SK = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', DATE = new Date('2013-05-24T00:00:00Z');

describe('AWS Signature V4', () => {
  it('matches the documented GET Object example', () => {
    const h = signV4({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: sha256Hex(''), region: 'us-east-1', service: 's3', accessKey: AK, secretKey: SK, date: DATE });
    expect(h.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });
  it('matches the documented PUT Object example', () => {
    const h = signV4({ method: 'PUT', host: 'examplebucket.s3.amazonaws.com', path: '/test$file.text', headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, payloadHash: sha256Hex('Welcome to Amazon S3.'), region: 'us-east-1', service: 's3', accessKey: AK, secretKey: SK, date: DATE });
    expect(h.authorization).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });
  it('matches the documented bucket-listing example, with a query string', () => {
    const h = signV4({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/', query: { 'max-keys': '2', prefix: 'J' }, payloadHash: sha256Hex(''), region: 'us-east-1', service: 's3', accessKey: AK, secretKey: SK, date: DATE });
    expect(h.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });
});

describe('local storage', () => {
  it('stores, reads and deletes, and refuses keys that would leave its folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'triop-'));
    const s = new LocalStorage(dir);
    await s.put('co1/2026/10/abc-123', Buffer.from('hello'), 'text/plain');
    expect((await s.get('co1/2026/10/abc-123')).toString()).toBe('hello');
    expect(await readdir(join(dir, 'co1/2026/10'))).toEqual(['abc-123']);
    await s.delete('co1/2026/10/abc-123');
    await expect(s.get('co1/2026/10/abc-123')).rejects.toBeInstanceOf(StorageNotFound);
    for (const bad of ['../etc/passwd', '/etc/passwd', 'a/../../b', 'a//b', 'a b', 'dir/']) await expect(s.put(bad, Buffer.from('x'), 'text/plain')).rejects.toThrow(/Unsafe/);
  });
});

describe('memory storage', () => {
  it('keeps objects and reports missing ones', async () => {
    const m = new MemoryStorage();
    await m.put('a/b', Buffer.from('x'), 'text/plain');
    expect((await m.get('a/b')).toString()).toBe('x');
    await m.delete('a/b');
    await expect(m.get('a/b')).rejects.toBeInstanceOf(StorageNotFound);
  });
});

describe('S3 storage against a stand-in server', () => {
  let server: Server, port: number;
  const store = new Map<string, { body: Buffer; type: string }>();
  const seen: { method: string; url: string; headers: IncomingMessage['headers'] }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers });
        const body = Buffer.concat(chunks);
        if (!/^AWS4-HMAC-SHA256 Credential=AK123\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=.*host.*x-amz-content-sha256.*x-amz-date.*, Signature=[0-9a-f]{64}$/.test(String(req.headers.authorization))) { res.statusCode = 403; return res.end(); }
        if (req.headers['x-amz-content-sha256'] !== sha256Hex(body)) { res.statusCode = 400; return res.end(); }
        if (req.method === 'PUT') { store.set(req.url!, { body, type: String(req.headers['content-type']) }); res.statusCode = 200; return res.end(); }
        if (req.method === 'DELETE') { store.delete(req.url!); res.statusCode = 204; return res.end(); }
        const o = store.get(req.url!);
        if (!o) { res.statusCode = 404; return res.end(); }
        res.setHeader('content-type', o.type); res.end(o.body);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as any).port;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); });

  const s3 = () => new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'triop', region: 'eu-west-1', accessKey: 'AK123', secretKey: 'SECRET', pathStyle: true, sse: true });

  it('signs and sends put, get and delete in path style', async () => {
    const s = s3(), data = Buffer.from('binary \u0000 data');
    await s.put('co1/2026/10/file-1', data, 'application/pdf');
    expect(store.get('/triop/co1/2026/10/file-1')).toMatchObject({ type: 'application/pdf' });
    expect(seen[0].headers['x-amz-server-side-encryption']).toBe('AES256');
    expect(Buffer.compare(await s.get('co1/2026/10/file-1'), data)).toBe(0);
    await s.delete('co1/2026/10/file-1');
    await expect(s.get('co1/2026/10/file-1')).rejects.toBeInstanceOf(StorageNotFound);
  });
  it('reports a failed upload and refuses to start without credentials', async () => {
    const bad = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'triop', region: 'eu-west-1', accessKey: 'AK123', secretKey: 'SECRET', pathStyle: true, sse: false });
    await expect(bad.put('../x', Buffer.from('x'), 'text/plain')).rejects.toThrow(/Unsafe/);
    expect(() => new S3Storage({ endpoint: '', bucket: '', region: 'x', accessKey: '', secretKey: '', pathStyle: false, sse: false })).toThrow(/S3_BUCKET/);
  });
});
