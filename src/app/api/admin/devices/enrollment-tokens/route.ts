import { NextResponse, type NextRequest } from 'next/server';
import { getRequestOrigin, verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  createEnrollmentToken,
  type EnrollmentPurpose,
} from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const body = (await request.json()) as {
      purpose?: EnrollmentPurpose;
      label?: string;
    };

    const purpose = body.purpose ?? 'add_reader';
    if (
      purpose !== 'add_reader' &&
      purpose !== 'replace_admin' &&
      purpose !== 'add_recovery_key'
    ) {
      return jsonErrorResponse(
        'VALIDATION',
        'Invalid enrollment purpose.',
        422
      );
    }

    const createdVia =
      ctx.role === 'recovery' ? 'recovery_session' : 'admin_session';

    const token = createEnrollmentToken({
      ctx,
      purpose,
      label: body.label ?? 'Authorized Device',
      createdVia,
    });

    const origin = getRequestOrigin(request);
    const enrollmentUrl = `${origin}/auth/enroll/${token.rawToken}`;

    return NextResponse.json(
      {
        ok: true,
        token: token.rawToken,
        enrollmentUrl,
        purpose: token.purpose,
        label: token.label,
        expiresAt: token.expiresAt,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
