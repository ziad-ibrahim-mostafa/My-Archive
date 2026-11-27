import { NextResponse } from 'next/server';
import { runMigrations, verifyDatabaseSetup } from '@/lib/db';

export const dynamic = 'force-dynamic';

let initialized = false;

export async function GET() {
  try {
    if (!initialized) {
      runMigrations();
      initialized = true;
    }

    const report = verifyDatabaseSetup();
    if (!report.ok) {
      return NextResponse.json({ ok: false }, { status: 503 });
    }

    return NextResponse.json(
      { ok: true },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
