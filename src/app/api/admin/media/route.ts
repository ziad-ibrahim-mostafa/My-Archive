import { NextResponse, type NextRequest } from 'next/server';
import { runMigrations } from '@/lib/db';
import { verifyCsrf } from '@/lib/auth/csrf';
import {
  handleRouteError,
  jsonErrorResponse,
  requireCap,
} from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { MAX_MEDIA_UPLOAD_BYTES } from '@/lib/media/detect';
import {
  listAdminMediaAssets,
  PayloadTooLargeError,
  uploadMediaAsset,
} from '@/lib/services/media';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    runMigrations();
    const ctx = await getViewerContext();
    requireCap(ctx, 'workspace');

    const sp = request.nextUrl.searchParams;
    const rawKind = sp.get('kind');
    const kind =
      rawKind === 'image' || rawKind === 'file' ? rawKind : undefined;

    const rawFilter = sp.get('filter');
    const filter =
      rawFilter === 'all' ||
      rawFilter === 'orphaned' ||
      rawFilter === 'public' ||
      rawFilter === 'shared_warning'
        ? rawFilter
        : 'all';

    const result = listAdminMediaAssets(ctx, { kind, filter });
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request, { requireJson: false });
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    runMigrations();
    const ctx = await getViewerContext();
    requireCap(ctx, 'write');

    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredLen = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredLen) && declaredLen > MAX_MEDIA_UPLOAD_BYTES + 65536) {
        throw new PayloadTooLargeError();
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return jsonErrorResponse(
        'VALIDATION',
        'Invalid multipart/form-data upload payload.',
        422
      );
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string' || !('arrayBuffer' in fileEntry)) {
      return jsonErrorResponse('VALIDATION', 'A file field is required.', 422);
    }

    if (fileEntry.size > MAX_MEDIA_UPLOAD_BYTES) {
      throw new PayloadTooLargeError();
    }

    const altEntry = formData.get('altText');
    const altText = typeof altEntry === 'string' ? altEntry : '';
    const originalFilename =
      'name' in fileEntry && typeof fileEntry.name === 'string'
        ? fileEntry.name
        : 'upload.bin';

    const arrayBuf = await fileEntry.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    const uploaded = await uploadMediaAsset(ctx, {
      buffer,
      originalFilename,
      altText,
    });

    return NextResponse.json(
      {
        ok: true,
        ...uploaded,
      },
      {
        status: 201,
        headers: { 'Cache-Control': 'private, no-store' },
      }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
