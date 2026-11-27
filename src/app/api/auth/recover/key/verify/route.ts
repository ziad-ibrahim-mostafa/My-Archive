import { NextResponse, type NextRequest } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  getClientIp,
  getUserAgentSummary,
  getWebAuthnRpAndOrigin,
  isAdminOriginAllowed,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { clearRateLimit, consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { attachSessionCookie } from '@/lib/auth/session';
import { completeLogin } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const { origin, expectedOrigin, rpID } = getWebAuthnRpAndOrigin(request);
  if (!isAdminOriginAllowed(origin)) {
    return jsonErrorResponse('NOT_FOUND', 'Not found.', 404);
  }

  const ip = getClientIp(request);
  const rl = consumeRateLimit(`recover:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonErrorResponse(
      'RATE_LIMITED',
      'Too many recovery attempts. Lockout active.',
      429,
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  try {
    const body = (await request.json()) as {
      response?: AuthenticationResponseJSON;
    };
    if (!body.response) {
      return jsonErrorResponse(
        'VALIDATION',
        'Missing WebAuthn recovery key assertion.',
        422
      );
    }

    const result = await completeLogin({
      response: body.response,
      purpose: 'recover',
      expectedOrigin,
      expectedRPID: rpID,
      ip,
      uaSummary: getUserAgentSummary(request),
    });

    clearRateLimit(`recover:${ip}`);

    const response = NextResponse.json(
      {
        ok: true,
        role: result.role,
        deviceLabel: result.deviceLabel,
        expiresAt: result.session.absoluteExpiresAt,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );

    attachSessionCookie(response, result.session, origin);
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}
