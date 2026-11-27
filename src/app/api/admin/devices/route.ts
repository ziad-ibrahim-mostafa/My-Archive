import { NextResponse } from 'next/server';
import { handleRouteError } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { getDevicesOverview } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ctx = await getViewerContext();
    const overview = getDevicesOverview(ctx);
    return NextResponse.json(
      { ok: true, ...overview },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
