export interface StorageProvider {
  readonly name: string;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export class StorageNotFound extends Error {}

/** Keys are made by the server (company/yyyy/mm/uuid); this guards every adapter against anything else. */
export function assertSafeKey(key: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-/]{0,300}$/.test(key) || key.includes('..') || key.includes('//') || key.endsWith('/')) throw new Error('Unsafe storage key');
}
