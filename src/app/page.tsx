import React from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatAppNumber,
  formatReadTimeLabel,
} from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { getHomepageDiscovery } from '@/lib/services/reading';
import { SearchEntryBar } from '@/components/search/SearchEntryBar';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('home');

  const discovery = getHomepageDiscovery(ctx);
  const leadFeatured = discovery.featured[0] ?? null;
  const secondaryFeatured = discovery.featured.slice(1, 3);

  return (
    <div className="space-y-12">
      {/* Editorial Intro & Search Entry */}
      <section className="border-b border-[var(--border)] pb-10 space-y-5">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
          {t('kicker')}
        </p>
        <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight max-w-3xl leading-snug">
          {t('headline')}
        </h1>
        <p className="text-base sm:text-lg text-[var(--text-muted)] max-w-2xl leading-relaxed">
          {t('lead')}
        </p>

        <div className="pt-2">
          <SearchEntryBar placeholder={t('searchPlaceholder')} />
        </div>
      </section>

      {/* Featured Section (Phase 3 §2.1: up to 3 articles; hidden if none) */}
      {leadFeatured && (
        <section aria-labelledby="featured-heading" className="space-y-4">
          <h2
            id="featured-heading"
            className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]"
          >
            ★ {t('featuredTitle')}
          </h2>

          <div
            className={
              secondaryFeatured.length > 0
                ? 'grid grid-cols-1 md:grid-cols-12 gap-6'
                : 'block'
            }
          >
            {/* Lead Featured Card */}
            <article
              className={`${
                secondaryFeatured.length > 0 ? 'md:col-span-7' : 'w-full'
              } p-6 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-3`}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--accent)] font-medium">
                {(locale === 'ar'
                  ? leadFeatured.category_name_ar
                  : leadFeatured.category_name_en) && (
                  <>
                    <span>
                      {locale === 'ar'
                        ? leadFeatured.category_name_ar
                        : leadFeatured.category_name_en}
                    </span>
                    <span>·</span>
                  </>
                )}
                <span>
                  {formatReadTimeLabel(leadFeatured.reading_time_min, locale)}
                </span>
              </div>

              <h3 className="text-xl sm:text-2xl font-semibold leading-snug">
                <Link
                  href={`/articles/${leadFeatured.slug}`}
                  dir="auto"
                  className="hover:text-[var(--accent)] transition-colors"
                >
                  {leadFeatured.title}
                </Link>
              </h3>

              {leadFeatured.excerpt && (
                <p
                  dir="auto"
                  className="text-sm text-[var(--text-muted)] leading-relaxed line-clamp-3"
                >
                  {leadFeatured.excerpt}
                </p>
              )}

              <div className="text-xs text-[var(--text-muted)] font-mono pt-1">
                {formatAppDate(leadFeatured.published_at, locale)}
              </div>
            </article>

            {/* Secondary Featured Cards (2 & 3) */}
            {secondaryFeatured.length > 0 && (
              <div className="md:col-span-5 flex flex-col gap-4">
                {secondaryFeatured.map((art) => (
                  <article
                    key={art.id}
                    className="flex-1 p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-2"
                  >
                    <h3 className="text-base font-semibold leading-snug">
                      <Link
                        href={`/articles/${art.slug}`}
                        dir="auto"
                        className="hover:text-[var(--accent)] transition-colors"
                      >
                        {art.title}
                      </Link>
                    </h3>
                    {art.excerpt && (
                      <p
                        dir="auto"
                        className="text-xs text-[var(--text-muted)] line-clamp-2"
                      >
                        {art.excerpt}
                      </p>
                    )}
                    <div className="text-xs text-[var(--text-muted)] font-mono">
                      {formatAppDate(art.published_at, locale)} ·{' '}
                      {formatReadTimeLabel(art.reading_time_min, locale)}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Two-Column Editorial Discovery Layout (≥1024px) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        {/* Main Column (8 cols): Latest Articles */}
        <div className="lg:col-span-8 space-y-12">
          {/* Latest Articles List */}
          {discovery.latest.length > 0 ? (
            <section aria-labelledby="latest-heading" className="space-y-5">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
                <h2
                  id="latest-heading"
                  className="text-sm font-semibold uppercase tracking-wider text-[var(--text-muted)]"
                >
                  {t('latestTitle')}
                </h2>
                <Link
                  href="/articles"
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  {t('allArticlesLink')}
                </Link>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {discovery.latest.map((art) => {
                  const catName =
                    locale === 'ar'
                      ? art.category_name_ar
                      : art.category_name_en;

                  return (
                    <article key={art.id} className="py-5 first:pt-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                        {catName && (
                          <>
                            <span className="text-[var(--accent)] font-medium">
                              {catName}
                            </span>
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
                            {t('privateBadge')}
                          </span>
                        )}
                      </div>

                      <h3 className="text-xl font-semibold leading-snug">
                        <Link
                          href={`/articles/${art.slug}`}
                          dir="auto"
                          className="hover:text-[var(--accent)] transition-colors"
                        >
                          {art.title}
                        </Link>
                      </h3>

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
            </section>
          ) : (
            <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm text-[var(--text-muted)] text-center">
              {t('emptyArchiveNotice')}
            </div>
          )}
        </div>

        {/* Side Column (4 cols): Recently Updated & Categories */}
        <aside className="lg:col-span-4 space-y-8">
          {/* Recently Updated Section (Phase 3 §2.1: hidden if empty) */}
          {discovery.recentlyUpdated.length > 0 && (
            <section
              aria-labelledby="updated-heading"
              className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-3"
            >
              <h2
                id="updated-heading"
                className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] border-b border-[var(--border)] pb-2"
              >
                {t('updatedTitle')}
              </h2>
              <ul className="divide-y divide-[var(--border)] text-sm">
                {discovery.recentlyUpdated.map((art) => (
                  <li key={art.id} className="py-2.5 first:pt-1 last:pb-0">
                    <Link
                      href={`/articles/${art.slug}`}
                      dir="auto"
                      className="font-medium hover:text-[var(--accent)] block"
                    >
                      {art.title}
                    </Link>
                    <span className="text-xs text-[var(--text-muted)] font-mono">
                      {formatAppDate(art.content_updated_at, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Categories Section (Viewer-Scoped Counts) */}
          {discovery.categories.length > 0 && (
            <section
              aria-labelledby="categories-heading"
              className="p-5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] space-y-3"
            >
              <h2
                id="categories-heading"
                className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] border-b border-[var(--border)] pb-2"
              >
                {t('categoriesTitle')}
              </h2>
              <ul className="space-y-2 text-sm">
                {discovery.categories.map((cat) => (
                  <li
                    key={cat.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <Link
                      href={`/categories/${cat.slug}`}
                      className="hover:text-[var(--accent)] font-medium"
                    >
                      {locale === 'ar' ? cat.name_ar : cat.name_en}
                    </Link>
                    <span className="text-xs font-mono px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]">
                      {formatAppNumber(cat.article_count, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
