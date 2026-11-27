import path from 'node:path';

export interface DetectedMediaType {
  kind: 'image' | 'file';
  mimeType: string;
  ext: string;
}

export const MAX_MEDIA_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB (Phase 4 §4)

const ALLOWED_TEXT_EXTENSIONS: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const ALLOWED_ZIP_OFFICE_EXTENSIONS: Record<
  string,
  { mimeType: string; ext: string }
> = {
  '.zip': { mimeType: 'application/zip', ext: 'zip' },
  '.docx': {
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: 'docx',
  },
  '.xlsx': {
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
  },
  '.pptx': {
    mimeType:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ext: 'pptx',
  },
};

function startsWithSvgOrHtmlPayload(buf: Buffer): boolean {
  const sample = buf
    .subarray(0, Math.min(buf.length, 512))
    .toString('utf8')
    .trimStart()
    .toLowerCase();

  return (
    sample.startsWith('<svg') ||
    sample.includes('<svg') ||
    sample.startsWith('<!doctype html') ||
    sample.startsWith('<html') ||
    sample.startsWith('<script')
  );
}

/**
 * Verifies uploaded file type strictly by magic bytes (Phase 4 §1.3 & §6).
 * - Allowed images: JPEG, PNG, WebP, GIF, AVIF (all re-encoded to WebP by sharp; SVG is strictly forbidden).
 * - Allowed attachment files: PDF, ZIP, Office OpenXML (.docx/.xlsx/.pptx), and UTF-8 plain text (.txt/.md/.csv/.json).
 * - Returns null if the file is SVG, executable, HTML, or unrecognized.
 */
export function detectMediaType(
  buffer: Buffer,
  originalFilename: string
): DetectedMediaType | null {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  const lowerExt = path.extname(originalFilename.trim()).toLowerCase();

  // Strictly forbid SVG by extension or content signature (Phase 4 §6)
  if (lowerExt === '.svg' || lowerExt === '.svgz') {
    return null;
  }

  // 1. JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { kind: 'image', mimeType: 'image/png', ext: 'png' };
  }

  // 3. GIF: "GIF87a" or "GIF89a"
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return { kind: 'image', mimeType: 'image/gif', ext: 'gif' };
  }

  // 4. WebP: "RIFF" .... "WEBP"
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { kind: 'image', mimeType: 'image/webp', ext: 'webp' };
  }

  // 5. AVIF: ISO Base Media File Format ("ftypavif" or "ftypavis" at offset 4..12)
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
      return { kind: 'image', mimeType: 'image/avif', ext: 'avif' };
    }
  }

  // 6. PDF: "%PDF-" (25 50 44 46 2D)
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { kind: 'file', mimeType: 'application/pdf', ext: 'pdf' };
  }

  // 7. ZIP & Office OpenXML (PK\x03\x04 or PK\x05\x06 empty zip)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06))
  ) {
    const mapped =
      ALLOWED_ZIP_OFFICE_EXTENSIONS[lowerExt] ??
      ALLOWED_ZIP_OFFICE_EXTENSIONS['.zip']!;
    return {
      kind: 'file',
      mimeType: mapped.mimeType,
      ext: mapped.ext,
    };
  }

  // 8. Safe UTF-8 Plain Text / Markdown / CSV / JSON attachments (no NUL bytes, no SVG/HTML/script)
  const textMime = ALLOWED_TEXT_EXTENSIONS[lowerExt];
  if (textMime) {
    if (buffer.includes(0x00)) {
      return null;
    }
    if (startsWithSvgOrHtmlPayload(buffer)) {
      return null;
    }
    if (lowerExt === '.json') {
      try {
        JSON.parse(buffer.toString('utf8'));
      } catch {
        return null;
      }
    }
    return {
      kind: 'file',
      mimeType: textMime,
      ext: lowerExt.slice(1),
    };
  }

  return null;
}

/**
 * Sanitizes an original filename for safe display and Content-Disposition headers.
 */
export function sanitizeOriginalFilename(
  rawFilename: string,
  fallbackExt: string
): string {
  const base = path
    .basename(rawFilename.trim())
    .replace(/[\r\n"\\/:*?<>|;\x00-\x1F]/g, '_')
    .trim();

  if (!base || base === '.' || base === '..') {
    return `file.${fallbackExt}`;
  }
  return base.slice(0, 180);
}

/**
 * Builds an RFC 5987 compliant Content-Disposition attachment header value
 * supporting both ASCII fallback and UTF-8 Arabic filenames.
 */
export function buildAttachmentContentDisposition(filename: string): string {
  const asciiFallback = filename
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\;]/g, '_');
  const encodedUtf8 = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback || 'download'}"; filename*=UTF-8''${encodedUtf8}`;
}
