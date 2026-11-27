import { cookies, headers } from 'next/headers';
import { type NextResponse } from 'next/server';
import { getWriteDb, runMigrations } from '@/lib/db';
import { generateRandomToken, sha256Hex } from './crypto';
import { isAdminOriginAllowed, isProxyTrusted } from './csrf';

export type SessionRole = 'admin' | 'reader' | 'recovery';
export type ViewerRole = 'anonymous' | SessionRole;

export interface ViewerContext {
  role: ViewerRole;
  sessionIdHash?: string;
  authenticatorId?: string | null;
  authenticatorLabel?: string | null;
  stepUpAt?: number | null;
  isStepUpFresh: boolean;
  origin: string;
  idleExpiresAt?: number;
  absoluteExpiresAt?: number;
}

export const HTTPS_SESSION_COOKIE = '__Host-session';
export const HTTP_DEV_SESSION_COOKIE = 'archive_session';

export const STEP_UP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

export const SESSION_LIFETIMES: Record<
  SessionRole,
  { idleMs: number; absoluteMs: number; renewable: boolean }
> = {
  admin: {
    idleMs: 24 * 60 * 60 * 1000, // 24 hours
    absoluteMs: 7 * 24 * 60 * 60 * 1000, // 7 days
    renewable: true,
  },
  reader: {
    idleMs: 14 * 24 * 60 * 60 * 1000, // 14 days
    absoluteMs: 60 * 24 * 60 * 60 * 1000, // 60 days
    renewable: true,
  },
  recovery: {
    idleMs: 15 * 60 * 1000, // 15 minutes fixed
    absoluteMs: 15 * 60 * 1000, // 15 minutes fixed
    renewable: false,
  },
};

export interface CreateSessionInput {
  role: SessionRole;
  authenticatorId?: string | null;
  origin: string;
  recoveryMethod?: 'code' | 'key' | null;
  uaSummary?: string;
  withInitialStepUp?: boolean;
  now?: number;
}

export interface CreatedSession {
  rawToken: string;
  idHash: string;
  role: SessionRole;
  idleExpiresAt: number;
  absoluteExpiresAt: number;
}

/**
 * Creates a new session row in SQLite storing only the SHA-256 hash of the 256-bit token.
 */
