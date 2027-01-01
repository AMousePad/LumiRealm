declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import type { UploadChunk } from '../core/risum/upload-reader.js';

// tus-uploaded bytes are redeemed by id (spindle.uploads, Lumi 1.1+).
export const getUpload = (uploadId: string, uid: string): Promise<{ fileName: string; size: number; data: Uint8Array } | null> => {
  return spindle.uploads.get(uploadId, uid);
};
export const readUploadChunk = (uploadId: string, offset: number, uid: string): Promise<UploadChunk | null> => {
  const uploads = spindle.uploads as typeof spindle.uploads & {
    readChunk?: (uploadId: string, offset: number, userId?: string) => Promise<UploadChunk | null>;
  };
  if (typeof uploads?.readChunk !== 'function') {
    throw new Error('spindle.uploads.readChunk unavailable; host update required');
  }
  return uploads.readChunk(uploadId, offset, uid);
};
export const deleteUpload = (uploadId: string, uid: string): Promise<boolean> => {
  return spindle.uploads.delete(uploadId, uid);
};
