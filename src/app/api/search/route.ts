import { NextResponse, type NextRequest } from 'next/server';
import { runMigrations } from '@/lib/db';
import { handleRouteError } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  listVisibleCategories,
  listVisibleTags,
  searchArticles,
  type SearchSortOption,
} from '@/lib/search/query';

export const dynamic = 'force-dynamic';

const VALID_SORTS = new Set<SearchSortOption>([
  'relevance',
  'newest',
  'oldest',
  'updated',
]);

export async function GET(request: NextRequest) {
  try {
    runMigrations();
    const ctx = await getViewerContext();
    const sp = request.nextUrl.searchParams;

    const q = sp.get('q') ?? '';
    const category = sp.get('category') ?? undefined;

    // Support both repeated (?tags=a&tags=b) and comma-separated (?tags=a,b)
    const rawTags = sp.getAll('tags');
    const tags = rawTags
      .flatMap((t) => t.split(','))
      .map((t) => t.trim())
      .filter(Boolean);

    const from = sp.get('from') ?? undefined;
    const to = sp.get('to') ?? undefined;

    const rawSort = sp.get('sort') as SearchSortOption | null;
    const sort =
      rawSort && VALID_SORTS.has(rawSort) ? rawSort : undefined;

    const rawPage = Number.parseInt(sp.get('page') ?? '1', 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const rawPageSize = Number.parseInt(sp.get('pageSize') ?? '20', 10);
    const pageSize =
      Number.isFinite(rawPageSize) && rawPageSize > 0 ? rawPageSize : 20;

    const result = searchArticles(ctx, {
      q,
      category,
      tags,
      from,
      to,
      sort,
      page,
      pageSize,
    });

    const includeFacets = sp.get('includeFacets') === '1';
    const payload = includeFacets
      ? {
          ok: true,
          ...result,
          facets: {
            categories: listVisibleCategories(ctx),
            tags: listVisibleTags(ctx),
          },
        }
      : {
          ok: true,
          ...result,
        };

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