export function createSession(input: CreateSessionInput): CreatedSession {
  runMigrations();
  const { sqlite } = getWriteDb();
  const now = input.now ?? Date.now();
  const policy = SESSION_LIFETIMES[input.role];

  const rawToken = generateRandomToken(32);
  const idHash = sha256Hex(rawToken);
  const idleExpiresAt = now + policy.idleMs;
  const absoluteExpiresAt = now + policy.absoluteMs;
  const stepUpAt = input.withInitialStepUp ? now : null;

  sqlite
    .prepare(
      `INSERT INTO sessions (
        id_hash, authenticator_id, role, origin, recovery_method,
        created_at, last_active_at, idle_expires_at, absolute_expires_at,
        step_up_at, ua_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      idHash,
      input.authenticatorId ?? null,
      input.role,
      input.origin,
      input.recoveryMethod ?? null,
      now,
      now,
      idleExpiresAt,
      absoluteExpiresAt,
      stepUpAt,
      input.uaSummary ?? null
    );

  return {
    rawToken,
    idHash,
    role: input.role,
    idleExpiresAt,
    absoluteExpiresAt,
  };
}

/**
 * Attaches the session cookie to a NextResponse.
 * Uses `__Host-session` with `Secure: true` over HTTPS and `archive_session` over local HTTP.
 */
export function attachSessionCookie(
  response: NextResponse,
  session: CreatedSession,
  origin: string
): void {
  const isHttps = origin.startsWith('https://');
  const cookieName = isHttps ? HTTPS_SESSION_COOKIE : HTTP_DEV_SESSION_COOKIE;
  const maxAgeSeconds = Math.max(
    1,
    Math.floor((session.absoluteExpiresAt - Date.now()) / 1000)
  );

  response.cookies.set(cookieName, session.rawToken, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.delete(HTTPS_SESSION_COOKIE);
  response.cookies.delete(HTTP_DEV_SESSION_COOKIE);
}

/**
 * Resolves a raw session token into a validated ViewerContext.
 * Checks expiration, authenticator revocation, origin isolation, and sliding renewal.
 */
export function resolveSessionToken(
  rawToken: string | undefined | null,
  currentOrigin: string,
  now = Date.now()
): ViewerContext {
  const anonymousCtx: ViewerContext = {
    role: 'anonymous',
    isStepUpFresh: false,
    origin: currentOrigin,
  };

  if (!rawToken) {
    return anonymousCtx;
  }

  runMigrations();
  const { sqlite } = getWriteDb();
  const idHash = sha256Hex(rawToken);

  const row = sqlite
    .prepare(
      `SELECT
         s.id_hash,
         s.authenticator_id,
         s.role,
         s.origin,
         s.created_at,
         s.last_active_at,
         s.idle_expires_at,
         s.absolute_expires_at,
         s.step_up_at,
         a.revoked_at AS auth_revoked_at,
         a.label AS auth_label,
         a.role AS auth_role
       FROM sessions s
       LEFT JOIN authenticators a ON a.id = s.authenticator_id
       WHERE s.id_hash = ?`
    )
    .get(idHash) as
    | {
        id_hash: string;
        authenticator_id: string | null;
        role: SessionRole;
        origin: string;
        created_at: number;
        last_active_at: number;
        idle_expires_at: number;
        absolute_expires_at: number;
        step_up_at: number | null;
        auth_revoked_at: number | null;
        auth_label: string | null;
        auth_role: string | null;
      }
    | undefined;

  if (!row) {
    return anonymousCtx;
  }

  // 1. Check idle and absolute expiration, or revoked authenticator
  if (
    row.idle_expires_at <= now ||
    row.absolute_expires_at <= now ||
    (row.authenticator_id !== null && row.auth_revoked_at !== null)
  ) {
    sqlite.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
    return anonymousCtx;
  }

  // 2. Enforce ADMIN_ORIGIN separation when configured
  if (
    (row.role === 'admin' || row.role === 'recovery') &&
    !isAdminOriginAllowed(currentOrigin)
  ) {
    return anonymousCtx;
  }

  // 3. Sliding renewal for renewable roles (admin & reader, never recovery)
  const policy = SESSION_LIFETIMES[row.role];
  let nextIdleExpiresAt = row.idle_expires_at;
  if (policy.renewable && now - row.last_active_at > 60 * 1000) {
    nextIdleExpiresAt = Math.min(
      row.absolute_expires_at,
      now + policy.idleMs
    );
    sqlite
      .prepare(
        'UPDATE sessions SET last_active_at = ?, idle_expires_at = ? WHERE id_hash = ?'
      )
      .run(now, nextIdleExpiresAt, idHash);
  }

  const isStepUpFresh =
    row.role === 'admin' &&
    row.step_up_at !== null &&
    now - row.step_up_at <= STEP_UP_WINDOW_MS;

  return {
    role: row.role,
    sessionIdHash: row.id_hash,
    authenticatorId: row.authenticator_id,
    authenticatorLabel: row.auth_label,
    stepUpAt: row.step_up_at,
    isStepUpFresh,
    origin: currentOrigin,
    idleExpiresAt: nextIdleExpiresAt,
    absoluteExpiresAt: row.absolute_expires_at,
  };
}

/**
 * Reads the active request cookies and headers in Server Components / Route Handlers
 * and returns the validated ViewerContext.
 */
export async function getViewerContext(): Promise<ViewerContext> {
  const cookieStore = await cookies();
  const headerStore = await headers();

  const trustProxy = isProxyTrusted();
  const rawHost =
    (trustProxy ? headerStore.get('x-forwarded-host') : null) ??
    headerStore.get('host') ??
    'localhost:8080';
  const defaultProto = process.env.SITE_URL?.startsWith('https://') ? 'https' : 'http';
  const rawProto =
    (trustProxy ? headerStore.get('x-forwarded-proto') : null) ?? defaultProto;
  const safeHost = rawHost.split(',')[0]?.trim().replace(/[\r\n\s]/g, '') || 'localhost:8080';
  const safeProto = rawProto.split(',')[0]?.trim().toLowerCase() === 'https' ? 'https' : 'http';
  let currentOrigin = 'http://localhost:8080';
  try {
    currentOrigin = new URL(`${safeProto}://${safeHost}`).origin;
  } catch {
    currentOrigin = 'http://localhost:8080';
  }

  const rawToken =
    cookieStore.get(HTTPS_SESSION_COOKIE)?.value ??
    cookieStore.get(HTTP_DEV_SESSION_COOKIE)?.value ??
    null;

  return resolveSessionToken(rawToken, currentOrigin);
}

export function markSessionStepUp(sessionIdHash: string, now = Date.now()): void {
  const { sqlite } = getWriteDb();
  sqlite
    .prepare('UPDATE sessions SET step_up_at = ?, last_active_at = ? WHERE id_hash = ?')
    .run(now, now, sessionIdHash);
}

export function destroySessionByHash(sessionIdHash: string): void {
  const { sqlite } = getWriteDb();
  sqlite.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sessionIdHash);
}
