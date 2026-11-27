import fs from 'node:fs';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  /** Forward-slash relative path inside the ZIP archive, e.g. `articles/my-slug/index.md` */
  path: string;
  /** Either an in-memory Buffer/string or a lazy diskPath to read one file at a time during streaming */
  data?: Buffer | string;
  diskPath?: string;
  mtime?: Date;
}

function resolveEntryDataBuffer(entry: ZipEntryInput): Buffer {
  if (entry.data !== undefined) {
    return typeof entry.data === 'string'
      ? Buffer.from(entry.data, 'utf8')
      : entry.data;
  }
  if (entry.diskPath) {
    return fs.readFileSync(entry.diskPath);
  }
  return Buffer.alloc(0);
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Pure TypeScript PKZIP builder (UTF-8 flag 0x0800, STORE method 0).
 * Validated for both full archive `.zip` backups and `.docx` OpenXML packages.
 */
export function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(cleanPath, 'utf8');
    const dataBuf = resolveEntryDataBuffer(entry);
    const crc = crc32(dataBuf);
    const size = dataBuf.length;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(0, 8); // compression method: 0 = STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18); // compressed size
    localHeader.writeUInt32LE(size, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, dataBuf);

    // Central directory file header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // method: STORE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16); // central dir offset
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Streaming PKZIP builder (`ReadableStream<Uint8Array>`).
 * Yields one entry at a time (reading `diskPath` lazily per entry when provided)
 * so large multi-hundred-MB media archives do not buffer all files simultaneously in RAM.
 */
export function createZipReadableStream(
  entries: ZipEntryInput[]
): ReadableStream<Uint8Array> {
  const centralParts: Buffer[] = [];
  let offset = 0;
  let index = 0;
  let finalized = false;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      try {
        if (index < entries.length) {
          const entry = entries[index++]!;
          const cleanPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
          const nameBuf = Buffer.from(cleanPath, 'utf8');
          const dataBuf = resolveEntryDataBuffer(entry);
          const crc = crc32(dataBuf);
          const size = dataBuf.length;
          const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

          const localHeader = Buffer.alloc(30);
          localHeader.writeUInt32LE(0x04034b50, 0);
          localHeader.writeUInt16LE(20, 4);
          localHeader.writeUInt16LE(0x0800, 6);
          localHeader.writeUInt16LE(0, 8);
          localHeader.writeUInt16LE(dosTime, 10);
          localHeader.writeUInt16LE(dosDate, 12);
          localHeader.writeUInt32LE(crc, 14);
          localHeader.writeUInt32LE(size, 18);
          localHeader.writeUInt32LE(size, 22);
          localHeader.writeUInt16LE(nameBuf.length, 26);
          localHeader.writeUInt16LE(0, 28);

          const centralHeader = Buffer.alloc(46);
          centralHeader.writeUInt32LE(0x02014b50, 0);
          centralHeader.writeUInt16LE(20, 4);
          centralHeader.writeUInt16LE(20, 6);
          centralHeader.writeUInt16LE(0x0800, 8);
          centralHeader.writeUInt16LE(0, 10);
          centralHeader.writeUInt16LE(dosTime, 12);
          centralHeader.writeUInt16LE(dosDate, 14);
          centralHeader.writeUInt32LE(crc, 16);
          centralHeader.writeUInt32LE(size, 20);
          centralHeader.writeUInt32LE(size, 24);
          centralHeader.writeUInt16LE(nameBuf.length, 28);
          centralHeader.writeUInt16LE(0, 30);
          centralHeader.writeUInt16LE(0, 32);
          centralHeader.writeUInt16LE(0, 34);
          centralHeader.writeUInt16LE(0, 36);
          centralHeader.writeUInt32LE(0, 38);
          centralHeader.writeUInt32LE(offset, 42);

          centralParts.push(centralHeader, nameBuf);
          offset += 30 + nameBuf.length + size;

          controller.enqueue(new Uint8Array(localHeader));
          controller.enqueue(new Uint8Array(nameBuf));
          if (dataBuf.length > 0) {
            controller.enqueue(new Uint8Array(dataBuf));
          }
          return;
        }

        if (!finalized) {
          finalized = true;
          const centralDirBuf = Buffer.concat(centralParts);
          const eocd = Buffer.alloc(22);
          eocd.writeUInt32LE(0x06054b50, 0);
          eocd.writeUInt16LE(0, 4);
          eocd.writeUInt16LE(0, 6);
          eocd.writeUInt16LE(entries.length, 8);
          eocd.writeUInt16LE(entries.length, 10);
          eocd.writeUInt32LE(centralDirBuf.length, 12);
          eocd.writeUInt32LE(offset, 16);
          eocd.writeUInt16LE(0, 20);

          if (centralDirBuf.length > 0) {
            controller.enqueue(new Uint8Array(centralDirBuf));
          }
          controller.enqueue(new Uint8Array(eocd));
          controller.close();
        }
      } catch (err) {
        controller.error(err);
      }
    },
  });
}

/**
 * Minimal ZIP reader used by automated verification tests to inspect entries
 * and verify CRC32 integrity of generated `.zip` and `.docx` archives.
 */
export function parseZipBuffer(
  zipBuf: Buffer
): { path: string; data: Buffer; crc: number }[] {
  const results: { path: string; data: Buffer; crc: number }[] = [];
  let pos = 0;

  while (pos + 4 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(pos);
    if (sig !== 0x04034b50) break;

    const crc = zipBuf.readUInt32LE(pos + 14);
    const compSize = zipBuf.readUInt32LE(pos + 18);
    const nameLen = zipBuf.readUInt16LE(pos + 26);
    const extraLen = zipBuf.readUInt16LE(pos + 28);

    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const entryPath = zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const data = zipBuf.subarray(dataStart, dataStart + compSize);

    results.push({ path: entryPath, data, crc });
    pos = dataStart + compSize;
  }

  return results;
}
