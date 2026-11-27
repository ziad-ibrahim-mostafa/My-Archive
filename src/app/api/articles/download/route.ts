import { NextResponse, type NextRequest } from 'next/server';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { downloadReadableArticleFile } from '@/lib/services/export';

export const dynamic = 'force-dynamic';

/**
 * GET /api/articles/download?slug=...&format=docx|pdf|md
 * or  /api/articles/download?token=...&format=docx|pdf|md
 *
 * Enforces the exact article access policy (`readableBySlug` or `readableByToken`).
 * Serves a direct downloadable file (`Content-Disposition: attachment`).
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getViewerContext();
    const sp = request.nextUrl.searchParams;
    const slug = sp.get('slug') ?? undefined;
    const token = sp.get('token') ?? undefined;
    const articleId = sp.get('articleId') ?? undefined;
    const rawFormat = (sp.get('format') ?? 'docx').toLowerCase();

    if (rawFormat !== 'docx' && rawFormat !== 'pdf' && rawFormat !== 'md') {
      return jsonErrorResponse(
        'VALIDATION',
        'Unsupported download format. Use docx, pdf, or md.',
        422
      );
    }

    const result = downloadReadableArticleFile(ctx, {
      slug,
      unlistedToken: token,
      articleIdForAdmin: articleId,
      format: rawFormat,
    });

    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        'Content-Type': result.mimeType,
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
