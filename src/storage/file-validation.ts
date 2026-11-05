import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';

export interface DetectedFile {
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg';
  extension: 'pdf' | 'png' | 'jpg';
}

export const detectAllowedFile = (buffer: Buffer): DetectedFile | null => {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', extension: 'pdf' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mimeType: 'image/png', extension: 'png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }
  return null;
};

export const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

export const validateDetectedFileContent = async (buffer: Buffer, file: DetectedFile): Promise<boolean> => {
  try {
    const pdf = await PDFDocument.create();
    if (file.mimeType === 'application/pdf') await PDFDocument.load(buffer, { ignoreEncryption: false });
    else if (file.mimeType === 'image/png') await pdf.embedPng(buffer);
    else await pdf.embedJpg(buffer);
    return true;
  } catch {
    return false;
  }
};
