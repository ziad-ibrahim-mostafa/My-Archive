import { NextResponse, type NextRequest } from 'next/server';
import {
  getDbForContext,
  handleRouteError,
  requireCap,
} from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  ensureUniqueArticleSlug,
  generateAsciiSlugCandidate,
} from '@/lib/slug';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const ctx = await getViewerContext();
    requireCap(ctx, 'workspace');

    const title = request.nextUrl.searchParams.get('title') ?? '';
    const categoryId = request.nextUrl.searchParams.get('categoryId') ?? '';
    const excludeArticleId =
      request.nextUrl.searchParams.get('articleId') ?? undefined;

    const { sqlite } = getDbForContext(ctx, 'read');
    let categorySlug: string | null = null;
    if (categoryId) {
      const cat = sqlite
        .prepare('SELECT slug FROM categories WHERE id = ?')
        .get(categoryId) as { slug: string } | undefined;
      if (cat) categorySlug = cat.slug;
    }

    const candidate = generateAsciiSlugCandidate(title, { categorySlug });
    const uniqueSlug = ensureUniqueArticleSlug(
      sqlite,
      candidate.slug,
      excludeArticleId
    );

    return NextResponse.json(
      {
        ok: true,
        slug: uniqueSlug,
        usedFallback: candidate.usedFallback,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
