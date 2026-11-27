import { NextResponse } from 'next/server';
import { handleRouteError } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { buildFullArchiveExportZipStream } from '@/lib/services/export';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/export/archive
 * Admin + fresh 5-minute step-up required.
 * Streams a complete portable ZIP archive containing `manifest.json`, `taxonomy.json`,
 * `favorites.json`, and `articles/<slug>/index.md` + `articles/<slug>/media/*`.
 */
export async function GET() {
  try {
    const ctx = await getViewerContext();
    const { filename, stream } = buildFullArchiveExportZipStream(ctx, {
      requireStepUp: true,
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
