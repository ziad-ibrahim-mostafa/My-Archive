import { NextResponse, type NextRequest } from 'next/server';
import { handleRouteError } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { exportAdminArticleMarkdown } from '@/lib/services/export';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/articles/:id/export.md
 * Admin-only single-article portable Markdown download with YAML frontmatter.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const ctx = await getViewerContext();
    const result = exportAdminArticleMarkdown(ctx, id);

    return new NextResponse(result.content, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
