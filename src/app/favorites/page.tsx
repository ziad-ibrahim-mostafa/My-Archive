import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import { formatAppNumber } from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { listFavorites } from '@/lib/services/favorites';
import { FavoritesListClient } from './FavoritesListClient';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'My Archive',
    robots: { index: false, follow: false, nocache: true },
  };
}

export default async function FavoritesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  runMigrations();
  const ctx = await getViewerContext();

  // Visitors get a plain 404 so the page's existence is not revealed.
  if (ctx.role === 'anonymous') notFound();
  if (ctx.role === 'recovery') redirect('/auth/recover');

  const locale = await getActiveLocale();
  const t = await getTranslations('favorites');
  const sp = await searchParams;
  const pageNum = Number(sp.page ?? '1');
  const data = listFavorites(ctx, {
    page: Number.isFinite(pageNum) ? pageNum : 1,
  });
  const isAdmin = ctx.role === 'admin';

  return (
    <div className="w-full space-y-8">
      <header className="border-b border-[var(--border)] pb-6 space-y-2">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          {t('title')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {isAdmin ? t('subtitleAdmin') : t('subtitleReader')}
        </p>
        <p className="text-xs font-mono text-[var(--text-muted)]">
          {t('count', { count: formatAppNumber(data.total, locale) })}
        </p>
      </header>

      {data.items.length === 0 ? (
        <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm text-[var(--text-muted)] text-center space-y-1">
          <p>{t('empty')}</p>
          {isAdmin && <p className="text-xs">{t('emptyAdminHint')}</p>}
        </div>
      ) : (
        <FavoritesListClient
          locale={locale}
          isAdmin={isAdmin}
          initialItems={data.items}
          labels={{
            unlistedBadge: t('unlistedBadge'),
            draftBadge: t('draftBadge'),
            privateBadge: t('privateBadge'),
            notePlaceholder: t('notePlaceholder'),
            noteLabel: t('noteLabel'),
            noteSave: t('noteSave'),
            noteSaved: t('noteSaved'),
            remove: t('remove'),
            error: t('error'),
          }}
        />
      )}

      {data.totalPages > 1 && (
        <nav
          aria-label="Pagination"
          className="flex items-center justify-between text-sm"
        >
          {data.page > 1 ? (
            <Link
              href={`/favorites?page=${data.page - 1}`}
              scroll={true}
              className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] hover:border-[var(--accent)]"
            >
              {t('pagePrev')}
            </Link>
          ) : (
            <span />
          )}
          <span className="text-xs font-mono text-[var(--text-muted)]">
            {t('pageOf', {
              page: formatAppNumber(data.page, locale),
              total: formatAppNumber(data.totalPages, locale),
            })}
          </span>
          {data.page < data.totalPages ? (
            <Link
              href={`/favorites?page=${data.page + 1}`}
              scroll={true}
              className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] hover:border-[var(--accent)]"
            >
              {t('pageNext')}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
