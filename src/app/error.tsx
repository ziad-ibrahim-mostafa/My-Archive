'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isAr = useLocale() === 'ar';

  useEffect(() => {
    // Log minimal diagnostic digest without exposing sensitive internals in UI
    console.error('Unhandled application error:', error.digest ?? error.message);
  }, [error]);

  return (
    <div className="max-w-xl mx-auto py-12 space-y-5">
      <div className="space-y-2 border-b border-[var(--border)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight">
          {isAr ? 'حدث خطأ غير متوقع' : 'Something went wrong'}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {isAr
            ? 'تعذّر إتمام هذا الطلب حالياً. يمكنك إعادة المحاولة أو العودة للرئيسية.'
            : 'Unable to complete this request right now. You can try again or return home.'}
          {error.digest ? ` (Ref: ${error.digest})` : ''}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className="px-4 py-2 text-sm font-medium rounded-[6px] bg-[var(--accent)] text-white hover:opacity-90 cursor-pointer transition-opacity"
        >
          {isAr ? 'إعادة المحاولة' : 'Try again'}
        </button>
        <Link
          href="/"
          className="px-4 py-2 text-sm font-medium rounded-[6px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] transition-colors"
        >
          {isAr ? 'العودة إلى الرئيسية' : 'Back to Home'}
        </Link>
      </div>
    </div>
  );
}
