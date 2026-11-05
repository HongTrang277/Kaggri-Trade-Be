import { Module } from '@nestjs/common';
import { FILE_STORAGE } from './file-storage.service.js';
import { LocalPrivateFileStorageService } from './local-private-file-storage.service.js';

@Module({
  providers: [LocalPrivateFileStorageService, { provide: FILE_STORAGE, useExisting: LocalPrivateFileStorageService }],
  exports: [FILE_STORAGE],
})
export class StorageModule {}
