import React from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatAppNumber,
  formatReadTimeLabel,
  getIntlLocaleTag,
} from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { getChronologicalArchive } from '@/lib/services/reading';

export const dynamic = 'force-dynamic';

export default async function ChronologicalArchivePage() {
  runMigrations();
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('reading');
  const tHome = await getTranslations('home');

  const archive = getChronologicalArchive(ctx);
  const monthFormatter = new Intl.DateTimeFormat(getIntlLocaleTag(locale), {
    month: 'long',
    numberingSystem: 'latn',
    timeZone: 'UTC',
  });

  return (
    <div className="w-full space-y-10">
      <header className="border-b border-[var(--border)] pb-6 space-y-2">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
          {t('archiveTitle')}
        </h1>
        <p className="text-sm text-[var(--text-muted)] leading-relaxed">
          {t('archiveSubtitle')}
        </p>
        <p className="text-xs font-mono text-[var(--text-muted)] pt-1">
          {t('totalArticlesCount', {
            count: formatAppNumber(archive.totalCount, locale),
          })}
        </p>
      </header>

      {/* Sticky Year Jump-List (pinned below the 64px desktop / 102px mobile sticky SiteHeader) */}
      {archive.years.length > 1 && (
        <nav
          aria-label="Years"
          className="sticky top-[102px] sm:top-16 z-20 py-2.5 px-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)]/95 backdrop-blur-xs flex flex-wrap items-center gap-4 text-xs font-mono shadow-2xs"
        >
          {archive.years.map((yg) => (
            <a
              key={yg.year}
              href={`#year-${yg.year}`}
              className="hover:text-[var(--accent)] font-semibold"
            >
              {yg.year}
            </a>
          ))}
        </nav>
      )}

      {archive.years.length === 0 ? (
        <div className="p-8 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-sm text-[var(--text-muted)] text-center">
          {tHome('emptyArchiveNotice')}
        </div>
      ) : (
        <div className="space-y-12">
          {archive.years.map((yearGroup) => (
            <section
              key={yearGroup.year}
              id={`year-${yearGroup.year}`}
              className="space-y-6 scroll-mt-36 sm:scroll-mt-28"
            >
              <h2 className="text-2xl font-semibold font-mono border-b border-[var(--border)] pb-2">
                {yearGroup.year}
              </h2>

              <div className="space-y-8">
                {yearGroup.months.map((monthGroup) => {
                  const monthName = monthFormatter.format(
                    new Date(Date.UTC(yearGroup.year, monthGroup.month - 1, 15))
                  );

                  return (
                    <div key={monthGroup.month} className="space-y-3">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {monthName} ({formatAppNumber(monthGroup.articles.length, locale)})
                      </h3>

                      <ul className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)]">
                        {monthGroup.articles.map((art) => {
                          const catName =
                            locale === 'ar'
                              ? art.category_name_ar
                              : art.category_name_en;

                          return (
                            <li
                              key={art.id}
                              className="py-3.5 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2"
                            >
                              <div className="flex flex-wrap items-baseline gap-2.5 min-w-0">
                                <Link
                                  href={`/articles/${art.slug}`}
                                  dir="auto"
                                  className="text-base font-medium hover:text-[var(--accent)] transition-colors"
                                >
                                  {art.title}
                                </Link>

                                {catName && (
                                  <span className="text-xs text-[var(--accent)]">
                                    · {catName}
                                  </span>
                                )}

                                {art.visibility === 'private' && (
                                  <span className="px-1.5 py-0.5 text-[11px] rounded border border-[var(--border)] bg-[var(--surface)]">
                                    {tHome('privateBadge')}
                                  </span>
                                )}
                              </div>

                              <div className="text-xs font-mono text-[var(--text-muted)] shrink-0">
                                {formatAppDate(art.published_at, locale)} ·{' '}
                                {formatReadTimeLabel(
                                  art.reading_time_min,
                                  locale
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
