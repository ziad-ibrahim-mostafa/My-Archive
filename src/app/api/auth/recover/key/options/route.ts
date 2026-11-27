import { NextResponse, type NextRequest } from 'next/server';
import {
  getClientIp,
  getWebAuthnRpAndOrigin,
  isAdminOriginAllowed,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { startLogin } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const { origin, rpID } = getWebAuthnRpAndOrigin(request);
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
    const options = await startLogin(rpID, 'recover');

    return NextResponse.json(
      { ok: true, options },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
