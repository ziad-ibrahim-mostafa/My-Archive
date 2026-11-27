import fs from 'node:fs';
import { NextResponse, type NextRequest } from 'next/server';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { buildAttachmentContentDisposition } from '@/lib/media/detect';
import { resolveAuthorizedMediaDelivery } from '@/lib/services/media';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  runMigrations();
  const { id } = await params;
  const ctx = await getViewerContext();
  const sp = request.nextUrl.searchParams;

  const rawW = sp.get('w');
  const parsedW = rawW ? Number.parseInt(rawW, 10) : null;
  const width =
    parsedW && Number.isFinite(parsedW) && parsedW > 0 ? parsedW : null;
  const forceDownload = sp.get('download') === '1';

  const resolved = resolveAuthorizedMediaDelivery(ctx, id, { width });
  if (!resolved) {
    return new NextResponse('Not Found', {
      status: 404,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const cacheControl = resolved.isPublicCacheable
    ? 'public, max-age=3600, must-revalidate'
    : 'private, no-cache';

  const baseHeaders: Record<string, string> = {
    'Cache-Control': cacheControl,
    ETag: resolved.etag,
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
  };

  if (!resolved.isPublicCacheable) {
    baseHeaders['X-Robots-Tag'] = 'noindex, nofollow';
  }

  if (resolved.asset.kind === 'file' || forceDownload) {
    baseHeaders['Content-Disposition'] = buildAttachmentContentDisposition(
      resolved.asset.original_filename
    );
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch === resolved.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: baseHeaders,
    });
  }

  const fileBuffer = fs.readFileSync(resolved.filePath);

  return new NextResponse(new Uint8Array(fileBuffer), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Type': resolved.asset.mime_type,
      'Content-Length': String(fileBuffer.length),
    },
  });
}
