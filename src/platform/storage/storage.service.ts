import { Injectable } from '@nestjs/common';
import { cfg } from '../../config';
import { LocalStorage, MemoryStorage, S3Storage } from './adapters';
import { StorageProvider } from './storage.types';

/** Chooses the storage adapter from configuration (STORAGE_DRIVER = local | s3 | memory) the first time it is needed. */
@Injectable()
export class StorageService {
  private current?: { driver: string; provider: StorageProvider };
  get provider(): StorageProvider {
    if (!this.current || this.current.driver !== cfg.storageDriver) {
      const d = cfg.storageDriver;
      this.current = { driver: d, provider: d === 's3' ? new S3Storage() : d === 'memory' ? new MemoryStorage() : new LocalStorage() };
    }
    return this.current.provider;
  }
}
