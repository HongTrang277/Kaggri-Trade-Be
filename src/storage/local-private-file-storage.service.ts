import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FileStorageService, StoredFile } from './file-storage.service.js';

@Injectable()
export class LocalPrivateFileStorageService implements FileStorageService {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('PRIVATE_STORAGE_DIR') ?? 'storage/private');
  }

  async savePrivateFile(namespace: string, data: Buffer, extension: string): Promise<StoredFile> {
    const safeNamespace = namespace.replace(/[^a-zA-Z0-9/_-]/g, '');
    const safeExtension = extension.replace(/[^a-zA-Z0-9]/g, '');
    const key = `${safeNamespace}/${randomUUID()}.${safeExtension}`;
    const path = this.resolveKey(key);
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, data, { flag: 'wx' });
    return { key, sizeBytes: data.length };
  }

  readPrivateFile(key: string): Promise<Buffer> {
    return readFile(this.resolveKey(key));
  }

  async deleteTemporaryFile(key: string): Promise<void> {
    try {
      await unlink(this.resolveKey(key));
    } catch (error: unknown) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }

  async getFileMetadata(key: string): Promise<{ sizeBytes: number }> {
    const metadata = await stat(this.resolveKey(key));
    return { sizeBytes: metadata.size };
  }

  private resolveKey(key: string): string {
    const path = resolve(this.root, key);
    const child = relative(this.root, path);
    if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('Invalid storage key');
    return path;
  }
}
