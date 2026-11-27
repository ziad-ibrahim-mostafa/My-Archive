import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  notFound,
  permanentRedirect,
  redirect,
} from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getActiveLocale } from '@/lib/i18n/request';
import {
  formatAppDate,
  formatReadTimeLabel,
} from '@/lib/i18n/config';
import { runMigrations } from '@/lib/db';
import { getViewerContext } from '@/lib/auth/session';
import { resolvePublicOrReaderArticlePage } from '@/lib/services/reading';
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
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  runMigrations();
  const { slug } = await params;
  const ctx = await getViewerContext();
  const resolved = resolvePublicOrReaderArticlePage(ctx, slug);

  if (resolved.kind !== 'match') {
    return {
      title: 'My Archive',
      robots: { index: false, follow: false },
    };
  }

  const { article } = resolved;
  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );
  const canonicalUrl = `${siteUrl}/articles/${article.slug}`;
  const isPublic = article.visibility === 'public';

  return {
    title: 'My Archive',
    description: article.excerpt || undefined,
    alternates: isPublic ? { canonical: canonicalUrl } : undefined,
    robots: isPublic
      ? { index: true, follow: true }
      : { index: false, follow: false, nocache: true },
    openGraph: isPublic
      ? {
          type: 'article',
          title: article.title,
          description: article.excerpt || undefined,
          url: canonicalUrl,
          publishedTime: article.published_at
            ? new Date(article.published_at).toISOString()
            : undefined,
          modifiedTime: new Date(article.content_updated_at).toISOString(),
        }
      : undefined,
    twitter: isPublic
      ? {
          card: 'summary',
          title: article.title,
          description: article.excerpt || undefined,
        }
      : undefined,
  };
}

