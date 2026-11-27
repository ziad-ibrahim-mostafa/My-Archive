import { NextResponse, type NextRequest } from 'next/server';
import { handleRouteError } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { listFavorites } from '@/lib/services/favorites';

export const dynamic = 'force-dynamic';

/** GET /api/favorites?page=1 — reader (filtered) and admin (all). Anonymous: 404. */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getViewerContext();
    const page = Number(request.nextUrl.searchParams.get('page') ?? '1');
    const result = listFavorites(ctx, {
      page: Number.isFinite(page) ? page : 1,
    });
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
