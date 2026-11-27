import { NextResponse, type NextRequest } from 'next/server';
import {
  getClientIp,
  getUserAgentSummary,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { revokeDevice } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const { id } = await context.params;
    const ctx = await getViewerContext();
    revokeDevice({
      ctx,
      deviceId: id,
      ip: getClientIp(request),
      uaSummary: getUserAgentSummary(request),
    });

    return NextResponse.json(
      { ok: true, revokedId: id },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
