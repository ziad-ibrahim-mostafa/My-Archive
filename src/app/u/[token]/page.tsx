import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatReadTimeLabel,
} from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { resolveUnlistedArticlePage } from '@/lib/services/reading';
import { renderMarkdown } from '@/lib/markdown/render';
import { ArticleContentView } from '@/components/article/ArticleContentView';
import { ArticleAttachmentsList } from '@/components/article/ArticleAttachmentsList';
import { TableOfContentsView } from '@/components/article/TableOfContentsView';
import { PrintArticleButton } from '@/components/article/PrintArticleButton';
import { FavoriteToggleButton } from '@/components/article/FavoriteToggleButton';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  runMigrations();
  const { token } = await params;
  const ctx = await getViewerContext();
  const resolved = resolveUnlistedArticlePage(ctx, token);

  return {
    title: 'My Archive',
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
    referrer: 'no-referrer',
  };
}

export default async function UnlistedArticlePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  runMigrations();
  const { token } = await params;
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('reading');
  const tEditor = await getTranslations('editor');
  const tFav = await getTranslations('favorites');

  const resolved = resolveUnlistedArticlePage(ctx, token);
  if (!resolved) {
    notFound();
  }

  const { article, related, isFavorited } = resolved;

  const rendered = await renderMarkdown(article.content_md, {
    unlistedToken: token,
    copyLabel: tEditor('copyCode'),
  });
  const hasToc = rendered.toc.length >= 3;

  const catName =
    locale === 'ar' ? article.category_name_ar : article.category_name_en;
  const pubTimestamp = article.published_at ?? article.created_at;
  const showUpdated =
    article.content_updated_at - pubTimestamp > 24 * 60 * 60 * 1000;

  return (
    <div className="w-full space-y-8">
      {/* Print-Only Header (Phase 3 §7: omits URL for unlisted articles so secret token doesn't leak) */}
      <div className="print-only border-b border-black pb-3 mb-6 text-xs font-mono">
        <div>
          {formatAppDate(pubTimestamp, locale)}
          {showUpdated &&
            ` · ${t('updatedOn', {
              date: formatAppDate(article.content_updated_at, locale),
            })}`}
        </div>
      </div>

      {/* Quiet Unlisted Notice Banner */}
      <div className="no-print p-3.5 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] text-xs text-[var(--text-muted)]">
        {t('unlistedBanner')}
      </div>

      <div
        className={
          hasToc
            ? 'grid grid-cols-1 xl:grid-cols-12 gap-10 2xl:gap-14 items-start'
            : 'max-w-3xl mx-auto'
        }
      >
        <article
          lang={article.lang}
          dir={article.dir}
          className={`${hasToc ? 'xl:col-span-9' : 'w-full'} space-y-8 min-w-0`}
        >
          <header className="space-y-4 border-b border-[var(--border)] pb-6">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--accent)]">
              {catName && (
                <>
                  <span>{catName}</span>
                  <span>·</span>
                </>
              )}
              <span>{formatReadTimeLabel(article.reading_time_min, locale)}</span>
            </div>

            <h1
              dir="auto"
              className="text-3xl sm:text-4xl font-semibold tracking-tight leading-tight"
            >
              {article.title}
            </h1>

            {article.excerpt && (
              <p
                dir="auto"
                className="text-base sm:text-lg text-[var(--text-muted)] leading-relaxed"
              >
                {article.excerpt}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <div className="text-xs text-[var(--text-muted)] font-mono">
                <time
                  dateTime={new Date(pubTimestamp).toISOString().slice(0, 10)}
                >
                  {formatAppDate(pubTimestamp, locale)}
                </time>
                {showUpdated && (
                  <span>
                    {' '}
                    ·{' '}
                    {t('updatedOn', {
                      date: formatAppDate(article.content_updated_at, locale),
                    })}
                  </span>
                )}
              </div>

              {/* Phase 3 Final §5 rule 3: reader sees NO star on unlisted pages; admin sees real state */}
              <div className="no-print flex flex-wrap items-center gap-2 text-xs">
                {ctx.role === 'admin' && (
                  <FavoriteToggleButton
                    articleId={article.id}
                    initialFavorited={isFavorited}
                    addLabel={tFav('addBtn')}
                    removeLabel={tFav('removeBtn')}
                    errorLabel={tFav('error')}
                  />
                )}

                <PrintArticleButton
                  unlistedToken={token}
                  wordLabel={t('downloadWordBtn')}
                  pdfLabel={t('downloadPdfBtn')}
                  mdLabel={t('downloadMdBtn')}
                  showMarkdown={ctx.role === 'admin' || ctx.role === 'reader'}
                />

                {ctx.role === 'admin' && (
                  <Link
                    href={`/admin/articles/${article.id}`}
                    className="px-3 py-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] font-medium transition-colors"
                  >
                    {t('editArticleBtn')}
                  </Link>
                )}
              </div>
            </div>
          </header>

          <div className="no-print xl:hidden">
            <TableOfContentsView
              toc={rendered.toc}
              titleLabel={t('tocTitle')}
              minHeadings={3}
              collapsible
            />
          </div>

          <ArticleContentView
            html={rendered.html}
            lang={article.lang}
            dir={article.dir}
            copyLabel={tEditor('copyCode')}
            copiedLabel={tEditor('copiedCode')}
          />

          <ArticleAttachmentsList
            attachments={article.attachments}
            locale={locale}
            titleLabel={t('attachmentsTitle')}
            downloadLabel={t('downloadAttachment')}
            unlistedToken={token}
          />

          {/* Public-Only Related Articles */}
          {related.length > 0 && (
            <section
              aria-labelledby="related-heading"
              className="no-print pt-6 border-t border-[var(--border)] space-y-4"
            >
              <h2
                id="related-heading"
                className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]"
              >
                {t('relatedArticlesTitle')}
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {related.map((rel) => (
                  <Link
                    key={rel.id}
                    href={`/articles/${rel.slug}`}
                    className="p-4 border border-[var(--border)] rounded-[4px] bg-[var(--surface)] hover:border-[var(--accent)] transition-colors space-y-1.5"
                  >
                    <h3
                      dir="auto"
                      className="text-sm font-semibold leading-snug line-clamp-2"
                    >
                      {rel.title}
                    </h3>
                    <p className="text-xs font-mono text-[var(--text-muted)]">
                      {formatAppDate(rel.published_at, locale)}
                    </p>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </article>

        {hasToc && (
          <aside className="no-print hidden xl:block xl:col-span-3 sticky top-20 self-start">
            <TableOfContentsView
              toc={rendered.toc}
              titleLabel={t('tocTitle')}
              minHeadings={3}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
