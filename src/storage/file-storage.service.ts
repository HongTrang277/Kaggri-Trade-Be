export const FILE_STORAGE = Symbol('FILE_STORAGE');

export interface StoredFile {
  key: string;
  sizeBytes: number;
}

export interface FileStorageService {
  savePrivateFile(namespace: string, data: Buffer, extension: string): Promise<StoredFile>;
  readPrivateFile(key: string): Promise<Buffer>;
  deleteTemporaryFile(key: string): Promise<void>;
  getFileMetadata(key: string): Promise<{ sizeBytes: number }>;
}
