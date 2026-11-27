import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import { formatArticlesCountLabel } from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { listVisibleCategories } from '@/lib/search/query';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxonomy');
  return {
    title: 'My Archive',
    description: t('categoriesSubtitle'),
  };
}

export default async function CategoriesIndexPage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('taxonomy');

  const categories = listVisibleCategories(ctx);

  return (
    <div className="w-full space-y-8">
      <header className="border-b border-[var(--border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
            {t('categoriesTitle')}
          </h1>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('categoriesSubtitle')}
          </p>
        </div>

        <Link
          href="/tags"
          className="text-xs font-medium text-[var(--accent)] hover:underline shrink-0"
        >
          {t('allTagsLink')}
        </Link>
      </header>

      {categories.length === 0 ? (
        <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm text-[var(--text-muted)] text-center">
          {t('emptyCategories')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {categories.map((cat) => {
            const name = locale === 'ar' ? cat.name_ar : cat.name_en;
            const desc =
              locale === 'ar' ? cat.description_ar : cat.description_en;

            return (
              <Link
                key={cat.id}
                href={`/categories/${cat.slug}`}
                className="group p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] hover:bg-[var(--surface-hover)] hover:border-[var(--accent)] transition-colors flex flex-col justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-lg font-semibold text-[var(--text)] group-hover:text-[var(--accent)] transition-colors leading-snug">
                      {name}
                    </h2>
                    <span className="px-2.5 py-0.5 text-xs rounded-[4px] border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] group-hover:border-[var(--accent)]/40 group-hover:text-[var(--accent)] transition-colors shrink-0 font-medium">
                      {formatArticlesCountLabel(cat.article_count, locale)}
                    </span>
                  </div>
                  {desc && (
                    <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                      {desc}
                    </p>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
