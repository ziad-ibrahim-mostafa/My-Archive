import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import {
  handleRouteError,
  jsonErrorResponse,
  requireCap,
} from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { createCategory } from '@/lib/services/articles';
import { listAdminCategoriesWithCounts } from '@/lib/services/taxonomy';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ctx = await getViewerContext();
    requireCap(ctx, 'workspace');
    const categories = listAdminCategoriesWithCounts(ctx);
    return NextResponse.json(
      { ok: true, categories },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const body = (await request.json()) as {
      nameAr?: string;
      nameEn?: string;
      slug?: string;
      descriptionAr?: string;
      descriptionEn?: string;
      sortOrder?: number;
    };

    const category = createCategory(ctx, {
      nameAr: body.nameAr ?? '',
      nameEn: body.nameEn ?? '',
      slug: body.slug,
      descriptionAr: body.descriptionAr,
      descriptionEn: body.descriptionEn,
      sortOrder: body.sortOrder,
    });

    return NextResponse.json(
      { ok: true, category },
      { status: 201, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