export default async function ArticleReaderPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  runMigrations();
  const { slug } = await params;
  const ctx = await getViewerContext();
  const locale = await getActiveLocale();
  const t = await getTranslations('reading');
  const tEditor = await getTranslations('editor');
  const tHome = await getTranslations('home');
  const tFav = await getTranslations('favorites');

  const resolved = resolvePublicOrReaderArticlePage(ctx, slug);

  if (resolved.kind === 'not_found') {
    notFound();
  }

  if (resolved.kind === 'redirect') {
    permanentRedirect(`/articles/${resolved.destinationSlug}`);
  }

  if (resolved.kind === 'admin_preview_redirect') {
    redirect(`/admin/articles/${resolved.articleId}/preview`);
  }

  const { article, prev, next, related, isFavorited } = resolved;

  const rendered = await renderMarkdown(article.content_md, {
    copyLabel: tEditor('copyCode'),
  });
  const hasToc = rendered.toc.length >= 3;

  const catName =
    locale === 'ar' ? article.category_name_ar : article.category_name_en;

  const pubTimestamp = article.published_at ?? article.created_at;
  const showUpdated =
    article.content_updated_at - pubTimestamp > 24 * 60 * 60 * 1000;

  const siteUrl = (process.env.SITE_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    ''
  );
  const canonicalUrl = `${siteUrl}/articles/${article.slug}`;

  const jsonLd =
    article.visibility === 'public'
      ? {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: article.title,
          description: article.excerpt || undefined,
          inLanguage: article.lang,
          datePublished: new Date(pubTimestamp).toISOString(),
          dateModified: new Date(article.content_updated_at).toISOString(),
          mainEntityOfPage: canonicalUrl,
        }
      : null;

  return (
    <div className="w-full space-y-10">
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      )}

      {/* Print-Only Header (Phase 3 §7: includes URL only for public articles) */}
      <div className="print-only border-b border-black pb-3 mb-6 text-xs font-mono">
        <div>
          {formatAppDate(pubTimestamp, locale)}
          {showUpdated &&
            ` · ${t('updatedOn', {
              date: formatAppDate(article.content_updated_at, locale),
            })}`}
        </div>
        {article.visibility === 'public' && <div>{canonicalUrl}</div>}
      </div>

      {/* Main Reading Layout (Two-Column with Sticky TOC on ≥1280px when ≥3 headings; centered single column otherwise) */}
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
          {/* Editorial Article Header */}
          <header className="space-y-4 border-b border-[var(--border)] pb-6">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--accent)]">
              {catName && article.category_slug && (
                <>
                  <Link
                    href={`/categories/${article.category_slug}`}
                    className="hover:underline"
                  >
                    {catName}
                  </Link>
                  <span>·</span>
                </>
              )}
              <span>{formatReadTimeLabel(article.reading_time_min, locale)}</span>
              {article.visibility === 'private' && (
                <span className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                  {tHome('privateBadge')}
                </span>
              )}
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

              {/* Action Controls by Role (Phase 3 §2.2 & Final §4) */}
              <div className="no-print flex flex-wrap items-center gap-2 text-xs">
                {ctx.role === 'reader' && isFavorited && (
                  <span
                    title={t('favoriteReadOnlyBadge')}
                    className="px-2.5 py-1.5 rounded-[4px] border border-[var(--accent)] text-[var(--accent)] font-medium"
                  >
                    {t('favoriteReadOnlyBadge')}
                  </span>
                )}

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
                  slug={article.slug}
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

          {/* Collapsible TOC below 1280px (≥3 headings) */}
          <div className="no-print xl:hidden">
            <TableOfContentsView
              toc={rendered.toc}
              titleLabel={t('tocTitle')}
              minHeadings={3}
              collapsible
            />
          </div>

          {/* Rendered Markdown Body */}
          <ArticleContentView
            html={rendered.html}
            lang={article.lang}
            dir={article.dir}
            copyLabel={tEditor('copyCode')}
            copiedLabel={tEditor('copiedCode')}
          />

          {/* Quiet Attachments List (Phase 3 Final §6.1) */}
          <ArticleAttachmentsList
            attachments={article.attachments}
            locale={locale}
            titleLabel={t('attachmentsTitle')}
            downloadLabel={t('downloadAttachment')}
          />

          {/* Tags Row */}
          {article.tags.length > 0 && (
            <footer className="pt-6 border-t border-[var(--border)] flex flex-wrap items-center gap-2 text-[13px]">
              <span className="text-[var(--text-muted)] font-medium me-1">
                {t('tagsTitle')}:
              </span>
              {article.tags.map((tg) => (
                <Link
                  key={tg.id}
                  href={`/tags/${tg.slug}`}
                  className="min-h-[34px] max-w-full px-3 py-1.5 text-[13px] rounded-[6px] border border-transparent bg-[var(--surface)]/75 text-[var(--text)] hover:bg-[var(--surface-hover)] hover:text-[var(--accent)] transition-[background-color,border-color,color] duration-150 inline-flex items-center font-medium"
                >
                  <bdi>{tg.name}</bdi>
                </Link>
              ))}
            </footer>
          )}

          {/* Chronological Prev / Next Navigation (Listable Articles Only) */}
          {(prev || next) && (
            <nav
              aria-label="Adjacent articles"
              className="no-print pt-6 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              {prev ? (
                <Link
                  href={`/articles/${prev.slug}`}
                  className="group flex flex-col justify-between gap-1.5 p-4 rounded-[6px] border border-transparent bg-[var(--surface)]/75 hover:bg-[var(--surface-hover)] transition-[background-color,border-color,color] duration-150 text-start"
                >
                  <span className="text-xs font-medium text-[var(--text-muted)] group-hover:text-[var(--accent)] transition-colors duration-150 inline-flex items-center gap-1.5">
                    <span aria-hidden="true">{locale === 'ar' ? '→' : '←'}</span>
                    <span>{t('prevArticle')}</span>
                  </span>
                  <span className="text-sm font-semibold leading-snug text-[var(--text)] group-hover:text-[var(--accent)] transition-colors duration-150 line-clamp-2 text-start">
                    <bdi>{prev.title}</bdi>
                  </span>
                </Link>
              ) : (
                <div />
              )}

              {next ? (
                <Link
                  href={`/articles/${next.slug}`}
                  className="group flex flex-col justify-between items-end gap-1.5 p-4 rounded-[6px] border border-transparent bg-[var(--surface)]/75 hover:bg-[var(--surface-hover)] transition-[background-color,border-color,color] duration-150 text-end"
                >
                  <span className="text-xs font-medium text-[var(--text-muted)] group-hover:text-[var(--accent)] transition-colors duration-150 inline-flex items-center gap-1.5">
                    <span>{t('nextArticle')}</span>
                    <span aria-hidden="true">{locale === 'ar' ? '←' : '→'}</span>
                  </span>
                  <span className="text-sm font-semibold leading-snug text-[var(--text)] group-hover:text-[var(--accent)] transition-colors duration-150 line-clamp-2 text-end">
                    <bdi>{next.title}</bdi>
                  </span>
                </Link>
              ) : (
                <div />
              )}
            </nav>
          )}

          {/* Related Articles (Max 3, Viewer-Listable Only) */}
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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {related.map((rel) => (
                  <Link
                    key={rel.id}
                    href={`/articles/${rel.slug}`}
                    className="group flex flex-col justify-between gap-2.5 p-4 rounded-[6px] border border-transparent bg-[var(--surface)]/75 hover:bg-[var(--surface-hover)] transition-[background-color,border-color,color] duration-150 text-start"
                  >
                    <h3 className="text-sm font-semibold leading-snug text-[var(--text)] group-hover:text-[var(--accent)] transition-colors duration-150 line-clamp-2 text-start">
                      <bdi>{rel.title}</bdi>
                    </h3>
                    <p className="text-xs text-[var(--text-muted)] tabular-nums">
                      {formatAppDate(rel.published_at, locale)}
                    </p>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </article>

        {/* Sticky Side-Rail Table of Contents (≥1280px, ≥3 headings) */}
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
