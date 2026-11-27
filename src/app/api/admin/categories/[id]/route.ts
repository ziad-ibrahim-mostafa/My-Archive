import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { deleteCategory, updateCategory } from '@/lib/services/taxonomy';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const { id } = await params;
    const ctx = await getViewerContext();
    const body = (await request.json()) as {
      nameAr?: string;
      nameEn?: string;
      slug?: string;
      descriptionAr?: string;
      descriptionEn?: string;
      sortOrder?: number;
    };

    const category = updateCategory(ctx, id, body);
    return NextResponse.json(
      { ok: true, category },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const { id } = await params;
    const ctx = await getViewerContext();

    let body: { moveToCategoryId?: string | null; moveTo?: string | null } = {};
    try {
      body = (await request.json()) as {
        moveToCategoryId?: string | null;
        moveTo?: string | null;
      };
    } catch {
      body = {};
    }

    const moveToCategoryId =
      body.moveToCategoryId !== undefined ? body.moveToCategoryId : body.moveTo;

    const result = deleteCategory(ctx, id, { moveToCategoryId });
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
