import { NextResponse, type NextRequest } from 'next/server';
import {
  getClientIp,
  getRequestOrigin,
  getUserAgentSummary,
  isAdminOriginAllowed,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { clearRateLimit, consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { attachSessionCookie } from '@/lib/auth/session';
import { recoverWithCode } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const origin = getRequestOrigin(request);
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
      code?: string;
      passphrase?: string;
    };

    if (!body.code || !body.passphrase) {
      return jsonErrorResponse(
        'VALIDATION',
        'Both recovery code and recovery passphrase are required.',
        422
      );
    }

    const result = recoverWithCode({
      code: body.code,
      passphrase: body.passphrase,
      origin,
      ip,
      uaSummary: getUserAgentSummary(request),
    });

    clearRateLimit(`recover:${ip}`);

    const response = NextResponse.json(
      {
        ok: true,
        role: 'recovery',
        remainingCodes: result.remainingCodes,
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
