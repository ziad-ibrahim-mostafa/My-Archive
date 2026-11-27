import { NextResponse } from 'next/server';
import { getReadDb, getWriteDb, type DrizzleDb } from '@/lib/db';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import type { ViewerContext } from './session';

/**
 * Phase 4 §3 Capability Matrix
 */
export type Capability =
  | 'read:public'
  | 'read:private'
  | 'read:token'
  | 'favorites:read'
  | 'favorites:write'
  | 'workspace'
  | 'write'
  | 'devices:manage'
  | 'export'
  | 'recovery:replace_admin';

export function hasCap(ctx: ViewerContext, cap: Capability): boolean {
  switch (cap) {
    case 'read:public':
    case 'read:token':
      return (
        ctx.role === 'anonymous' ||
        ctx.role === 'reader' ||
        ctx.role === 'admin'
      );
    case 'read:private':
    case 'favorites:read':
      return ctx.role === 'reader' || ctx.role === 'admin';
    case 'favorites:write':
    case 'workspace':
    case 'write':
    case 'devices:manage':
    case 'export':
      return ctx.role === 'admin';
    case 'recovery:replace_admin':
      return ctx.role === 'recovery';
    default:
      return false;
  }
}

export class AuthorizationError extends Error {
  public readonly status: number;
  public readonly code:
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'STEP_UP_REQUIRED';

  constructor(
    status: number,
    code: 'NOT_FOUND' | 'FORBIDDEN' | 'STEP_UP_REQUIRED',
    message: string
  ) {
    super(message);
    this.name = 'AuthorizationError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Enforces capability and optional 5-minute step-up requirement.
 * Follows Phase 4 §3 rules:
 * - Anonymous callers denied access to admin/private resources receive 404 (not 403) so existence is hidden.
 * - Authenticated reader or recovery callers denied access receive 403 FORBIDDEN.
 * - Admin callers missing fresh step-up receive 403 STEP_UP_REQUIRED.
 */
export function requireCap(
  ctx: ViewerContext,
  cap: Capability,
  options: { requireStepUp?: boolean; hideFromAnonymous?: boolean } = {}
): void {
  const hideFromAnon = options.hideFromAnonymous ?? true;

  if (!hasCap(ctx, cap)) {
    if (ctx.role === 'anonymous' && hideFromAnon) {
      throw new AuthorizationError(404, 'NOT_FOUND', 'Resource not found.');
    }
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      `Role "${ctx.role}" does not have permission for "${cap}".`
    );
  }

  if (options.requireStepUp && !ctx.isStepUpFresh) {
    throw new AuthorizationError(
      403,
      'STEP_UP_REQUIRED',
      'Fresh Windows Hello step-up verification is required for this operation.'
    );
  }
}

/**
 * Defense-in-depth Layer 5 (Architecture v2 §7):
 * Returns the engine-enforced READ-ONLY SQLite connection for anonymous and reader contexts,
 * and only provides the writable handle when ctx.role === 'admin' and write access is requested.
 */
export function getDbForContext(
  ctx: ViewerContext,
  mode: 'read' | 'write' = 'read'
): { sqlite: SqliteDatabase; db: DrizzleDb } {
  if (mode === 'write') {
    requireCap(ctx, 'write');
    return getWriteDb();
  }
  return getReadDb();
}

export function jsonErrorResponse(
  code:
    | 'VALIDATION'
    | 'VERSION_CONFLICT'
    | 'STEP_UP_REQUIRED'
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'RATE_LIMITED'
    | 'PAYLOAD_TOO_LARGE'
    | 'UNSUPPORTED_MEDIA',
  message: string,
  status: number,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message,
      },
    },
    {
      status,
      headers: {
        'Cache-Control': 'private, no-store',
        ...extraHeaders,
      },
    }
  );
}

export function handleRouteError(err: unknown): NextResponse {
  if (err instanceof AuthorizationError) {
    return jsonErrorResponse(err.code, err.message, err.status);
  }
  if (
    err instanceof Error &&
    err.name === 'VersionConflictError' &&
    'liveArticle' in err
  ) {
    const conflictErr = err as Error & {
      expectedVersion: number;
      currentVersion: number;
      liveArticle: unknown;
    };
    return NextResponse.json(
      {
        error: {
          code: 'VERSION_CONFLICT',
          message: conflictErr.message,
          expectedVersion: conflictErr.expectedVersion,
          currentVersion: conflictErr.currentVersion,
          liveArticle: conflictErr.liveArticle,
        },
      },
      {
        status: 409,
        headers: { 'Cache-Control': 'private, no-store' },
      }
    );
  }
  if (err instanceof Error && err.name === 'PayloadTooLargeError') {
    return jsonErrorResponse('PAYLOAD_TOO_LARGE', err.message, 413);
  }
  if (err instanceof Error && err.name === 'UnsupportedMediaError') {
    return jsonErrorResponse('UNSUPPORTED_MEDIA', err.message, 415);
  }
  if (err instanceof Error && err.name === 'ValidationError') {
    return jsonErrorResponse('VALIDATION', err.message, 422);
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  return jsonErrorResponse('VALIDATION', message, 422);
}
