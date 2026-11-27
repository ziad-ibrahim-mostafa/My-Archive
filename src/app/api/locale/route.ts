import { NextResponse, type NextRequest } from 'next/server';
import {
  isValidLocale,
  LOCALE_COOKIE_NAME,
} from '@/lib/i18n/config';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { locale?: unknown };
    if (!isValidLocale(body.locale)) {
      return NextResponse.json(
        {
          error: {
            code: 'VALIDATION',
            message: 'Locale must be "ar" or "en".',
          },
        },
        { status: 422 }
      );
    }

    const response = NextResponse.json({ ok: true, locale: body.locale });
    response.cookies.set(LOCALE_COOKIE_NAME, body.locale, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365, // 1 year
      sameSite: 'lax',
      httpOnly: false,
    });

    return response;
  } catch {
    return NextResponse.json(
      {
        error: {
          code: 'VALIDATION',
          message: 'Invalid JSON request body.',
        },
      },
      { status: 400 }
    );
  }
}
