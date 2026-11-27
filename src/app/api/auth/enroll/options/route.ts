import { NextResponse, type NextRequest } from 'next/server';
import { getWebAuthnRpAndOrigin, verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { startTokenEnrollment } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const body = (await request.json()) as { token?: string };
    if (!body.token) {
      return jsonErrorResponse('VALIDATION', 'Missing enrollment token.', 422);
    }

    const { rpID } = getWebAuthnRpAndOrigin(request);
    const { options, tokenInfo } = await startTokenEnrollment(body.token, rpID);

    return NextResponse.json(
      { ok: true, options, tokenInfo },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
