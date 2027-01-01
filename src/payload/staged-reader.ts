import type { SpindleAPI, SpindleFileSource } from 'lumiverse-spindle-types';
import { readCharx, readCharxEntries, isZipArchive, findJpegZipBoundary, type CharxBundle } from '../core/charx/reader.js';
import { convertToCharx } from '../core/import-formats/index.js';
import { readStagedBytes } from '../host-services/files.js';
import { largeZipIndex } from '../core/charx/zip.js';
import { TranslationError } from '../core/errors.js';

export interface DeferredAsset {
  readonly byteLength: number;
  read(): Promise<Uint8Array>;
}
export interface PreparedCard {
  readonly bundle: CharxBundle;
  readonly assets: ReadonlyMap<string, DeferredAsset>;
}
const MAX_ENTRY = 64 * 1024 * 1024;

const MAX_EXPANDED = 20 * 1024 ** 3;
type Host = Pick<SpindleAPI, 'files' | 'archives'>;

function rangeReader(host: Host, source: SpindleFileSource, size: number, userId: string) {
  let cached: Awaited<ReturnType<Host['files']['readChunk']>> | undefined;
  return async (offset: number, length: number) => {
    if (offset < 0 || offset + length > size) throw new TranslationError('charx/bad_zip', 'Invalid archive range');
    const bytes = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const pos = offset + done;
      if (!cached || pos < cached.offset || pos >= cached.offset + cached.data.length) {
        cached = await host.files.readChunk(source, pos, userId);
        if (cached.offset !== pos || cached.size !== size || !cached.data.length) throw new TranslationError('charx/bad_zip', 'Incomplete archive range');
      }
      const start = pos - cached.offset;
      const part = cached.data.subarray(start, start + length - done);
      bytes.set(part, done);
      done += part.length;
    }
    return bytes;
  };
}

async function removeFiles(host: Host, ids: string[], userId: string) {
  const errors: unknown[] = [];
  for (const id of ids) {
    try { await host.files.delete(id, userId); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not clean up imported files');
}

export async function withStagedCard<T>(
  host: Pick<SpindleAPI, 'files' | 'archives'>, source: SpindleFileSource,
  fileName: string, userId: string, consume: (card: PreparedCard) => Promise<T>,
): Promise<T> {
  const cleanup: string[] = [];
  try {
    let first = await host.files.readChunk(source, 0, userId);
    let archive = source;
    let archiveSize = first.size;
    let isPolyglot = false;
    if (first.data[0] === 0xff && first.data[1] === 0xd8) {
      const prefix = new Uint8Array(Math.min(first.size, 10 * 1024 * 1024 + 6));
      let offset = 0;
      while (offset < prefix.length) {
        const part = first.data.subarray(0, prefix.length - offset);
        if (!part.length) throw new TranslationError('charx/bad_zip', 'Incomplete JPEG preview');
        prefix.set(part, offset);
        offset += part.length;
        if (offset < prefix.length) first = await host.files.readChunk(source, offset, userId);
      }
      const boundary = findJpegZipBoundary(prefix);
      if (boundary < 0) throw new TranslationError('charx/not_zip', 'JPEG does not contain a ZIP archive');
      const zip = await host.files.create({ fileName: 'card.zip', size: first.size - boundary, userId });
      cleanup.push(zip.fileId);
      let written = 0;
      for (let offset = boundary; offset < first.size;) {
        const chunk = await host.files.readChunk(source, offset, userId);
        if (!chunk.data.length) throw new TranslationError('charx/bad_zip', 'Incomplete ZIP archive');
        written = await host.files.writeChunk(zip.fileId, written, chunk.data, userId);
        offset += chunk.data.length;
      }
      await host.files.finish(zip.fileId, userId);
      archive = { fileId: zip.fileId };
      archiveSize = written;
      isPolyglot = true;
    } else if (!isZipArchive(first.data)) {
      const bytes = await readStagedBytes(host.files, source, userId, 2 * 1024 ** 3);
      const converted = convertToCharx(bytes, fileName);
      return await consume({ bundle: readCharx(converted.bytes), assets: new Map() });
    }
    const index = await largeZipIndex(archiveSize, rangeReader(host, archive, archiveSize, userId));
    const metadata = new Map<string, Uint8Array>();
    const assets = new Map<string, DeferredAsset>();
    const oversized: { name: string; uncompressedSize: number }[] = [];
    let metadataBytes = 0;
    async function extract(names?: string[]) {
      const entries = await host.archives.extract(archive, { userId, maxDecompressedBytes: MAX_EXPANDED, ...(names && { entries: names }) });
      const ids = entries.map(entry => entry.file.fileId);
      if (!names) cleanup.push(...ids);
      try {
        // Pack each large-card batch into one staged file so the host can validate
        // every entry before character creation without retaining thousands of files.
        const isMetadata = (name: string) => name.endsWith('.json') || name === 'module.risum';
        const size = names ? entries.reduce((sum, { name, file }) =>
          isMetadata(name) || file.size > MAX_ENTRY ? sum : sum + file.size, 0) : 0;
        const pack = names ? await host.files.create({ fileName: 'assets.bin', size, userId }) : null;
        if (pack) cleanup.push(pack.fileId);
        let written = 0;
        const readPack = pack && rangeReader(host, pack, size, userId);
        for (const { name, file } of entries) {
          if (file.size > MAX_ENTRY) { oversized.push({ name, uncompressedSize: file.size }); continue; }
          const read = () => readStagedBytes(host.files, file, userId, MAX_ENTRY);
          if (isMetadata(name)) {
            metadataBytes += file.size;
            if (metadataBytes > 2 * 1024 ** 3) throw new TranslationError('charx/total_size_exceeded', 'Card metadata exceeds 2 GiB');
            metadata.set(name, await read());
          } else if (pack && readPack) {
            const start = written;
            for (let pos = 0; pos < file.size;) {
              const { data } = await host.files.readChunk(file, pos, userId);
              if (!data.length) throw new TranslationError('charx/bad_zip', 'Incomplete asset');
              written = await host.files.writeChunk(pack.fileId, written, data, userId);
              pos += data.length;
            }
            assets.set(name, { byteLength: file.size, read: () => readPack(start, file.size) });
          } else assets.set(name, { byteLength: file.size, read });
        }
        if (pack) await host.files.finish(pack.fileId, userId);
      } finally {
        if (names) await removeFiles(host, ids, userId);
      }
    }
    if (!index) await extract();
    else {
      const seen = new Set<string>();
      let total = 0;
      let names: string[] = [];
      let nameBytes = 0;
      const encoder = new TextEncoder();
      for (const { name, size } of index) {
        if (name.endsWith('/')) continue;
        if (seen.has(name)) throw new TranslationError('charx/bad_zip', 'Duplicate archive entry');
        seen.add(name);
        total += size;
        if (total > MAX_EXPANDED) throw new TranslationError('charx/total_size_exceeded', 'Card exceeds 20 GiB');
        const length = encoder.encode(name).length;
        if (names.length >= 2048 || nameBytes + length > 1024 ** 2) {
          await extract(names);
          names = [];
          nameBytes = 0;
        }
        names.push(name);
        nameBytes += length;
      }
      if (names.length) await extract(names);
    }
    const bundle = readCharxEntries(metadata, { zipOversized: oversized, isPolyglot });
    return await consume({ bundle, assets });
  } finally {
    await removeFiles(host, cleanup, userId);
  }
}
