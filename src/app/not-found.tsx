import React from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { SearchEntryBar } from '@/components/search/SearchEntryBar';

export default async function NotFoundPage() {
  const t = await getTranslations('reading');
  const tHome = await getTranslations('home');

  return (
    <div className="max-w-xl mx-auto py-12 space-y-6">
      <div className="space-y-2 border-b border-[var(--border)] pb-5">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          {t('notFoundTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('notFoundText')}
        </p>
      </div>

      <SearchEntryBar placeholder={tHome('searchPlaceholder')} />

      <div className="pt-2">
        <Link
          href="/"
          className="text-sm font-medium text-[var(--accent)] hover:underline"
        >
          {t('backHomeLink')}
        </Link>
      </div>
    </div>
  );
}
