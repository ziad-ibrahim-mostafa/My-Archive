import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { jsonErrorResponse } from '@/lib/auth/guards';
import {
  clearSessionCookies,
  destroySessionByHash,
  getViewerContext,
} from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const ctx = await getViewerContext();
  if (ctx.sessionIdHash) {
    destroySessionByHash(ctx.sessionIdHash);
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
  clearSessionCookies(response);
  return response;
}
