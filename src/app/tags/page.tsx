import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import { formatAppNumber } from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { listVisibleTags } from '@/lib/search/query';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxonomy');
  return {
    title: 'My Archive',
    description: t('tagsSubtitle'),
  };
}

export default async function TagsIndexPage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('taxonomy');

  const tags = listVisibleTags(ctx);

  return (
    <div className="w-full space-y-8">
      <header className="border-b border-[var(--border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
            {t('tagsTitle')}
          </h1>
          <p className="text-sm text-[var(--text-muted)] leading-relaxed">
            {t('tagsSubtitle')}
          </p>
        </div>

        <Link
          href="/categories"
          className="text-xs font-medium text-[var(--accent)] hover:underline shrink-0"
        >
          {t('allCategoriesLink')}
        </Link>
      </header>

      {tags.length === 0 ? (
        <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm text-[var(--text-muted)] text-center">
          {t('emptyTags')}
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          {tags.map((tg) => (
            <Link
              key={tg.id}
              href={`/tags/${tg.slug}`}
              className="group px-3.5 py-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] hover:border-[var(--accent)] transition-colors flex items-center gap-2 text-sm"
            >
              <span className="font-medium group-hover:text-[var(--accent)] transition-colors">
                <bdi>#{tg.name}</bdi>
              </span>
              <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)] group-hover:border-[var(--accent)]/40 group-hover:text-[var(--accent)] transition-colors">
                {formatAppNumber(tg.article_count, locale)}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
