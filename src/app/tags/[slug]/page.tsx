import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatAppNumber,
  formatArticlesCountLabel,
  formatReadTimeLabel,
} from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext, type ViewerContext } from '@/lib/auth/session';
import { getTagPageData } from '@/lib/search/query';

export const dynamic = 'force-dynamic';

type TaxonomySort = 'newest' | 'oldest' | 'updated';
const VALID_SORTS = new Set<TaxonomySort>(['newest', 'oldest', 'updated']);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  runMigrations();
  const { slug } = await params;
  const ctx = await getViewerContext();
  const data = getTagPageData(ctx, slug);

  if (!data) {
    return {
      title: 'Not Found',
      robots: { index: false, follow: false },
    };
  }

  const anonCtx: ViewerContext = {
    role: 'anonymous',
    isStepUpFresh: false,
    origin: ctx.origin,
  };
  const isPubliclyIndexable = getTagPageData(anonCtx, slug) !== null;

  return {
    title: 'My Archive',
    robots: isPubliclyIndexable
      ? { index: true, follow: true }
      : { index: false, follow: false },
    openGraph: isPubliclyIndexable
      ? {
          title: `#${data.tag.name}`,
        }
      : undefined,
    twitter: isPubliclyIndexable
      ? {
          card: 'summary',
          title: `#${data.tag.name}`,
        }
      : undefined,
  };
}

export default async function TagDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  runMigrations();
  const { slug } = await params;
  const sp = await searchParams;
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const tTax = await getTranslations('taxonomy');
  const tSearch = await getTranslations('search');
  const tReading = await getTranslations('reading');
  const tHome = await getTranslations('home');

  const rawSort = typeof sp.sort === 'string' ? (sp.sort as TaxonomySort) : 'newest';
  const sort: TaxonomySort = VALID_SORTS.has(rawSort) ? rawSort : 'newest';
  const parsedPage =
    typeof sp.page === 'string' ? Number.parseInt(sp.page, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const data = getTagPageData(ctx, slug, {
    sort,
    page,
    pageSize: 20,
  });

  if (!data) {
    notFound();
  }

  const { tag, search } = data;

  function buildPageHref(nextSort: TaxonomySort, nextPage: number): string {
    const q = new URLSearchParams();
    if (nextSort !== 'newest') q.set('sort', nextSort);
    if (nextPage > 1) q.set('page', String(nextPage));
    const qs = q.toString();
    return qs ? `/tags/${tag.slug}?${qs}` : `/tags/${tag.slug}`;
  }

  return (
    <div className="w-full space-y-8">
      <header className="border-b border-[var(--border)] pb-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <Link
            href="/tags"
            className="text-[var(--text-muted)] hover:text-[var(--accent)]"
          >
            {tTax('allTagsLink')}
          </Link>
          <Link
            href={`/search?tags=${encodeURIComponent(tag.slug)}`}
            className="font-medium text-[var(--accent)] hover:underline"
          >
            {tTax('viewInSearchLink')}
          </Link>
        </div>

        <h1 dir="auto" className="text-2xl sm:text-3xl font-semibold tracking-tight">
          <bdi>#{tag.name}</bdi>
        </h1>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 text-xs">
          <span className="text-[var(--text-muted)] font-medium">
            {formatArticlesCountLabel(search.total, locale)}
          </span>

          <div className="flex items-center gap-2">
            <span className="text-[var(--text-muted)]">
              {tSearch('sortLabel')}:
            </span>
            {(['newest', 'oldest', 'updated'] as const).map((sOption) => (
              <Link
                key={sOption}
                href={buildPageHref(sOption, 1)}
                className={`px-2.5 py-1 rounded-[4px] border ${
                  sort === sOption
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-medium'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                }`}
              >
                {sOption === 'newest'
                  ? tSearch('sortNewest')
                  : sOption === 'oldest'
                    ? tSearch('sortOldest')
                    : tSearch('sortUpdated')}
              </Link>
            ))}
          </div>
        </div>
      </header>

      <div className="divide-y divide-[var(--border)] border-b border-[var(--border)]">
        {search.items.map((art) => {
          const catName =
            locale === 'ar' ? art.category_name_ar : art.category_name_en;

          return (
            <article key={art.id} className="py-5 first:pt-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                {catName && art.category_slug && (
                  <>
                    <Link
                      href={`/categories/${art.category_slug}`}
                      className="text-[var(--accent)] font-medium hover:underline"
                    >
                      {catName}
                    </Link>
                    <span>·</span>
                  </>
                )}
                <time
                  dateTime={new Date(art.published_at)
                    .toISOString()
                    .slice(0, 10)}
                >
                  {formatAppDate(art.published_at, locale)}
                </time>
                <span>·</span>
                <span>
                  {formatReadTimeLabel(art.reading_time_min, locale)}
                </span>
                {art.visibility === 'private' && (
                  <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[11px]">
                    {tHome('privateBadge')}
                  </span>
                )}
              </div>

              <h2 className="text-xl font-semibold leading-snug">
                <Link
                  href={`/articles/${art.slug}`}
                  dir="auto"
                  className="hover:text-[var(--accent)] transition-colors"
                >
                  {art.title}
                </Link>
              </h2>

              {art.excerpt && (
                <p
                  dir="auto"
                  className="text-sm text-[var(--text-muted)] leading-relaxed line-clamp-2"
                >
                  {art.excerpt}
                </p>
              )}
            </article>
          );
        })}
      </div>

      {search.totalPages > 1 && (
        <nav
          aria-label="Tag pagination"
          className="flex items-center justify-between gap-4 text-xs"
        >
          {search.page > 1 ? (
            <Link
              href={buildPageHref(sort, search.page - 1)}
              scroll={true}
              className="px-3.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]"
            >
              {locale === 'ar' ? '→' : '←'} {tSearch('prevPage')}
            </Link>
          ) : (
            <div />
          )}

          <span className="text-[var(--text-muted)] font-medium">
            {tSearch('pageOf', {
              page: formatAppNumber(search.page, locale),
              total: formatAppNumber(search.totalPages, locale),
            })}
          </span>

          {search.page < search.totalPages ? (
            <Link
              href={buildPageHref(sort, search.page + 1)}
              scroll={true}
              className="px-3.5 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]"
            >
              {tSearch('nextPage')} {locale === 'ar' ? '←' : '→'}
            </Link>
          ) : (
            <div />
          )}
        </nav>
      )}
    </div>
  );
}
